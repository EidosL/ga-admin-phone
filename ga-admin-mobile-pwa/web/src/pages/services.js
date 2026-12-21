/* pages/services.js — 服务进程管理 + Ops 顶部分段栏
 * 筛选（全部/运行中/已停止 + 搜索）、服务卡片、启停/重启（二次确认）、
 * 查看日志跳转、更多设置 Sheet（自启开关 + 绑定模型）。
 * 契约：export async function render(container, ctx) -> cleanup()
 */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import { escapeHtml, toast, loadingHtml, emptyHtml, errorHtml, openSheet, closeSheet } from '../core/ui.js';

/* ---------------- Ops 分段切换条 ---------------- */
const OPS_TABS = [
  { label: '服务', path: '/ops/services', ic: 'services' },
  { label: '日志', path: '/ops/logs', ic: 'logs' },
  { label: '目标', path: '/ops/goals', ic: 'goals' },
  { label: '定时任务', path: '/ops/tasks', ic: 'tasks' },
];

function segTabsHtml(activePath) {
  return `<nav class="seg-tabs" role="tablist" aria-label="运维子模块">` +
    OPS_TABS.map((t) => {
      const active = t.path === activePath;
      return `<button type="button" role="tab" class="seg-tab${active ? ' active' : ''}" data-seg="${t.path}" aria-selected="${active}">${icon(t.ic, 14)}<span>${t.label}</span></button>`;
    }).join('') + `</nav>`;
}

/* ---------------- 数据归一化（防御性字段兼容） ---------------- */
function normalizeServices(data) {
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.services) ? data.services : []);
  return list.map((s, i) => {
    const status = String(s.status ?? s.state ?? '').toLowerCase();
    const running = s.running === true || status === 'running' || status === 'up' || status === 'active';
    return {
      idx: i,
      name: String(s.name ?? s.id ?? `service-${i}`),
      running,
      status: status || (running ? 'running' : 'stopped'),
      pid: s.pid ?? null,
      exit_code: s.exit_code ?? s.exitCode ?? null,
      command: s.command ?? s.cmd ?? '',
      cwd: s.cwd ?? '',
      type: s.type ?? s.kind ?? '',
      autostart: s.autostart === true || String(s.autostart) === 'true',
      model: s.model ?? '',
      raw: s,
    };
  });
}

/* ---------------- 服务卡片 ---------------- */
function serviceCard(s) {
  const dotCls = s.running ? 'dot-ok' : (s.exit_code != null && s.exit_code !== 0 ? 'dot-err' : '');
  const statusBadge = s.running
    ? `<span class="badge badge-ok">运行中</span>`
    : `<span class="badge ${s.exit_code != null && s.exit_code !== 0 ? 'badge-err' : 'badge-muted'}">${s.exit_code != null && s.exit_code !== 0 ? `退出码 ${escapeHtml(String(s.exit_code))}` : '已停止'}</span>`;
  const typeBadge = s.type ? `<span class="badge badge-muted">${escapeHtml(String(s.type))}</span>` : '';
  const meta = [];
  if (s.pid != null) meta.push(`PID ${escapeHtml(String(s.pid))}`);
  if (s.model) meta.push(`模型 ${escapeHtml(String(s.model))}`);
  if (s.autostart) meta.push('自启');
  const detail = [s.command && `命令: ${s.command}`, s.cwd && `目录: ${s.cwd}`].filter(Boolean).join('\n');

  return `<div class="card svc-card" data-name="${escapeHtml(s.name)}" style="margin-bottom:10px">
    <div class="row row-between" style="gap:8px">
      <div class="row" style="gap:8px;min-width:0">
        <span class="dot ${dotCls}" style="flex:none"></span>
        <strong class="truncate" style="font-size:14px">${escapeHtml(s.name)}</strong>
        ${typeBadge}
      </div>
      ${statusBadge}
    </div>
    ${meta.length ? `<div class="text-muted truncate" style="margin-top:6px;font-size:12px">${meta.join(' · ')}</div>` : ''}
    ${detail ? `<details style="margin-top:6px"><summary style="font-size:12px;color:var(--muted);cursor:pointer;min-height:28px;display:flex;align-items:center;gap:4px">命令/目录预览</summary><pre class="log-view" style="margin-top:6px;max-height:140px;font-size:11.5px">${escapeHtml(detail)}</pre></details>` : ''}
    <div class="row" style="gap:6px;margin-top:10px;flex-wrap:wrap">
      ${s.running
        ? `<button type="button" class="btn btn-sm btn-danger" data-act="stop">${icon('stop', 14)} 停止</button>
           <button type="button" class="btn btn-sm" data-act="restart">${icon('refresh', 14)} 重启</button>`
        : `<button type="button" class="btn btn-sm btn-primary" data-act="start">${icon('play', 14)} 启动</button>`}
      <button type="button" class="btn btn-sm" data-act="logs">${icon('logs', 14)} 日志</button>
      <button type="button" class="btn btn-sm btn-ghost" data-act="more" style="margin-left:auto">${icon('sliders', 14)} 设置</button>
    </div>
  </div>`;
}

