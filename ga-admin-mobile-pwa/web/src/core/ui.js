/* core/ui.js — UI 原语：转义 / Toast / 确认弹窗 / 底部抽屉 / 状态占位
 * 契约见 ARCHITECTURE.md §2。所有弹层挂载于 #sheet-root / #toast-root。
 */

/** HTML 转义（所有动态文本必须经过） */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ---------------- Toast ---------------- */

const TOAST_ICONS = { success: 'check', error: 'x', warn: 'alert' };

/**
 * 轻提示。
 * @param {string} msg
 * @param {'info'|'success'|'error'|'warn'} type
 */
export function toast(msg, type = 'info') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', 'status');
  const ic = TOAST_ICONS[type] ? `<span class="ic-slot">${iconMarkup(type)}</span>` : '';
  el.innerHTML = `${ic}<span>${escapeHtml(msg)}</span>`;
  root.appendChild(el);
  // 最多同时 3 条
  while (root.children.length > 3) root.removeChild(root.firstChild);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 220);
  }, 2600);
  return el;
}

/* 延迟导入避免循环：icons 是纯函数模块，直接静态引入即可 */
import { icon as iconMarkup } from './icons.js';

/* ---------------- 底部抽屉 Sheet ---------------- */

const sheetStack = [];
let sheetTitleSeq = 0; // R16-B P1-3: sheet 标题唯一 id 序列（aria-labelledby）

/* ---------------- P2-2: Esc 关闭最上层弹层 ---------------- */

let escListenerBound = false;

function onEscKeydown(e) {
  if (e.key !== 'Escape') return;
  const top = sheetStack[sheetStack.length - 1];
  if (!top) return;
  e.preventDefault();
  top.close();
}

/** 监听器随栈同步：栈非空时挂载，栈空时移除（防内存泄漏） */
function syncEscListener() {
  if (sheetStack.length > 0 && !escListenerBound) {
    document.addEventListener('keydown', onEscKeydown);
    escListenerBound = true;
  } else if (sheetStack.length === 0 && escListenerBound) {
    document.removeEventListener('keydown', onEscKeydown);
    escListenerBound = false;
  }
}

/* ---------------- R17-P1-3: 背景 inert 同步 + Tab 焦点陷阱 ---------------- */

/**
 * 主应用背景容器清单（基于 web/index.html 实际层级）。
 * 注意：#sheet-root / #toast-root 是弹层挂载点，绝不能设 inert；
 * openSheet 挂在 #sheet-root、confirmSheet 挂在 body，天然不受影响。
 */
const BG_INERT_IDS = ['app-header', 'offline-banner', 'app-main', 'bottom-nav'];

/** 按弹层栈同步背景 inert/aria-hidden：栈非空时设置，栈空时恢复
 *  R20-T1: 栈深 > 1 时对非栈顶 backdrop 设 inert + aria-hidden，仅栈顶可交互 */
function syncBackgroundInert() {
  const active = sheetStack.length > 0;
  for (const id of BG_INERT_IDS) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (active) {
      el.inert = true;
      el.setAttribute('aria-hidden', 'true');
    } else {
      el.inert = false;
      el.removeAttribute('inert');
      el.removeAttribute('aria-hidden');
    }
  }
  /* R20-T1: 嵌套弹层——非栈顶 backdrop 设 inert，仅栈顶恢复可交互 */
  for (let i = 0; i < sheetStack.length; i++) {
    const entry = sheetStack[i];
    const bd = entry && entry.backdrop;
    if (!bd || !bd.isConnected) continue;
    if (i === sheetStack.length - 1) {
      bd.inert = false;
      bd.removeAttribute('inert');
      bd.removeAttribute('aria-hidden');
    } else {
      bd.inert = true;
      bd.setAttribute('aria-hidden', 'true');
    }
  }
}

/** R20-T1: 弹层关闭动画时长（ms）——系统开启"减弱动态效果"时同步移除 */
function getSheetCloseDelay() {
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)')?.matches) return 0;
  return 160;
}

