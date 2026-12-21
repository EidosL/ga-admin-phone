/* pages/overview.js — 总览与健康诊断
 * 并发拉取 7 个接口（Promise.allSettled，单点失败不影响全局），
 * 渲染 KPI 网格 / Git 状态 / GA 健康检查清单 / 服务快捷芯片 / 资产清单。
 * 契约：export async function render(container, ctx) -> cleanup()
 */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import { escapeHtml, fmtNum, loadingHtml, errorHtml, toast } from '../core/ui.js';

/* ---------------- 防御性字段兼容 ---------------- */

/** /api/services 可能返回数组或 {services:[...]} */
function normalizeServices(data) {
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.services) ? data.services : []);
  return list.map((s) => {
    const status = String(s.status ?? s.state ?? '').toLowerCase();
    const running = s.running === true || status === 'running' || status === 'up' || status === 'active';
    return {
      name: s.name ?? s.id ?? '(未命名)',
      running,
      status: status || (running ? 'running' : 'stopped'),
      pid: s.pid ?? null,
      type: s.type ?? s.kind ?? '',
    };
  });
}

/** usage/overview 两种 schema 兼容 */
function normalizeUsage(data) {
  if (!data || typeof data !== 'object') return { tokens: 0, sessions: 0, replies: 0 };
  const t = data.totals && typeof data.totals === 'object' ? data.totals : {};
  const tokens = data.total_tokens ?? t.total_tokens ?? t.tokens ?? 0;
  // sessions 优先级：session_count 数值 → sessions 数组长度 → sessions 值 → totals.sessions
  // 修复：data.sessions 为数组时 Number(Array) 会归零
  let sessions;
  if (typeof data.session_count === 'number') sessions = data.session_count;
  else if (Array.isArray(data.sessions)) sessions = data.sessions.length;
  else sessions = data.sessions ?? t.sessions ?? 0;
  const replies = data.assistant_messages ?? data.assistant_replies ?? t.assistant_messages ?? 0;
  return { tokens: Number(tokens) || 0, sessions: Number(sessions) || 0, replies: Number(replies) || 0 };
}

/** version/info 两种 schema 兼容 */
function normalizeVersion(data) {
  if (!data || typeof data !== 'object') return null;
  return {
    version: data.version ?? data.tag ?? '-',
    commit: data.commit ?? '',
    os: data.os ?? data.goos ?? '',
    arch: data.arch ?? data.goarch ?? '',
    date: data.date ?? data.build_date ?? '',
  };
}

/** inventory 分类计数：数组取长度，对象取键数 */
function invCount(v) {
  if (Array.isArray(v)) return v.length;
  if (v && typeof v === 'object') return Object.keys(v).length;
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

/** inventory 分类名列表（展开用） */
function invNames(v) {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : (x && (x.name ?? x.path ?? x.id)) || String(x))).filter(Boolean);
  if (v && typeof v === 'object') return Object.keys(v);
  return [];
}

const INV_CATEGORIES = [
  { key: 'core_files', label: '核心文件' },
  { key: 'tools', label: '工具' },
  { key: 'frontends', label: '前端' },
  { key: 'plugins', label: '插件' },
  { key: 'memory', label: '记忆', alt: 'memories' },
  { key: 'schedule', label: '定时任务' },
  { key: 'autonomous_reports', label: '自主报告' },
];

/* ---------------- 渲染 ---------------- */

function kpiCard(label, value, sub = '') {
  return `<div class="kpi-card"><div class="kpi-label">${escapeHtml(label)}</div>` +
    `<div class="kpi-val">${value}</div>` +
    (sub ? `<div class="text-muted" style="font-size:11px">${escapeHtml(sub)}</div>` : '') +
    `</div>`;
}