/* ---------------- 更多设置 Sheet ---------------- */
function openServiceSheet(s, onDone) {
  const modelVal = escapeHtml(String(s.model ?? ''));
  openSheet({
    title: `${s.name} · 设置`,
    html: `<div class="stack" style="gap:16px">
      <div class="row row-between" style="gap:10px">
        <div class="field" style="flex:1 1 auto">
          <span class="field-label">开机自启</span>
          <span class="field-hint">切换后立即生效（危险操作）</span>
        </div>
        <label class="switch">
          <input type="checkbox" id="svc-autostart" ${s.autostart ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
      </div>
      <div class="field">
        <label class="field-label" for="svc-model">绑定模型</label>
        <input class="input" id="svc-model-input" type="text" value="${modelVal}" placeholder="模型名称（留空清除）">
        <span class="field-hint">保存后由服务端决定生效方式（危险操作）</span>
      </div>
      <button type="button" class="btn btn-primary" id="svc-model-save">${icon('save', 16)} 保存模型设置</button>
    </div>`,
    onMount(bodyEl, close) {
      const auto = bodyEl.querySelector('#svc-autostart');
      auto?.addEventListener('change', async () => {
        try {
          await apiFetch('/api/services/autostart', {
            method: 'POST', body: { name: s.name, enabled: auto.checked },
            dangerous: true, dangerousTitle: `切换自启：${s.name}`,
            dangerousDesc: `将 ${s.name} 的自启设置为 ${auto.checked ? '开启' : '关闭'}，确认执行？`,
          });
          toast(`自启已${auto.checked ? '开启' : '关闭'}`, 'success');
          onDone();
        } catch (err) {
          if (err && err.cancelled) return;
          toast(`设置失败: ${err?.message || err}`, 'error');
          auto.checked = !auto.checked; // 回滚 UI
        }
      });
      bodyEl.querySelector('#svc-model-save')?.addEventListener('click', async () => {
        const input = bodyEl.querySelector('#svc-model-input');
        const model = (input?.value ?? '').trim();
        try {
          await apiFetch('/api/services/model', {
            method: 'POST', body: { name: s.name, model },
            dangerous: true, dangerousTitle: `绑定模型：${s.name}`,
            dangerousDesc: `将 ${s.name} 的绑定模型设置为 ${model || '(清除)'}，确认执行？`,
          });
          toast('模型设置已保存', 'success');
          close();
          onDone();
        } catch (err) {
          if (err && err.cancelled) return;
          toast(`保存失败: ${err?.message || err}`, 'error');
        }
      });
    },
  });
}