/** 可聚焦元素选择器（WCAG 2.1 对话框焦点循环） */
const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** 查询面板内所有可见且非禁用的可聚焦元素 */
function queryFocusable(panel) {
  return Array.from(panel.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
    // 过滤隐藏元素（offsetParent 为 null 且非 fixed 定位）
    if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
    return true;
  });
}

/**
 * Tab / Shift+Tab 焦点陷阱。
 * @param {HTMLElement} panel
 * @returns {() => void} 解绑清理函数（弹层关闭时必须调用，防内存泄漏）
 */
function bindFocusTrap(panel) {
  const onKeyDown = (e) => {
    if (e.key !== 'Tab') return;
    const focusables = queryFocusable(panel);
    if (focusables.length === 0) {
      e.preventDefault();
      panel.focus({ preventScroll: true });
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const activeEl = document.activeElement;
    const inside = panel.contains(activeEl);
    if (e.shiftKey) {
      // Shift+Tab：焦点在首个可聚焦元素 / 面板自身 / 面板外 → 跳到最后一个
      if (!inside || activeEl === first || activeEl === panel) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      }
    } else if (!inside || activeEl === last) {
      // Tab：焦点在最后一个可聚焦元素 / 面板外 → 跳到第一个
      e.preventDefault();
      first.focus({ preventScroll: true });
    }
  };
  panel.addEventListener('keydown', onKeyDown);
  return function unbind() {
    panel.removeEventListener('keydown', onKeyDown);
  };
}

/**
 * 打开底部抽屉。
 * @param {{title: string, html: string, onMount?: (bodyEl: HTMLElement, close: () => void) => void}} opts
 * @returns {{close: () => void, el: HTMLElement}}
 */
export function openSheet({ title = '', html = '', onMount } = {}) {
  const root = document.getElementById('sheet-root');
  if (!root) throw new Error('#sheet-root 不存在');

  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  /* R16-B P1-3: 唯一标题 id + aria-labelledby（读屏播报标题；aria-label 保留作空标题回退） */
  const titleId = `ga-sheet-title-${++sheetTitleSeq}`;
  backdrop.innerHTML = `
    <div class="sheet-panel" role="dialog" aria-modal="true" aria-labelledby="${titleId}" aria-label="${escapeHtml(title)}">
      <div class="sheet-handle"></div>
      <div class="sheet-head">
        <div class="sheet-title" id="${titleId}">${escapeHtml(title)}</div>
        <button type="button" class="icon-btn sheet-close-btn" aria-label="关闭">${iconMarkup('x', 20)}</button>
      </div>
      <div class="sheet-body">${html}</div>
    </div>`;

  const panel = backdrop.querySelector('.sheet-panel');
  const bodyEl = backdrop.querySelector('.sheet-body');

  /* R16-B P1-3: 焦点管理——记录原焦点，打开时移入面板，关闭时恢复 */
  const prevFocus = document.activeElement;
  panel.setAttribute('tabindex', '-1');
  /* R17-P1-3: Tab/Shift+Tab 焦点陷阱（close 时解绑） */
  const unbindFocusTrap = bindFocusTrap(panel);

  let closed = false;
  /* R20-T1: immediate=true 跳过关闭动画同步移除 DOM（路由切换批量清理用） */
  const close = (immediate = false) => {
    if (closed) return;
    closed = true;
    const idx = sheetStack.indexOf(api);
    if (idx >= 0) sheetStack.splice(idx, 1);
    syncEscListener(); // P2-2: 栈空时同步移除 Esc 监听
    unbindFocusTrap(); // R17-P1-3: 解绑焦点陷阱（防内存泄漏）
    syncBackgroundInert(); // R17-P1-3: 栈空时恢复背景
    const delay = immediate ? 0 : getSheetCloseDelay();
    if (!immediate) backdrop.classList.add('closing');
    const removeNow = () => {
      backdrop.remove();
      // R16-B/R20-T1: 仅当弹层栈清空且元素仍在文档中时恢复焦点
      if (sheetStack.length === 0 && prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) {
        try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
      }
    };
    if (delay === 0) removeNow();
    else setTimeout(removeNow, delay);
  };

  /* R20-T1: 栈条目保留 backdrop 引用，供 syncBackgroundInert 对非栈顶弹层设 inert */
  const api = { close, el: panel, backdrop };

  /* R20-T1: 箭头函数包裹，防 click 事件对象被当作 immediate 参数传入 */
  backdrop.querySelector('.sheet-close-btn').addEventListener('click', () => close());
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  root.appendChild(backdrop);
  sheetStack.push(api);
  syncEscListener(); // P2-2
  syncBackgroundInert(); // R17-P1-3: 弹层打开时背景设 inert

  /* R16-B P1-3: 焦点移入面板（优先首个可聚焦元素，否则面板自身 tabindex=-1） */
  const focusTarget = panel.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') || panel;
  try { focusTarget.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }

  if (typeof onMount === 'function') {
    try { onMount(bodyEl, close); } catch (err) { console.error('[ui.openSheet] onMount:', err); }
  }
  return api;
}

