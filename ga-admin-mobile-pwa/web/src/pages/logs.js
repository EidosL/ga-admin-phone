/* pages/logs.js — 实时流式日志 + Ops 顶部分段栏
 * 服务选择器 + 回溯行数(50/100/200/500) + SSE 实时流（openSSE），
 * 暂停缓冲 / 自动滚底 / 关键字过滤 / 清空 / 复制，内存上限 2000 行。
 * cleanup() 中必须 sse.close() 防止连接泄漏。
 * 契约：export function render(container, ctx) -> cleanup()
 * 注意：router 不 await render，必须同步返回 cleanup（async 函数返回 Promise，
 * router 的 typeof 检查会失败 → cleanup 永不注册 → SSE 泄漏）。R2-P1-2。
 */
import { apiFetch, openSSE } from '../core/api.js';
import { icon } from '../core/icons.js';
import { escapeHtml, toast, loadingHtml, emptyHtml, errorHtml, copyText } from '../core/ui.js';

const MAX_LINES = 2000;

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

/* ---------------- 页面入口 ---------------- */
export function render(container, ctx) {
  let disposed = false;
  const ctrl = new AbortController();
  const signal = ctrl.signal;

  ctx.setHeader({ title: '实时日志', subtitle: '' });

  container.innerHTML = `<div class="page-pad" id="log-root">
    ${segTabsHtml('/ops/logs')}
    <div id="log-body" style="margin-top:12px">${loadingHtml('正在加载服务列表...')}</div>
  </div>`;
  const root = container.querySelector('#log-root');
  const body = root.querySelector('#log-body');

  /* 日志状态 */
  let lines = [];            // 已展示行（含过滤前原始行），上限 MAX_LINES
  let pending = [];          // 暂停期间的缓冲
  let paused = false;
  let autoScroll = true;
  let keyword = '';
  let currentService = '';
  let currentLines = 200;
  let sse = null;            // openSSE 句柄
  let streamOpen = false;    // SSE 流已建立（onOpen 置位；onError/重连清零）
  let rafId = 0;
  let services = [];

  /* ---------- 渲染 ---------- */
  function renderLogView() {
    rafId = 0;
    if (disposed) return;
    const view = body.querySelector('#log-view');
    if (!view) return;
    const kw = keyword.trim().toLowerCase();
    const shown = kw ? lines.filter((l) => l.toLowerCase().includes(kw)) : lines;
    if (shown.length) {
      view.textContent = shown.join('\n');
    } else if (lines.length && kw) {
      view.innerHTML = '<div class="log-waiting">无匹配日志行</div>';
    } else if (streamOpen && !paused) {
      // R2-P1-2：已建立 SSE 流但尚未收到任何日志行 → 等待占位，避免首屏空白
      view.innerHTML = '<div class="log-waiting"><span class="dot-pulse" aria-hidden="true"></span>已连接，等待新日志…</div>';
    } else {
      view.textContent = '';
    }
    const countEl = body.querySelector('#log-count');
    if (countEl) {
      countEl.textContent = kw
        ? `${shown.length}/${lines.length} 行匹配`
        : `${lines.length} 行${paused ? `（缓冲 ${pending.length}）` : ''}`;
    }
    if (autoScroll && !paused) view.scrollTop = view.scrollHeight;
  }

  function scheduleRender() {
    if (!rafId && !disposed) rafId = requestAnimationFrame(renderLogView);
  }

  function appendLines(arr) {
    if (!arr.length) return;
    if (paused) {
      pending.push(...arr);
      if (pending.length > MAX_LINES) pending = pending.slice(-MAX_LINES);
      updateBadge();
      scheduleRender();
      return;
    }
    lines.push(...arr);
    if (lines.length > MAX_LINES) lines = lines.slice(-MAX_LINES);
    scheduleRender();
  }

  /* ---------- SSE ---------- */
  function setStatus(state) {
    const badge = body.querySelector('#log-status');
    if (!badge) return;
    const map = {
      live: ['dot-ok', '已连接'],
      connecting: ['', '连接中'],
      paused: ['dot-warn', '已暂停'],
      error: ['dot-err', '重连中/已断开'],
    };
    const [dot, text] = map[state] || map.connecting;
    badge.innerHTML = `<span class="sse-badge"><span class="dot ${dot}"></span>${text}</span>`;
  }

  function extractLines(data) {
    if (typeof data === 'string') {
      const s = data.trim();
      if (!s) return [];
      try { const j = JSON.parse(s); if (j && typeof j === 'object') return extractLines(j); } catch (e) { /* plain text line */ }
      return [data];
    }
    if (!data || typeof data !== 'object') return [];
    if (Array.isArray(data.lines)) return data.lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l)));
    if (typeof data.line === 'string') return [data.line];
    if (typeof data.text === 'string') return [data.text];
    if (typeof data.message === 'string') return [data.message];
    if (typeof data.data === 'string') return [data.data];
    return [];
  }

  function connect() {
    if (disposed || !currentService) return;
    if (sse) { try { sse.close(); } catch (e) { /* noop */ } sse = null; }
    lines = [];
    pending = [];
    streamOpen = false;
    setStatus('connecting');
    const url = `/api/logs/${encodeURIComponent(currentService)}/stream?lines=${currentLines}`;
    sse = openSSE(url, {
      onOpen: () => {
        if (disposed) return;
        streamOpen = true;
        setStatus(paused ? 'paused' : 'live');
        scheduleRender(); // 立即渲染"已连接，等待新日志…"占位
      },
      onEvent: (name, data) => {
        if (disposed) return;
        if (name === 'snapshot' || name === 'reset' || name === 'history') {
          const arr = extractLines(data);
          lines = arr.slice(-MAX_LINES);
          pending = [];
          scheduleRender();
          if (!paused) setStatus('live');
          return;
        }
        if (name === 'log' || name === 'line' || name === 'message') {
          appendLines(extractLines(data));
          if (!paused) setStatus('live');
          return;
        }
        // 其他事件（ping/status 等）忽略，但保持连接状态
      },
      onError: (err) => {
        if (disposed) return;
        streamOpen = false;
        setStatus('error');
        scheduleRender(); // 撤下等待占位
      },
    });
  }

  /* ---------- UI 骨架 ---------- */
  function renderShell() {
    const svcOptions = services.map((s) =>
      `<option value="${escapeHtml(s.name)}"${s.name === currentService ? ' selected' : ''}>${escapeHtml(s.name)}${s.running ? ' ●' : ''}</option>`).join('');
    body.innerHTML = `
      <div class="row" style="gap:6px;margin-bottom:10px">
        <select class="select" id="log-svc" aria-label="选择服务" style="flex:1 1 140px;min-width:0">${svcOptions || '<option value="">(无服务)</option>'}</select>
        <select class="select" id="log-lines" aria-label="回溯行数" style="flex:0 0 92px">
          ${[50, 100, 200, 500].map((n) => `<option value="${n}"${n === currentLines ? ' selected' : ''}>${n} 行</option>`).join('')}
        </select>
        <button type="button" class="icon-btn" id="log-reconnect" aria-label="重连" title="重连">${icon('refresh', 18)}</button>
      </div>
      <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
        <span id="log-status"></span>
        <span class="text-muted" id="log-count" style="font-size:11.5px"></span>
        <button type="button" class="btn btn-sm" id="log-pause" style="margin-left:auto">${icon('pause', 14)} 暂停</button>
        <label class="switch" title="自动滚底" style="min-width:44px">
          <input type="checkbox" id="log-autoscroll" ${autoScroll ? 'checked' : ''} aria-label="自动滚底">
          <span class="slider"></span>
        </label>
      </div>
      <div class="row" style="gap:6px;margin-bottom:10px">
        <input class="input" id="log-filter" type="search" placeholder="关键字过滤..." value="${escapeHtml(keyword)}" style="flex:1 1 120px;min-width:0">
        <button type="button" class="btn btn-sm" id="log-clear">${icon('trash', 14)} 清空</button>
        <button type="button" class="btn btn-sm" id="log-copy">${icon('copy', 14)} 复制</button>
      </div>
      <div class="log-view" id="log-view" tabindex="0" aria-label="日志输出"></div>`;

    setStatus(paused ? 'paused' : 'connecting');

    body.querySelector('#log-svc')?.addEventListener('change', (e) => {
      currentService = e.target.value;
      if (currentService) connect();
    });
    body.querySelector('#log-lines')?.addEventListener('change', (e) => {
      currentLines = Number(e.target.value) || 200;
      connect();
    });
    body.querySelector('#log-reconnect')?.addEventListener('click', () => connect());
    body.querySelector('#log-pause')?.addEventListener('click', () => {
      paused = !paused;
      const btn = body.querySelector('#log-pause');
      if (btn) btn.innerHTML = paused ? `${icon('play', 14)} 继续` : `${icon('pause', 14)} 暂停`;
      if (!paused && pending.length) {
        lines.push(...pending);
        pending = [];
        if (lines.length > MAX_LINES) lines = lines.slice(-MAX_LINES);
      }
      setStatus(paused ? 'paused' : 'live');
      scheduleRender();
    });
    body.querySelector('#log-autoscroll')?.addEventListener('change', (e) => {
      autoScroll = e.target.checked;
      if (autoScroll) scheduleRender();
    });
    body.querySelector('#log-filter')?.addEventListener('input', (e) => {
      keyword = e.target.value;
      scheduleRender();
    });
    body.querySelector('#log-clear')?.addEventListener('click', () => {
      lines = [];
      pending = [];
      scheduleRender();
    });
    body.querySelector('#log-copy')?.addEventListener('click', async () => {
      const kw = keyword.trim().toLowerCase();
      const shown = kw ? lines.filter((l) => l.toLowerCase().includes(kw)) : lines;
      if (!shown.length) { toast('没有可复制的日志', 'error'); return; }
      const ok = await copyText(shown.join('\n')); /* R14-B T1: 统一复制，含 execCommand 回退 */
      if (ok) toast(`已复制 ${shown.length} 行`, 'success');
      else toast('复制失败（剪贴板权限）', 'error');
    });
  }

  /* ---------- 加载服务列表并初始化 ---------- */
  async function init() {
    body.innerHTML = loadingHtml('正在加载服务列表...');
    try {
      const data = await apiFetch('/api/services', { signal });
      if (disposed || signal.aborted) return;
      const list = Array.isArray(data) ? data : (data && Array.isArray(data.services) ? data.services : []);
      services = list.map((s) => {
        const status = String(s.status ?? s.state ?? '').toLowerCase();
        return {
          name: String(s.name ?? s.id ?? ''),
          running: s.running === true || status === 'running' || status === 'up' || status === 'active',
        };
      }).filter((s) => s.name);
    } catch (err) {
      if (disposed || signal.aborted) return;
      services = [];
      toast(`服务列表加载失败: ${err?.message || err}`, 'error');
    }

    if (!services.length) {
      body.innerHTML = emptyHtml('暂无可用服务', '上游未返回服务定义，无法查看日志');
      return;
    }

    // 默认选中：ctx.query.service 或第一个运行中服务
    const want = ctx.query && ctx.query.service ? decodeURIComponent(String(ctx.query.service)) : '';
    const found = services.find((s) => s.name === want);
    currentService = found ? found.name : (services.find((s) => s.running)?.name || services[0].name);

    renderShell();
    connect();
  }

  // 分段栏跳转
  root.querySelectorAll('[data-seg]').forEach((el) => {
    el.addEventListener('click', () => {
      if (el.classList.contains('active')) return;
      ctx.navigate(el.dataset.seg);
    });
  });

  // R2-P1-2：render 必须同步返回 cleanup（router 不 await）。
  // init 异步自走：自动加载服务列表 → 自动选中（?service= 优先，否则第一个运行中服务）
  // → 自动建立 SSE 流。失败时渲染错误占位 + 重试。
  init().catch((err) => {
    console.error('[logs] 初始化失败:', err);
    if (disposed || !body) return;
    body.innerHTML = errorHtml(err?.message || '初始化失败', 'log-init-retry');
    body.querySelector('#log-init-retry')?.addEventListener('click', () => {
      init().catch(() => { /* 再次失败维持错误占位 */ });
    });
  });

  return function cleanup() {
    disposed = true;
    ctrl.abort();
    if (rafId) cancelAnimationFrame(rafId);
    if (sse) { try { sse.close(); } catch (e) { /* noop */ } sse = null; }
  };
}

export default { render };