/* ---------------- 页面入口 ---------------- */
export async function render(container, ctx) {
  let disposed = false;
  const ctrl = new AbortController();
  const signal = ctrl.signal;

  ctx.setHeader({ title: '服务管理', subtitle: '' });

  /* R18-P2-2: 页面级定时器追踪——scheduleTimer() 统一登记、cleanup() 统一 clearTimeout，
     回调执行时 disposed 则提前 return，杜绝卸载后回调 */
  const pendingTimers = new Set();
  function scheduleTimer(fn, ms) {
    const id = setTimeout(() => {
      pendingTimers.delete(id);
      if (disposed) return;
      fn();
    }, ms);
    pendingTimers.add(id);
    return id;
  }

  /* R18-P2-3: DOM 拆分——筛选栏(#svc-filter)只构建一次，列表(#svc-list)独立重绘；
     搜索框不随列表重建 → 输入不失焦，筛选按钮原位更新激活态 */
  container.innerHTML = `<div class="page-pad" id="svc-root">
    ${segTabsHtml('/ops/services')}
    <div id="svc-filter" style="margin-top:12px"></div>
    <div id="svc-list" style="margin-top:10px">${loadingHtml('正在加载服务列表...')}</div>
  </div>`;
  const root = container.querySelector('#svc-root');
  const filterEl = root.querySelector('#svc-filter');
  const listEl = root.querySelector('#svc-list');

  let services = [];
  let filter = 'all'; // all | running | stopped
  let keyword = '';
  let searchDebounce = null; // R18-P2-3: 搜索输入防抖定时器 id

  function applyFilter() {
    const kw = keyword.trim().toLowerCase();
    return services.filter((s) => {
      if (filter === 'running' && !s.running) return false;
      if (filter === 'stopped' && s.running) return false;
      if (kw && !(s.name.toLowerCase().includes(kw) || String(s.command).toLowerCase().includes(kw) || String(s.cwd).toLowerCase().includes(kw))) return false;
      return true;
    });
  }

  /* 筛选栏：只构建一次；筛选按钮原位更新激活态，搜索框只绑定一次 input 事件 */
  function renderFilterBar() {
    if (disposed) return;
    filterEl.innerHTML = `<div class="row" style="gap:6px;margin-bottom:10px">
      ${[['all', '全部'], ['running', '运行中'], ['stopped', '已停止']].map(([k, label]) =>
        `<button type="button" class="badge ${filter === k ? 'badge-ok' : 'badge-muted'}" data-filter="${k}" style="min-height:44px;min-width:44px;padding:0 14px">${label}</button>`).join('')}
      <input class="input" id="svc-search" type="search" placeholder="搜索名称/命令/目录" value="${escapeHtml(keyword)}" style="flex:1 1 120px;min-width:0">
    </div>`;

    filterEl.querySelectorAll('[data-filter]').forEach((el) => {
      el.addEventListener('click', () => {
        if (filter === el.dataset.filter) return;
        filter = el.dataset.filter;
        updateFilterButtons();
        renderList();
      });
    });
    const search = filterEl.querySelector('#svc-search');
    search?.addEventListener('input', () => {
      keyword = search.value;
      /* R18-P2-3: 150ms 防抖——只重绘列表，输入框永不重建（焦点/光标始终保留） */
      if (searchDebounce) {
        clearTimeout(searchDebounce);
        pendingTimers.delete(searchDebounce);
      }
      const id = setTimeout(() => {
        pendingTimers.delete(id);
        searchDebounce = null;
        if (disposed) return;
        renderList();
      }, 150);
      searchDebounce = id;
      pendingTimers.add(id);
    });
  }

  function updateFilterButtons() {
    filterEl.querySelectorAll('[data-filter]').forEach((el) => {
      const active = el.dataset.filter === filter;
      el.classList.toggle('badge-ok', active);
      el.classList.toggle('badge-muted', !active);
    });
  }

  /* R18-P2-3: 只重绘列表容器 #svc-list（筛选栏/搜索框不重建，输入不失焦） */
  function renderList() {
    if (disposed) return;
    const list = applyFilter();
    if (!services.length) {
      listEl.innerHTML = emptyHtml('暂无服务', '上游未返回任何服务定义');
      return;
    }
    listEl.innerHTML = list.length
      ? list.map(serviceCard).join('')
      : `<div class="state-box"><div class="state-title">没有匹配的服务</div><div class="state-desc">调整筛选条件或搜索关键字</div></div>`;

    listEl.querySelectorAll('.svc-card').forEach((card) => {
      const name = card.dataset.name;
      const s = services.find((x) => x.name === name);
      if (!s) return;
      card.querySelectorAll('[data-act]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const act = btn.dataset.act;
          if (act === 'logs') { ctx.navigate(`/ops/logs?service=${encodeURIComponent(name)}`); return; }
          if (act === 'more') { openServiceSheet(s, () => load()); return; }
          const actLabel = { start: '启动', stop: '停止', restart: '重启' }[act] || act;
          btn.disabled = true;
          try {
            await apiFetch(`/api/services/${act}`, {
              method: 'POST', body: { name },
              dangerous: true,
              dangerousTitle: `${actLabel}服务：${name}`,
              dangerousDesc: `确认对服务 ${name} 执行「${actLabel}」？`,
            });
            toast(`${actLabel}指令已发送：${name}`, 'success');
            scheduleTimer(() => load(), 600); /* R18-P2-2: 追踪定时器，cleanup 统一清理 */
          } catch (err) {
            if (err && err.cancelled) { btn.disabled = false; return; }
            toast(`${actLabel}失败: ${err?.message || err}`, 'error');
            btn.disabled = false;
          }
        });
      });
    });
  }

  /* R18-P2-3: loadSeq 请求序号——快速切换/刷新时仅最后一次请求可写 DOM，防乱序覆盖 */
  let loadSeq = 0;
  async function load() {
    if (disposed) return;
    const seq = ++loadSeq;
    listEl.innerHTML = loadingHtml('正在加载服务列表...');
    try {
      const data = await apiFetch('/api/services', { signal });
      if (disposed || signal.aborted || seq !== loadSeq) return;
      services = normalizeServices(data);
      renderList();
    } catch (err) {
      if (disposed || signal.aborted || seq !== loadSeq || (err && err.cancelled)) return;
      listEl.innerHTML = errorHtml(err?.message || '服务列表加载失败', 'svc-retry');
      listEl.querySelector('#svc-retry')?.addEventListener('click', () => load());
    }
  }

  // 分段栏跳转
  root.querySelectorAll('[data-seg]').forEach((el) => {
    el.addEventListener('click', () => {
      if (el.classList.contains('active')) return;
      ctx.navigate(el.dataset.seg);
    });
  });

  renderFilterBar();
  await load();

  return function cleanup() {
    disposed = true;
    ctrl.abort();
    closeSheet();
    /* R18-P2-2: 统一清理页面级定时器（含搜索防抖/启动后延迟刷新） */
    for (const id of pendingTimers) clearTimeout(id);
    pendingTimers.clear();
    searchDebounce = null;
  };
}

export default { render };