/* pages/goals.js — 目标模式管理（Ops 子页面）
 * 目标列表（筛选：全部/运行中/未运行）、新建目标 Sheet、详情 Sheet、
 * 停止/删除。上游所有写端点强制 X-GA-Confirm，统一走 apiFetch dangerous 确认。
 * 契约：export async function render(container, ctx) -> cleanup()
 */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, toast, loadingHtml, emptyHtml, errorHtml, openSheet, fmtTime,
} from '../core/ui.js';

/* ---------------- Ops 分段切换条（与 services.js 一致） ---------------- */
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

/* ---------------- 工具 ---------------- */
const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'running', label: '运行中' },
  { key: 'idle', label: '未运行' },
];

function clampPct(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
}

function progressBar(pctVal) {
  return `<div class="progress"><div class="progress-bar" style="width:${clampPct(pctVal).toFixed(0)}%"></div></div>`;
}

function fmtDur(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h}时${m}分`;
  if (m) return `${m}分${r}秒`;
  return `${r}秒`;
}

function statusBadge(g) {
  if (g.running === true) return '<span class="badge badge-ok">运行中</span>';
  const st = String(g.status || '').toLowerCase();
  const cls = (st === 'failed' || st === 'error') ? 'badge-err' : 'badge-muted';
  return `<span class="badge ${cls}">${escapeHtml(String(g.status || '未知'))}</span>`;
}

/* ---------------- 目标卡片 ---------------- */
function goalCard(g) {
  const id = escapeHtml(String(g.id ?? ''));
  /* R20-T3: aria-label 用条目名（多卡片同名按钮需可区分） */
  const label = escapeHtml(String(g.objective || g.id || '(未命名目标)'));
  const meta = [];
  if (g.elapsed_seconds != null) meta.push(`已用 ${fmtDur(g.elapsed_seconds)}`);
  if (g.remaining_seconds != null) meta.push(`剩余 ${fmtDur(g.remaining_seconds)}`);
  if (g.turns_used != null && g.max_turns != null) meta.push(`轮次 ${g.turns_used}/${g.max_turns}`);
  if (g.origin) meta.push(`来源 ${g.origin}`);
  if (g.mod_time != null) { const t = fmtTime(g.mod_time); if (t) meta.push(String(t)); }

  return `<div class="card" style="margin-bottom:10px">
    <div class="row row-between" style="gap:8px">
      <strong class="truncate" style="font-size:14px;flex:1">${escapeHtml(String(g.objective || g.id || '(未命名目标)'))}</strong>
      ${statusBadge(g)}
    </div>
    ${meta.length ? `<div class="text-muted truncate" style="margin-top:6px;font-size:12px">${meta.map(escapeHtml).join(' · ')}</div>` : ''}
    <div style="margin-top:8px">
      <div class="row row-between" style="font-size:11px;color:var(--muted)"><span>预算</span><span>${clampPct(g.budget_percent).toFixed(0)}%</span></div>
      ${progressBar(g.budget_percent)}
      <div class="row row-between" style="font-size:11px;color:var(--muted);margin-top:6px"><span>轮次</span><span>${g.turns_used != null && g.max_turns != null ? `${g.turns_used}/${g.max_turns}` : `${clampPct(g.turn_percent).toFixed(0)}%`}</span></div>
      ${progressBar(g.turn_percent)}
    </div>
    <div class="row" style="gap:6px;margin-top:10px;flex-wrap:wrap">
      <button type="button" class="btn btn-sm" data-act="detail" data-id="${id}" aria-label="查看目标详情：${label}">${icon('logs', 14)} 详情</button>
      ${g.running === true ? `<button type="button" class="btn btn-sm btn-ghost" data-act="goal-output" data-id="${id}" aria-label="查看运行日志：${label}">${icon('logs', 14)} 日志</button>` : ''}
      ${g.running === true ? `<button type="button" class="btn btn-sm btn-danger" data-act="stop" data-id="${id}" aria-label="停止目标：${label}">${icon('stop', 14)} 停止</button>` : ''}
      <button type="button" class="btn btn-sm btn-ghost" data-act="delete" data-id="${id}" style="margin-left:auto" aria-label="删除目标：${label}">${icon('trash', 14)} 删除</button>
    </div>
  </div>`;
}
/* ---------------- 日志文本提取（兼容 JSON 对象或纯文本响应） ---------------- */
function extractLogText(data) {
  if (data == null) return '';
  if (typeof data === 'string') return data;
  if (typeof data === 'object') {
    for (const k of ['output', 'log', 'content', 'text']) {
      if (typeof data[k] === 'string' && data[k]) return data[k];
    }
    if (Array.isArray(data.lines)) return data.lines.join('\n');
    try { return JSON.stringify(data, null, 2); } catch { return String(data); }
  }
  return String(data);
}

/* ---------------- 详情 Sheet ---------------- */
function openGoalDetail(g, onRefresh, opts = {}) {
  const rows = [
    ['ID', g.id],
    ['状态', g.status],
    ['运行中', g.running === true ? '是' : '否'],
    ['来源', g.origin],
    ['开始时间', g.start_time != null ? String(fmtTime(g.start_time) || '') : ''],
    ['更新时间', g.mod_time != null ? String(fmtTime(g.mod_time) || '') : ''],
    ['预算', g.budget_seconds != null ? `${fmtDur(g.elapsed_seconds)} / ${fmtDur(g.budget_seconds)}（${clampPct(g.budget_percent).toFixed(0)}%）` : ''],
    ['剩余', g.remaining_seconds != null ? fmtDur(g.remaining_seconds) : ''],
    ['轮次', g.max_turns != null ? `${g.turns_used ?? 0} / ${g.max_turns}（${clampPct(g.turn_percent).toFixed(0)}%）` : ''],
    ['日志文件', g.log_file ? `${g.log_file}${g.log_exists ? '' : '（不存在）'}` : ''],
  ].filter(([, v]) => v != null && v !== '');

  openSheet({
    title: '目标详情',
    html: `<div class="stack" style="gap:12px">
      <div class="field">
        <span class="field-label">目标</span>
        <div style="font-size:13px;line-height:1.6;white-space:pre-wrap;word-break:break-word">${escapeHtml(String(g.objective || ''))}</div>
      </div>
      ${g.last_event ? `<div class="field"><span class="field-label">最近事件</span><pre class="log-view" style="max-height:140px;font-size:11.5px">${escapeHtml(String(g.last_event))}</pre></div>` : ''}
      <div class="stack" style="gap:8px">
        ${rows.map(([k, v]) => `<div class="row row-between" style="gap:10px;font-size:12.5px"><span class="text-muted" style="flex:none">${escapeHtml(k)}</span><span class="truncate" style="text-align:right">${escapeHtml(String(v))}</span></div>`).join('')}
      </div>
      <div class="field">
        <div class="row row-between" style="gap:8px">
          <span class="field-label" style="margin:0">运行日志</span>
          <button type="button" class="btn btn-sm" id="goal-log-btn">${icon('logs', 14)} 查看日志</button>
        </div>
        <pre class="log-view" id="goal-log-pre" style="display:none;max-height:220px;font-size:11.5px;overflow:auto;margin-top:8px"></pre>
      </div>
      <div class="field">
        <span class="field-label">追加引导${g.running === true ? '' : '（目标当前未在运行）'}</span>
        <textarea class="textarea" id="goal-steer-input" rows="2" placeholder="输入引导或纠偏指令..."></textarea>
        <button type="button" class="btn btn-primary" id="goal-steer-btn" style="margin-top:8px">${icon('play', 16)} 发送引导</button>
      </div>
    </div>`,
    onMount(bodyEl) {
      const isDisposed = () => (typeof opts.isDisposed === 'function' ? opts.isDisposed() : false);

      /* 查看/刷新运行日志（/api/goals/output，可重复点击刷新） */
      const logBtn = bodyEl.querySelector('#goal-log-btn');
      const logPre = bodyEl.querySelector('#goal-log-pre');
      const loadLog = async () => {
        if (logBtn.disabled) return;
        logBtn.disabled = true;
        const oldHtml = logBtn.innerHTML;
        logBtn.textContent = '加载中...';
        try {
          /* R20-T3: 改用 /api/goals/output 契约端点（FEATURE_MATRIX #6：id + max_bytes） */
          const data = await apiFetch(`/api/goals/output?id=${encodeURIComponent(g.id)}&max_bytes=200000`);
          if (isDisposed()) return;
          const text = extractLogText(data);
          if (text) {
            const truncNote = (data && typeof data === 'object' && data.truncated === true) ? '\n…（输出已被截断）' : '';
            logPre.textContent = text + truncNote;
            logPre.style.color = '';
          } else {
            /* 空态：无输出（区别于接口异常态） */
            logPre.textContent = '(暂无输出)';
            logPre.style.color = 'var(--muted)';
          }
          logPre.style.display = 'block';
          logPre.scrollTop = logPre.scrollHeight; /* 跳到最新日志 */
        } catch (err) {
          if (err && (err.cancelled || err.name === 'AbortError')) return;
          if (isDisposed()) return;
          if (err && err.status === 404) {
            /* 空态：404 = 输出文件不存在，非接口异常 */
            logPre.textContent = '(暂无输出)';
            logPre.style.color = 'var(--muted)';
          } else {
            /* 异常态：接口/网络错误 */
            logPre.textContent = '日志加载失败：' + (err?.message || err);
            logPre.style.color = '';
          }
          logPre.style.display = 'block';
        } finally {
          if (!isDisposed() && logBtn.isConnected) {
            logBtn.disabled = false;
            logBtn.innerHTML = oldHtml;
          }
        }
      };
      logBtn.addEventListener('click', loadLog);
      if (opts.autoLog === true) loadLog();

      /* 发送引导/纠偏指令（危险操作确认） */
      const steerBtn = bodyEl.querySelector('#goal-steer-btn');
      const steerInput = bodyEl.querySelector('#goal-steer-input');
      steerBtn.addEventListener('click', async () => {
        const message = steerInput.value.trim();
        if (!message) { toast('请输入引导或纠偏指令', 'warn'); return; }
        steerBtn.disabled = true;
        try {
          await apiFetch(`/api/goals/${encodeURIComponent(g.id)}/steer`, {
            method: 'POST',
            body: { message },
            dangerous: true,
            dangerousTitle: '发送目标引导',
            dangerousDesc: `将向目标 ${g.id} 发送引导/纠偏指令：\n${message}\n确认执行？`,
          });
          toast('引导指令已发送', 'success');
          steerInput.value = '';
          if (!isDisposed() && typeof onRefresh === 'function') onRefresh();
        } catch (err) {
          if (err && err.cancelled) { /* 用户取消确认，不提示 */ }
          else toast(`发送失败：${err?.message || err}`, 'error');
        } finally {
          if (!isDisposed() && steerBtn.isConnected) steerBtn.disabled = false;
        }
      });
    },
  });
}

/* ---------------- 新建目标 Sheet ---------------- */
function openNewGoalSheet(onDone) {
  openSheet({
    title: '新建目标',
    html: `<div class="stack" style="gap:14px">
      <div class="field">
        <label class="field-label" for="goal-obj">目标描述</label>
        <textarea class="textarea" id="goal-obj" rows="4" placeholder="描述要达成的目标..."></textarea>
      </div>
      <div class="grid-2" style="gap:10px">
        <div class="field">
          <label class="field-label" for="goal-budget">预算（分钟）</label>
          <input class="input" id="goal-budget" type="number" min="1" max="1440" value="60" inputmode="numeric">
        </div>
        <div class="field">
          <label class="field-label" for="goal-turns">最大轮次</label>
          <input class="input" id="goal-turns" type="number" min="1" max="500" value="30" inputmode="numeric">
        </div>
      </div>
      <button type="button" class="btn btn-primary" id="goal-start-btn">${icon('play', 16)} 启动目标</button>
    </div>`,
    onMount(bodyEl, close) {
      const btn = bodyEl.querySelector('#goal-start-btn');
      btn.addEventListener('click', async () => {
        const objective = bodyEl.querySelector('#goal-obj').value.trim();
        const budget = parseInt(bodyEl.querySelector('#goal-budget').value, 10) || 60;
        const turns = parseInt(bodyEl.querySelector('#goal-turns').value, 10) || 30;
        if (!objective) { toast('请填写目标描述', 'warn'); return; }
        btn.disabled = true;
        try {
          await apiFetch('/api/goals/start', {
            method: 'POST',
            body: { objective, budget_minutes: budget, max_turns: turns },
            dangerous: true,
            dangerousTitle: '启动新目标',
            dangerousDesc: `目标：${objective}\n预算 ${budget} 分钟 / 最多 ${turns} 轮。服务器将启动目标进程，确认执行？`,
          });
          toast('目标已启动', 'success');
          close();
          onDone();
        } catch (err) {
          if (err && err.cancelled) { /* 用户取消确认 */ }
          else toast(`启动失败：${err?.message || err}`, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    },
  });
}

/* ---------------- 页面渲染 ---------------- */
export async function render(container, ctx) {
  ctx.setHeader({ title: '目标', subtitle: 'Goal Mode' });
  const ac = new AbortController();
  let disposed = false; /* 页面销毁标志：cleanup 后阻止异步回调写 DOM */
  let filter = 'all';
  let goals = [];

  container.innerHTML = `
    <div class="page-pad">
      ${segTabsHtml('/ops/goals')}
      <div class="row row-between" style="gap:8px;margin:12px 0;flex-wrap:wrap">
        <div class="row scroll-x" style="gap:6px" id="goal-filters">
          ${FILTERS.map((f) => `<button type="button" class="btn btn-sm${f.key === filter ? ' btn-primary' : ''}" data-filter="${f.key}">${f.label}</button>`).join('')}
        </div>
        <div class="row" style="gap:6px">
          <button type="button" class="btn btn-sm btn-ghost" id="goal-refresh">${icon('refresh', 14)} 刷新</button>
          <button type="button" class="btn btn-sm btn-primary" id="goal-new">${icon('plus', 14)} 新建</button>
        </div>
      </div>
      <div id="goal-list">${loadingHtml('加载目标...')}</div>
    </div>`;

  const listEl = container.querySelector('#goal-list');

  function visibleGoals() {
    if (filter === 'running') return goals.filter((g) => g.running === true);
    if (filter === 'idle') return goals.filter((g) => g.running !== true);
    return goals;
  }

  function renderList() {
    const list = visibleGoals();
    if (!list.length) {
      listEl.innerHTML = emptyHtml(
        '暂无目标',
        goals.length ? '当前筛选条件下没有目标。' : '点右上角「新建」启动第一个目标。',
      );
      return;
    }
    listEl.innerHTML = list.map(goalCard).join('');
  }

  async function load() {
    if (disposed) return;
    try {
      const data = await apiFetch('/api/goals/list', { signal: ac.signal });
      goals = Array.isArray(data && data.goals) ? data.goals : [];
      renderList();
    } catch (err) {
      if (!err || err.name === 'AbortError' || err.cancelled) return;
      listEl.innerHTML = errorHtml(err?.message || String(err), 'goal-retry');
      const rb = listEl.querySelector('#goal-retry');
      if (rb) rb.addEventListener('click', () => load());
    }
  }

  /* 事件委托：筛选 */
  container.querySelector('#goal-filters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn || btn.dataset.filter === filter) return;
    filter = btn.dataset.filter;
    container.querySelectorAll('#goal-filters [data-filter]').forEach((b) => {
      b.classList.toggle('btn-primary', b.dataset.filter === filter);
    });
    renderList();
  });

  container.querySelector('#goal-refresh').addEventListener('click', () => load());
  container.querySelector('#goal-new').addEventListener('click', () => openNewGoalSheet(() => load()));

  /* 事件委托：卡片操作 */
  listEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = btn.dataset.id;
    const act = btn.dataset.act;
    if (act === 'detail') {
      const g = goals.find((x) => String(x.id) === id);
      if (g) openGoalDetail(g, () => load(), { isDisposed: () => disposed });
      return;
    }
    /* R20-T3: data-act 语义化——goal-output（原 "log"，消除与通用选择器的歧义） */
    if (act === 'goal-output') {
      const g = goals.find((x) => String(x.id) === id);
      if (g) openGoalDetail(g, () => load(), { autoLog: true, isDisposed: () => disposed });
      return;
    }
    if (act === 'stop') {
      try {
        await apiFetch('/api/goals/stop', {
          method: 'POST',
          body: { id },
          dangerous: true,
          dangerousTitle: '停止目标',
          dangerousDesc: `将终止运行中的目标 ${id}，确认执行？`,
        });
        toast('停止指令已发送', 'success');
        load();
      } catch (err) {
        if (err && err.cancelled) return;
        toast(`停止失败：${err?.message || err}`, 'error');
      }
      return;
    }
    if (act === 'delete') {
      try {
        await apiFetch('/api/goals/delete', {
          method: 'POST',
          body: { id },
          dangerous: true,
          dangerousTitle: '删除目标',
          dangerousDesc: `将永久删除目标 ${id} 及其记录，不可恢复，确认执行？`,
        });
        toast('目标已删除', 'success');
        load();
      } catch (err) {
        if (err && err.cancelled) return;
        toast(`删除失败：${err?.message || err}`, 'error');
      }
    }
  });

  /* Ops 分段条跳转 */
  container.querySelectorAll('[data-seg]').forEach((el) => {
    el.addEventListener('click', () => ctx.navigate(el.dataset.seg));
  });

  await load();
  const timer = setInterval(() => { if (!document.hidden && !disposed) load(); }, 8000);
  return () => { disposed = true; clearInterval(timer); ac.abort(); };
}