function renderGitCard(gitRes) {
  if (gitRes.status !== 'fulfilled') {
    return `<div class="card"><div class="section-title">Git 状态</div><div class="text-muted">Git 状态不可用：${escapeHtml(gitRes.reason?.message || '请求失败')}</div></div>`;
  }
  const g = gitRes.value;
  if (!g || g.available === false || !g.branch) {
    return `<div class="card"><div class="section-title">Git 状态</div><div class="text-muted">Git 状态不可用：${escapeHtml(g?.reason || '上游未提供')}</div></div>`;
  }
  const dirty = g.dirty === true || (Number(g.modified) || 0) > 0 || (Number(g.untracked) || 0) > 0;
  const badge = dirty
    ? `<span class="badge badge-warn">${icon('alert', 12)} 有未提交更改</span>`
    : `<span class="badge badge-ok">${icon('check', 12)} 工作区干净</span>`;
  const meta = [];
  if (g.modified != null) meta.push(`修改 ${g.modified}`);
  if (g.untracked != null) meta.push(`未跟踪 ${g.untracked}`);
  if (g.ahead) meta.push(`领先 ${g.ahead}`);
  if (g.behind) meta.push(`落后 ${g.behind}`);
  const commit = String(g.commit ?? g.sha ?? '').slice(0, 8);
  return `<div class="card">
    <div class="section-title">Git 状态</div>
    <div class="row row-between" style="gap:8px;flex-wrap:wrap">
      <div class="row" style="gap:6px;min-width:0">${icon('branch', 16)}<strong class="truncate">${escapeHtml(g.branch)}</strong></div>
      ${badge}
    </div>
    ${commit ? `<div class="text-muted mono-box" style="margin-top:6px;font-size:12px">${escapeHtml(commit)}</div>` : ''}
    ${meta.length ? `<div class="text-muted" style="margin-top:6px;font-size:12px">${escapeHtml(meta.join(' · '))}</div>` : ''}
  </div>`;
}

/** 单个检查项值 → 布尔：布尔直用；字符串比状态词；对象取 ok/exists/status */
function checkValueOk(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return ['ok', 'up', 'pass', 'healthy'].includes(v.toLowerCase());
  if (v && typeof v === 'object') return Boolean(v.ok ?? v.exists ?? (v.status === 'ok'));
  return false;
}

/** checks 兼容：数组或对象字典 → 统一 [{ name, ok, detail }] */
function normalizeChecks(checks) {
  if (Array.isArray(checks)) {
    return checks.map((c, i) => ({
      name: c?.name ?? `检查项 ${i + 1}`,
      ok: checkValueOk(c),
      detail: c?.detail ?? c?.message ?? '',
    }));
  }
  if (checks && typeof checks === 'object') {
    return Object.entries(checks).map(([k, v]) => ({
      name: k,
      ok: checkValueOk(v),
      detail: typeof v === 'object' && v ? (v.detail || v.message || v.path || v.status || '') : String(v ?? ''),
    }));
  }
  return [];
}

function renderHealthCard(gaRes, healthRes) {
  if (gaRes.status !== 'fulfilled') {
    const msg = healthRes.status === 'fulfilled'
      ? (healthRes.value?.ok ? 'GA 健康接口不可用' : '系统健康异常')
      : '请求失败';
    // 所有分支统一返回 { html, pass, total }，绝不返回裸字符串
    return {
      html: `<div class="card"><div class="section-title">健康检查</div><div class="text-muted">${escapeHtml(msg)}：${escapeHtml(gaRes.reason?.message || '')}</div></div>`,
      pass: '-',
      total: '-',
    };
  }
  const data = gaRes.value || {};
  const checks = normalizeChecks(data.checks);
  const pass = checks.filter((c) => c.ok === true).length;
  let html = `<div class="card"><div class="section-title">GA 健康检查</div>
    <div class="row row-between" style="margin-bottom:8px">
      <span class="text-muted" style="font-size:12.5px">${data.generated_at ? escapeHtml(String(data.generated_at).slice(0, 19).replace('T', ' ')) : ''}</span>
      <span class="badge ${data.ok ? 'badge-ok' : 'badge-err'}">${data.ok ? '整体正常' : '存在异常'}</span>
    </div>`;
  if (!checks.length) {
    html += `<div class="text-muted" style="font-size:12.5px">上游未返回检查项明细。</div>`;
  } else {
    html += `<div class="stack">` + checks.map((c, i) => {
      const ok = c.ok === true;
      const statusText = ok ? 'ok' : 'fail';
      return `<details class="card" style="padding:10px 12px">
        <summary style="display:flex;align-items:center;gap:8px;min-height:44px;cursor:pointer;list-style:none">
          <span class="dot ${ok ? 'dot-ok' : 'dot-err'}" style="flex:none"></span>
          <span class="truncate" style="flex:1 1 auto;font-size:13.5px">${escapeHtml(c.name ?? `检查项 ${i + 1}`)}</span>
          <span class="badge ${ok ? 'badge-ok' : 'badge-err'}">${escapeHtml(String(statusText))}</span>
        </summary>
        ${c.detail ? `<div class="text-muted" style="margin-top:8px;font-size:12.5px;overflow-wrap:anywhere">${escapeHtml(String(c.detail))}</div>` : ''}
      </details>`;
    }).join('') + `</div>`;
  }
  html += `</div>`;
  return { html, pass, total: checks.length };
}