/** 关闭最近打开的抽屉 */
export function closeSheet() {
  const top = sheetStack[sheetStack.length - 1];
  if (top) top.close();
}

/**
 * R20-T1: 关闭全部弹层（栈顶 → 栈底）。
 * @param {{immediate?: boolean}} [opts] immediate=true 时同步移除 DOM（路由切换用）
 */
export function closeAllSheets({ immediate = false } = {}) {
  for (let i = sheetStack.length - 1; i >= 0; i--) {
    const entry = sheetStack[i];
    if (entry && typeof entry.close === 'function') entry.close(immediate);
  }
}

/* ---------------- 确认弹窗 ---------------- */

/**
 * 居中确认弹窗。
 * @param {{title?: string, message?: string, confirmText?: string, cancelText?: string, danger?: boolean}} opts
 * @returns {Promise<boolean>}
 */
export function confirmSheet({
  title = '确认操作',
  message = '',
  confirmText = '确认执行',
  cancelText = '取消',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    /* R17-P1-3: 记录打开前焦点，关闭时安全恢复 */
    const prevFocus = document.activeElement;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true" tabindex="-1">
        <h3 class="modal-title${danger ? ' danger' : ''}">
          ${danger ? iconMarkup('alert', 18) : iconMarkup('check', 18)}
          <span>${escapeHtml(title)}</span>
        </h3>
        <p class="modal-msg">${escapeHtml(message)}</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-act="cancel">${escapeHtml(cancelText)}</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok">${escapeHtml(confirmText)}</button>
        </div>
      </div>`;

    let settled = false;
    // P2-2: 注册进弹层栈，Esc 可关闭最上层确认框（视为取消）
    /* R20-T1: api.close(immediate)——严格判定 immediate === true，防事件对象误传 */
    const api = { el: null, backdrop, close: (immediate = false) => finish(false, immediate === true) };
    let unbindFocusTrap = () => {}; // R17-P1-3: 面板创建后绑定；finish 可能被 Esc 提前触发，先给空兜底
    const finish = (val, immediate = false) => {
      if (settled) return;
      settled = true;
      const idx = sheetStack.indexOf(api);
      if (idx >= 0) sheetStack.splice(idx, 1);
      syncEscListener();
      unbindFocusTrap(); // R17-P1-3: 解绑焦点陷阱
      syncBackgroundInert(); // R17-P1-3: 栈空时恢复背景
      const delay = immediate ? 0 : getSheetCloseDelay();
      if (!immediate) backdrop.classList.add('closing');
      const removeNow = () => {
        backdrop.remove();
        // R17-P1-3/R20-T1: 仅当弹层栈清空且元素仍在文档中时恢复焦点
        if (sheetStack.length === 0 && prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) {
          try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
        }
      };
      if (delay === 0) removeNow();
      else setTimeout(removeNow, delay);
      resolve(val);
    };

    backdrop.querySelector('[data-act="cancel"]').addEventListener('click', () => finish(false));
    backdrop.querySelector('[data-act="ok"]').addEventListener('click', () => finish(true));
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(false);
    });

    document.body.appendChild(backdrop);
    api.el = backdrop.querySelector('.modal-card');
    /* R17-P1-3: 焦点陷阱 + 背景 inert + 焦点移入对话框（优先取消按钮） */
    unbindFocusTrap = bindFocusTrap(api.el);
    sheetStack.push(api);
    syncEscListener();
    syncBackgroundInert();
    const focusTarget = backdrop.querySelector('[data-act="cancel"]') || queryFocusable(api.el)[0] || api.el;
    try { focusTarget.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
  });
}

/* ---------------- 状态占位 ---------------- */

/** 加载中占位（可配 spinner） */
export function loadingHtml(text = '加载中...') {
  return `<div class="state-box"><div class="spinner" aria-hidden="true"></div><div class="state-desc">${escapeHtml(text)}</div></div>`;
}

/** 空状态占位 */
export function emptyHtml(title, desc = '') {
  return `<div class="state-box">${iconMarkup('files', 40)}<div class="state-title">${escapeHtml(title)}</div>${desc ? `<div class="state-desc">${escapeHtml(desc)}</div>` : ''}</div>`;
}

/**
 * 错误占位。retryId 非空时渲染"重试"按钮（id=retryId），由调用方绑定事件。
 */
export function errorHtml(msg, retryId = '') {
  const btn = retryId
    ? `<button type="button" class="btn btn-sm" id="${escapeHtml(retryId)}">${iconMarkup('refresh', 16)} 重试</button>`
    : '';
  return `<div class="state-box error">${iconMarkup('alert', 40)}<div class="state-title">加载失败</div><div class="state-desc">${escapeHtml(msg)}</div>${btn}</div>`;
}/* ---------------- 格式化 ---------------- */

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * 时间格式化。接受 epoch 秒 / epoch 毫秒 / ISO 字符串 / Date。
 * 7 天内追加相对时间（如 "3小时前"）。
 */
export function fmtTime(v) {
  if (v === null || v === undefined || v === '') return '';
  let d;
  if (v instanceof Date) d = v;
  else if (typeof v === 'number') {
    d = new Date(v > 1e12 ? v : v * 1000);
  } else {
    d = new Date(String(v).endsWith('Z') || String(v).includes('T') ? v : String(v).replace(/-/g, '/'));
  }
  if (isNaN(d.getTime())) return String(v);
  const now = Date.now();
  const diff = now - d.getTime();
  const ts = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (diff >= 0 && diff < 60_000) return '刚刚';
  if (diff >= 0 && diff < 3_600_000) return `${ts}（${Math.floor(diff / 60_000)}分钟前）`;
  if (diff >= 0 && diff < 7 * 86_400_000) return `${ts}（${Math.floor(diff / 3_600_000)}小时前）`;
  return ts;
}

/** 字节数 → 人类可读（1024 进制） */
export function fmtBytes(n) {
  if (n === null || n === undefined || isNaN(n)) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let val = Number(n);
  while (val >= 1024 && i < units.length - 1) { val /= 1024; i++; }
  return `${i === 0 ? val : val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[i]}`;
}

/** 数字千分位（保留原有小数位） */
export function fmtNum(n) {
  if (n === null || n === undefined || n === '' || isNaN(Number(n))) return '-';
  const [int, dec] = String(n).split('.');
  const sign = int.startsWith('-') ? '-' : '';
  const digits = sign ? int.slice(1) : int;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + grouped + (dec !== undefined ? '.' + dec : '');
}

/* ---------------- renderMarkdown ---------------- */

/** 属性转义（单次）：& " < > */
function escAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * URL 安全校验。输入是已转义文本（URL 里的 & 已是 &amp;）：先还原 & 再做协议校验。
 * 仅放行 http/https 与安全相对路径（/...、./...、#...）；严格拒绝 javascript:/data:/vbscript: 等。
 */
function safeUrl(u) {
  const s = String(u || '').replace(/&amp;/g, '&').trim();
  if (/^(https?:\/\/|\/(?!\/)|\.\/|#)/i.test(s)) return s;
  return '#';
}

/**
 * R35: 识别「本地文件路径」链接。输入是已转义文本（& 已是 &amp;）：先还原 & 再判定。
 * 支持：file:///E:/a.md、file://localhost/E:/a.md、E:\a.md、E:/a.md、/E:/a.md。
 * file:// 形态会去协议头、decodeURIComponent、去 #L 行号锚点、去盘符前多余 /、斜杠统一为反斜杠。
 * http(s)://、#anchor、/chat/xxx、./x、javascript:、data: 等一律返回 null（绝不放宽）。
 * @returns {string|null} 规范化后的本地路径（反斜杠形态），非本地路径返回 null
 */
export function parseLocalFileLink(u) {
  let s = String(u || '').replace(/&amp;/g, '&').trim();
  if (!s) return null;
  /* 去 #L 行号锚点（#L10 / #L10-L20 / #L10-L20 变体） */
  s = s.replace(/#L\d+(?:-L?\d+)?$/i, '');
  if (!s) return null;
  /* file:///E:/a.md 与 file://localhost/E:/a.md：去协议头后盘符前可能残留 / */
  const m = /^file:\/\/(?:localhost)?\/?([A-Za-z]:[\\/].*)$/i.exec(s);
  if (m) {
    let p = m[1];
    try { p = decodeURIComponent(p); } catch (e) { /* 畸形转义序列：保留原文 */ }
    p = p.replace(/^\//, '').replace(/\//g, '\\');
    return p || null;
  }
  /* Windows 绝对路径：E:\... 或 E:/... —— 统一输出反斜杠形态 */
  if (/^[A-Za-z]:[\\/].+/.test(s)) return s.replace(/\//g, '\\');
  /* 根相对盘符路径：/E:/... 或 /E:\... */
  const m2 = /^\/([A-Za-z]:[\\/].+)$/.exec(s);
  if (m2) return m2[1].replace(/\//g, '\\');
  return null;
}

/** 行内元素（输入已转义） */
function mdInline(text) {
  // 1) 先占位保护行内代码：确保 `**x**`、`a_b_c` 内部不被粗体/斜体/链接规则误解析
  const codeSpans = [];
  text = text.replace(/`([^`]+)`/g, (_, c) => {
    codeSpans.push(`<code class="md-inline-code">${c}</code>`);
    return `\u0000ICODE${codeSpans.length - 1}\u0000`;
  });
  // 2) 其余行内规则（URL 在 safeUrl 内还原 &amp; 后经 escAttr 单次转义，避免双重转义）
  let out = text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    /* R35: 链接三分支——本地文件路径→应用内预览（禁 target=_blank）；
     * safeUrl 拒绝（javascript:/data:/file:// 等）→纯 href="#" 锚（禁 target）；
     * 合法 http(s)/相对路径→保持原行为 target=_blank + rel */
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => {
      const local = parseLocalFileLink(u);
      if (local) {
        return `<a href="#" class="chat-local-file-link" data-local-path="${escAttr(local)}">${t}</a>`;
      }
      const safe = safeUrl(u);
      if (safe === '#') return `<a href="#">${t}</a>`;
      return `<a href="${escAttr(safe)}" target="_blank" rel="noopener noreferrer">${t}</a>`;
    });
  // 3) 还原行内代码占位符
  out = out.replace(/\u0000ICODE(\d+)\u0000/g, (_, i) => codeSpans[Number(i)]);
  return out;
}

/**
 * 轻量 Markdown 渲染：代码块/行内代码/标题/列表/加粗/斜体/链接/表格/引用/分隔线。
 * 全流程先转义后组装，输出包裹于 .md-body。
 */
export function renderMarkdown(md) {
  const src = escapeHtml(md ?? '');
  const out = [];
  const lines = src.split(/\r?\n/);
  let i = 0;
  let para = [];

  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${para.map(mdInline).join('<br>')}</p>`);
      para = [];
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    // 围栏代码块 ```lang
    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      flushPara();
      const lang = fence[1] || 'text';
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++; // 跳过收尾 ```
      out.push(`<div class="code-block"><div class="code-block-head"><span>${escapeHtml(lang)}</span><button type="button" class="code-copy-btn">复制</button></div><pre><code>${buf.join('\n')}</code></pre></div>`);
      continue;
    }

    // 表格：当前行含 | 且下一行是分隔线
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flushPara();
      const parseRow = (r) => r.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
      const header = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') { rows.push(parseRow(lines[i])); i++; }
      let tbl = '<div class="table-wrap"><table><thead><tr>';
      for (const h of header) tbl += `<th>${mdInline(h)}</th>`;
      tbl += '</tr></thead><tbody>';
      for (const r of rows) {
        tbl += '<tr>';
        for (let c = 0; c < header.length; c++) tbl += `<td>${mdInline(r[c] ?? '')}</td>`;
        tbl += '</tr>';
      }
      tbl += '</tbody></table></div>';
      out.push(tbl);
      continue;
    }

    // 标题
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      flushPara();
      const lv = Math.min(h[1].length + 2, 6); // md h1 → 视觉 h3 起，避免与页面标题冲突
      out.push(`<h${lv}>${mdInline(h[2])}</h${lv}>`);
      i++;
      continue;
    }

    // 分隔线
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      flushPara();
      out.push('<hr>');
      i++;
      continue;
    }

    // 引用
    if (/^\s*&gt;\s?/.test(line)) {
      flushPara();
      const buf = [];
      while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) { buf.push(lines[i].replace(/^\s*&gt;\s?/, '')); i++; }
      out.push(`<blockquote>${buf.map(mdInline).join('<br>')}</blockquote>`);
      continue;
    }

    // 无序列表
    if (/^\s*[-*+]\s+/.test(line)) {
      flushPara();
      const buf = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        let item = lines[i].replace(/^\s*[-*+]\s+/, '');
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*[-*+]\s+/.test(lines[i])) {
          item += ' ' + lines[i].trim(); i++;
        }
        buf.push(`<li>${mdInline(item)}</li>`);
      }
      out.push(`<ul>${buf.join('')}</ul>`);
      continue;
    }

    // 有序列表
    if (/^\s*\d+[.)]\s+/.test(line)) {
      flushPara();
      const buf = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) { buf.push(`<li>${mdInline(lines[i].replace(/^\s*\d+[.)]\s+/, ''))}</li>`); i++; }
      out.push(`<ol>${buf.join('')}</ol>`);
      continue;
    }

    // 空行
    if (line.trim() === '') { flushPara(); i++; continue; }

    para.push(line);
    i++;
  }
  flushPara();

  return `<div class="md-body">${out.join('')}</div>`;
}

/* R14-B T1: 统一剪贴板复制 — 优先 navigator.clipboard；失败（非安全上下文/HTTP/权限拒绝）
   回退隐藏 textarea + execCommand('copy')，保证移动端 HTTP 部署下复制可用 */
export async function copyText(text) {
  const s = String(text ?? '');
  if (!s) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(s);
      return true;
    }
  } catch { /* 落入回退 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, s.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* 代码块复制按钮：事件委托，读取同级 pre 文本 */
document.addEventListener('click', async (e) => {
  const btn = e.target.closest?.('.code-copy-btn');
  if (!btn) return;
  const pre = btn.closest('.code-block')?.querySelector('pre');
  if (!pre) return;
  const ok = await copyText(pre.textContent);
  if (ok) { btn.textContent = '已复制'; setTimeout(() => { btn.textContent = '复制'; }, 1500); }
  else toast('复制失败', 'error');
});

export default {
  escapeHtml, toast, confirmSheet, openSheet, closeSheet, closeAllSheets,
  loadingHtml, emptyHtml, errorHtml, fmtTime, fmtBytes, fmtNum, renderMarkdown, copyText,
};