function renderServiceChips(services) {
  const chips = [`<button type="button" class="badge badge-muted" data-goto="/ops/services" style="min-height:44px;flex:none">全部服务 ${icon('services', 12)}</button>`];
  for (const s of services.slice(0, 30)) {
    chips.push(`<button type="button" class="badge ${s.running ? 'badge-ok' : 'badge-muted'}" data-logsvc="${escapeHtml(s.name)}" style="min-height:44px;flex:none;gap:4px">
      <span class="dot ${s.running ? 'dot-ok' : ''}" style="width:6px;height:6px;flex:none"></span>${escapeHtml(s.name)}</button>`);
  }
  return `<div class="card" style="margin-top:12px">
    <div class="section-title">服务快捷状态</div>
    <div class="scroll-x">${chips.join('')}</div>
  </div>`;
}

function renderInventoryCard(invRes) {
  if (invRes.status !== 'fulfilled') {
    return `<div class="card" style="margin-top:12px"><div class="section-title">资产清单</div><div class="text-muted">清单不可用：${escapeHtml(invRes.reason?.message || '请求失败')}</div></div>`;
  }
  const inv = invRes.value || {};
  const rows = INV_CATEGORIES.map((cat) => {
    const raw = inv[cat.key] ?? (cat.alt ? inv[cat.alt] : undefined);
    const count = invCount(raw);
    const names = invNames(raw);
    const listHtml = names.length
      ? `<div class="text-muted" style="margin-top:8px;font-size:12px;max-height:200px;overflow:auto">${names.map((n) => `<div class="truncate" style="padding:2px 0">· ${escapeHtml(String(n))}</div>`).join('')}</div>`
      : `<div class="text-muted" style="margin-top:8px;font-size:12px">（空）</div>`;
    return `<details class="card" style="padding:10px 12px">
      <summary style="display:flex;align-items:center;gap:8px;min-height:44px;cursor:pointer;list-style:none">
        <span class="truncate" style="flex:1 1 auto;font-size:13.5px">${escapeHtml(cat.label)}</span>
        <span class="badge badge-muted">${fmtNum(count)}</span>
        <span class="li-chevron">${icon('more', 14)}</span>
      </summary>
      ${listHtml}
    </details>`;
  }).join('');
  return `<div class="card" style="margin-top:12px">
    <div class="section-title">资产清单${inv.root ? ` <span class="text-muted" style="text-transform:none;font-weight:400;letter-spacing:0">${escapeHtml(String(inv.root))}</span>` : ''}</div>
    <div class="stack">${rows}</div>
  </div>`;
}

/* ---------------- 页面入口 ---------------- */

export async function render(container, ctx) {
  let disposed = false;
  const ctrl = new AbortController();
  const signal = ctrl.signal;

  ctx.setHeader({
    title: '系统总览',
    subtitle: '',
    rightHtml: `<button type="button" class="icon-btn" id="ov-refresh" aria-label="刷新总览">${icon('refresh', 20)}</button>`,
  });
  const refreshBtn = document.getElementById('ov-refresh');

  container.innerHTML = `<div class="page-pad" id="ov-root">${loadingHtml('正在加载总览数据...')}</div>`;
  const root = container.querySelector('#ov-root');

  async function load() {
    root.innerHTML = loadingHtml('正在加载总览数据...');
    const [health, gaHealth, git, services, usage, version, inventory] = await Promise.allSettled([
      apiFetch('/api/health', { signal }),
      apiFetch('/api/ga/health', { signal }),
      apiFetch('/api/ga/git-status', { signal }),
      apiFetch('/api/services', { signal }),
      apiFetch('/api/usage/overview', { signal }),
      apiFetch('/api/version/info', { signal }),
      apiFetch('/api/ga/inventory', { signal }),
    ]);
    if (disposed || signal.aborted) return;

    const failed = [health, gaHealth, git, services, usage, version, inventory].filter((r) => r.status === 'rejected').length;
    if (failed === 7) {
      root.innerHTML = errorHtml(health.reason?.message || git.reason?.message || '所有接口均请求失败', 'ov-retry');
      root.querySelector('#ov-retry')?.addEventListener('click', () => load());
      return;
    }

    const svcs = services.status === 'fulfilled' ? normalizeServices(services.value) : [];
    const runningCount = svcs.filter((s) => s.running).length;
    const usageN = normalizeUsage(usage.value);
    const ver = normalizeVersion(version.value);

    // renderHealthCard 所有分支均返回 { html, pass, total }（类型已统一）
    const healthCard = renderHealthCard(gaHealth, health);
    const healthHtml = healthCard.html;
    const pass = healthCard.pass;
    const total = healthCard.total;

    root.innerHTML = `<div class="page-pad">
      <div class="grid-2">
        ${kpiCard('运行服务', `<span class="text-${svcs.length && runningCount === svcs.length ? 'ok' : 'warn'}">${runningCount}/${svcs.length || '-'}</span>`, services.status === 'fulfilled' ? '' : '服务接口不可用')}
        ${kpiCard('健康检查', `${pass}/${total}`, health.value?.ok != null ? (health.value.ok ? '系统正常' : '系统异常') : '')}
        ${kpiCard('Token 总用量', fmtNum(usageN.tokens), usage.status === 'fulfilled' ? `会话 ${fmtNum(usageN.sessions)} · 回复 ${fmtNum(usageN.replies)}` : '用量接口不可用')}
        ${kpiCard('GA 版本', `<span style="font-size:15px">${escapeHtml(String(ver?.version ?? '-'))}</span>`, ver && (ver.os || ver.arch) ? `${ver.os} ${ver.arch}` : '')}
      </div>

      <div style="margin-top:12px">${renderGitCard(git)}</div>
      <div style="margin-top:12px">${healthHtml}</div>
      ${services.status === 'fulfilled' ? renderServiceChips(svcs) : `<div class="card" style="margin-top:12px"><div class="section-title">服务快捷状态</div><div class="text-muted">服务接口不可用：${escapeHtml(services.reason?.message || '')}</div></div>`}
      ${renderInventoryCard(inventory)}

      ${failed > 0 && failed < 7 ? `<div class="text-muted" style="margin-top:12px;font-size:12px;text-align:center">${failed} 个接口请求失败，已展示可用数据</div>` : ''}
    </div>`;

    // 芯片跳转
    root.querySelectorAll('[data-goto]').forEach((el) => {
      el.addEventListener('click', () => ctx.navigate(el.dataset.goto));
    });
    root.querySelectorAll('[data-logsvc]').forEach((el) => {
      el.addEventListener('click', () => ctx.navigate(`/ops/logs?service=${encodeURIComponent(el.dataset.logsvc)}`));
    });
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      load().catch((err) => toast(`刷新失败: ${err?.message || err}`, 'error'));
    });
  }

  await load().catch((err) => {
    if (disposed) return;
    root.innerHTML = errorHtml(err?.message || '加载失败', 'ov-retry');
    root.querySelector('#ov-retry')?.addEventListener('click', () => load());
  });

  return function cleanup() {
    disposed = true;
    ctrl.abort();
  };
}

export default { render };