/* pages/chat.js — 1:1 全功能移动端 Chat 页（Wave 2-A）
 *
 * 功能地图：
 *  - 顶栏：左=会话抽屉按钮，中=当前会话标题+运行态/消息数，右=更多菜单+主题切换（保持 app.js 默认行为）
 *  - 会话抽屉：搜索 / 项目过滤 / 置顶优先 / 新会话 / 重命名 / 置顶 / 删除（dangerous: true 二次确认）
 *  - 消息列表：Markdown 渲染、思考折叠卡（chat-think）、工具折叠卡（chat-tool）、
 *    文件/图片附件卡、空会话欢迎态（示例提示词点击填入输入框）
 *  - 自动滚底 + 上滑暂停 + 回到底部浮钮（chat-bottom-fab）
 *  - 底部输入：多行自适配 textarea、Slash 命令补全条、/btw 旁路 chip、
 *    流式期间发送按钮变红色停止按钮
 *  - SSE 实时流：token/delta/text/chunk→正文；thinking/reasoning→折叠思考；
 *    tool/tool_call/exec/tool_result→工具卡；file/image→附件预览；
 *    roundend/done/complete→回合结束刷新；error→toast。兼容 event: 与 data.type 两种分发
 *  - 更多菜单：模型切换、额外系统提示词预设、Worldline 分支、Loop 启停、
 *    Autorun 开关、Queue 查看/添加/清空、会话设置、导出、刷新
 *  - cleanup()：关 SSE、清定时器与事件监听
 * 契约：export async function render(container, ctx) -> cleanup()
 */
import { apiFetch, openSSE, openMobileStream, consumeResponseStream } from '../core/api.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml,
  toast,
  openSheet,
  closeSheet,
  confirmSheet,
  loadingHtml,
  emptyHtml,
  errorHtml,
  fmtTime,
  renderMarkdown,
} from '../core/ui.js';
import { getTheme, toggleTheme } from '../core/theme.js';
import { navigate } from '../core/router.js';

/* SSE / NDJSON 事件分类（任务书 19-20 行；未知事件优雅忽略） */
const EV_TEXT = new Set(['token', 'delta', 'text', 'chunk', 'content', 'message', 'assistant', 'answer', 'reply']);
const EV_USER = new Set(['user']);
const EV_THINK = new Set(['thinking', 'reasoning']);
const EV_TOOL = new Set(['tool', 'tool_call', 'exec', 'tool_result']);
const EV_FILE = new Set(['file', 'image']);
const EV_ROUNDEND = new Set(['roundend']);
const EV_END = new Set(['done', 'complete', 'end', 'finish']);
const EV_ERR = new Set(['error']);

const SAMPLE_PROMPTS = [
  { ic: 'chat', title: '解释一个概念', text: '用通俗语言解释：LLM 对话中 system prompt 的作用是什么？' },
  { ic: 'ops', title: '检查服务状态', text: '列出当前正在运行的服务及其状态。' },
  { ic: 'files', title: '整理文件', text: '帮我整理当前工作目录下的文件，并总结各自用途。' },
  { ic: 'goals', title: '拆解任务', text: '我想做一个小工具，帮我把需求拆解成可执行的任务步骤。' },
];

/* R2-P1-3: 长对话增量渲染 —— 默认仅渲染最后 INITIAL_VISIBLE_MSGS 条消息，
 * 顶部「加载更早消息」按钮按 LOAD_MORE_STEP 逐步扩量（切换会话时重置为 30） */
const INITIAL_VISIBLE_MSGS = 30;
const LOAD_MORE_STEP = 30;

/* R2-P1-3: 超长代码块/工具输出折叠阈值 —— 文本 >500 字符或 >12 行即默认限高折叠 */
const COLLAPSE_MIN_CHARS = 500;
const COLLAPSE_MIN_LINES = 12;

/* ---------------- 主题：统一经 core/theme.js（R2-P1：移除本地重复实现，
 * toggleTheme 现在会派发 ga-theme-change，顶栏按钮与「更多/设置」页实时同步） ---------------- */

/* ---------------- 请求工具 ---------------- */
function statusOf(e) {
  if (!e) return 0;
  if (typeof e.status === 'number') return e.status;
  if (e.response && typeof e.response.status === 'number') return e.response.status;
  return 0;
}
/* 按顺序尝试一组 (method,path,body)。
 * 仅在路由级失败（404/405）时回退到下一组；其余错误直接抛出，
 * 避免副作用操作（如发送消息）被重复执行。 */
async function apiTry(attempts) {
  let lastErr = null;
  for (const a of attempts) {
    try {
      return await apiFetch(a.path, { method: a.method || 'GET', body: a.body, headers: a.headers });
    } catch (e) {
      if (e && e.cancelled) throw e;
      lastErr = e;
      const st = statusOf(e);
      if (st !== 404 && st !== 405) throw e;
    }
  }
  throw lastErr || new Error('请求失败');
}

/* ---------------- 内容提取（防御性：兼容多种后端字段形状） ---------------- */
function pickText(p) {
  if (p == null) return '';
  if (typeof p === 'string') return p;
  if (typeof p === 'number') return String(p);
  /* R33: 数组内容块（如 content:[{text},...]）递归拼接，避免流式分片丢文本 */
  if (Array.isArray(p)) return p.map(pickText).join('');
  return p.text ?? p.token ?? p.delta ?? p.content ?? p.message ?? p.data ?? '';
}
function pickAnswer(r) {
  if (r == null) return '';
  if (typeof r === 'string') return r;
  const m = r.message || r.assistant || r.result;
  if (m && typeof m === 'object') {
    const t = pickText(m);
    if (t) return t;
  } else if (typeof m === 'string' && m) return m;
  const v = r.answer ?? r.response ?? r.text ?? r.content ?? r.output;
  if (v != null && v !== '') return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
  return JSON.stringify(r, null, 2);
}
function flattenContent(c) {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(flattenContent).filter(Boolean).join('\n');
  if (typeof c === 'object') {
    const t = c.text ?? c.content ?? c.message ?? '';
    if (typeof t === 'string') return t;
    return flattenContent(t);
  }
  return String(c);
}
function asArray(v) {
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object') return Object.values(v).filter(Boolean);
  return [];
}
function tsOf(v) {
  if (v == null) return 0;
  const n = typeof v === 'number' ? v : Date.parse(String(v).replace(/-/g, '/'));
  if (!Number.isFinite(n)) return 0;
  return n < 1e12 ? n * 1000 : n;
}




/* ---------------- 消息渲染 ---------------- */

/* ---------------- R24: 助手 raw 文本 → 可读折叠结构（执行步骤 / 思考 / 工具调用 / 最终回复） ----------------
 * 真实 content 形态（见 51775 /api/chat/session/<id>?view=page）：
 *   **LLM Running (Turn N) ...**
 *   <thinking>...</thinking>
 *   <summary>...</summary>
 *   正文...
 *   🛠️ Tool: `code_run`  📥 args:
 *   ````text
 *   {...args...}
 *   ````
 *   `````
 *   [Action] ... / [Status] ... / [Stdout] ...结果...
 *   `````
 * 解析器纯函数、零依赖；畸形遗留标记（<code_run>… 无 args 围栏）降级为工具块或正文。 */
const RE_TURN_SCAN = /^\*\*LLM Running \(Turn (\d+)\)[^\n]*\*\*[ \t]*$/gm;
const RE_TOOL_HEAD_LINE = /^\s*\u{1F6E0}\uFE0F?\s*Tool:\s*`/u;
const TAG_TOOL_NAMES = 'code_run|file_read|file_write|file_patch|file_edit|file_append|view_image|view_patch|update_working_checkpoint|ask_user';
const RE_TAG_TOOL_LINE = new RegExp('^\\s*<(?:' + TAG_TOOL_NAMES + ')>[ \\t]*$');
const RE_TAG_TOOL_MARK = new RegExp('(?:^|\\n)[ \\t]*<(' + TAG_TOOL_NAMES + ')>[ \\t]*(?:\\n|$)');
const RE_TAG_TOOL_ANY = new RegExp('^\\s*<(?:' + TAG_TOOL_NAMES + ')>[ \\t]*$');

function cleanProse(s) {
  return String(s || '').replace(/\r\n/g, '\n').trim();
}

function findNextMarker(text, from) {
  const s = text.slice(from);
  const out = [];
  let m = /<thinking>/.exec(s);
  if (m) out.push({ type: 'thinking', index: from + m.index, after: from + m.index + m[0].length });
  m = /<summary>/.exec(s);
  if (m) out.push({ type: 'summary', index: from + m.index, after: from + m.index + m[0].length });
  m = /(?:^|\n)[ \t]*\u{1F6E0}\uFE0F?\s*Tool:\s*`([^`\n]+)`[^\n]*(?:\n|$)/u.exec(s);
  if (m) out.push({ type: 'tool', index: from + m.index, after: from + m.index + m[0].length, name: m[1] });
  m = RE_TAG_TOOL_MARK.exec(s);
  if (m) out.push({ type: 'tagtool', index: from + m.index, after: from + m.index + m[0].length, name: m[1] });
  if (!out.length) return null;
  out.sort((a, b) => a.index - b.index);
  return out[0];
}

function parseToolBlock(text, from, name) {
  const lines = text.slice(from).split('\n');
  let k = 0;
  let args = '';
  while (k < lines.length && !/^`{3,}/.test(lines[k])) k++;
  if (k < lines.length) {
    const fenceLen = (lines[k].match(/^`{3,}/) || ['```'])[0].length;
    const closeRe = new RegExp('^`{' + fenceLen + ',}\\s*$');
    k++;
    const argLines = [];
    while (k < lines.length && !closeRe.test(lines[k])) { argLines.push(lines[k]); k++; }
    args = argLines.join('\n');
    if (k < lines.length) k++;
  }
  let result = '';
  if (k < lines.length && /^`{5,}\s*$/.test(lines[k])) {
    k++;
    const resLines = [];
    while (k < lines.length && !/^`{5,}\s*$/.test(lines[k])) { resLines.push(lines[k]); k++; }
    result = resLines.join('\n');
    if (k < lines.length) k++;
  } else {
    const resLines = [];
    while (k < lines.length) {
      const l = lines[k];
      if (/^\*\*LLM Running \(Turn \d+\)/.test(l)) break;
      if (RE_TOOL_HEAD_LINE.test(l)) break;
      if (/^\s*<(thinking|summary)>/.test(l)) break;
      if (RE_TAG_TOOL_LINE.test(l)) break;
      resLines.push(l); k++;
    }
    result = resLines.join('\n');
  }
  let next = from;
  for (let q = 0; q < k && q < lines.length; q++) next += lines[q].length + 1;
  if (next > text.length) next = text.length;
  return { block: { kind: 'tool', name, args: args.trim(), result: result.trim() }, next };
}

function parseBlocks(text) {
  const blocks = [];
  let pos = 0;
  const len = text.length;
  let guard = 0;
  while (pos < len && guard++ < 5000) {
    const mk = findNextMarker(text, pos);
    const end = mk ? mk.index : len;
    const prose = cleanProse(text.slice(pos, end));
    if (prose) blocks.push({ kind: 'prose', text: prose });
    if (!mk) break;
    if (mk.type === 'thinking' || mk.type === 'summary') {
      const close = mk.type === 'thinking' ? '</thinking>' : '</summary>';
      const e = text.indexOf(close, mk.after);
      const t = (e < 0 ? text.slice(mk.after) : text.slice(mk.after, e)).trim();
      if (t) blocks.push({ kind: mk.type, text: t });
      pos = e < 0 ? len : e + close.length;
    } else if (mk.type === 'tool') {
      const r = parseToolBlock(text, mk.after, mk.name);
      blocks.push(r.block);
      pos = r.next;
    } else if (mk.type === 'tagtool') {
      const close = '</' + mk.name + '>';
      const e = text.indexOf(close, mk.after);
      const body = e < 0 ? text.slice(mk.after) : text.slice(mk.after, e);
      blocks.push({ kind: 'tool', name: mk.name, args: body.trim(), result: '' });
      pos = e < 0 ? len : e + close.length;
    }
    if (pos <= mk.index) pos = mk.index + 1;
  }
  return blocks;
}

function titleOf(blocks) {
  let t = '';
  for (const b of blocks) if (b.kind === 'summary' && b.text) t = b.text;
  return t.replace(/\s+/g, ' ').trim().slice(0, 120);
}
function stripSummaries(blocks) {
  return blocks.filter((b) => b.kind !== 'summary');
}

function parseRuns(content, usages) {
  const s = String(content || '').replace(/\r\n/g, '\n');
  const heads = [];
  RE_TURN_SCAN.lastIndex = 0;
  let m;
  while ((m = RE_TURN_SCAN.exec(s))) heads.push({ n: Number(m[1]), index: m.index, after: m.index + m[0].length });
  if (!heads.length) {
    const blocks = parseBlocks(s);
    return { runs: [], lead: [], plain: stripSummaries(blocks), title: titleOf(blocks) };
  }
  const lead = parseBlocks(s.slice(0, heads[0].index));
  const runs = [];
  for (let i = 0; i < heads.length; i++) {
    const seg = s.slice(heads[i].after, i + 1 < heads.length ? heads[i + 1].index : s.length);
    const blocks = parseBlocks(seg);
    runs.push({
      n: heads[i].n, i, title: titleOf(blocks),
      blocks: stripSummaries(blocks),
      usage: usages && usages[i] ? usages[i] : null,
    });
  }
  return { runs, lead: stripSummaries(lead), plain: [], title: '' };
}

/* 最终回复：最后一个 turn 中、最后一个工具块之后的最后一段正文 */
function finalBlocksOf(runs) {
  const last = runs && runs[runs.length - 1];
  if (!last) return [];
  const bs = last.blocks;
  let lastTool = -1;
  for (let i = 0; i < bs.length; i++) if (bs[i].kind === 'tool') lastTool = i;
  const after = bs.slice(lastTool + 1).filter((b) => b.kind === 'prose' && b.text.trim());
  return after.length ? [after[after.length - 1]] : [];
}

/* 修改的文件：从 file_patch/file_write 等工具参数中提取 path */
function touchesOf(runs) {
  const seen = new Set();
  const out = [];
  for (const r of runs || []) for (const b of r.blocks) {
    if (b.kind !== 'tool') continue;
    if (!/^(file_patch|file_write|file_edit|file_append|apply_patch|patch)$/i.test(b.name)) continue;
    let p = '';
    try {
      const a = JSON.parse(b.args);
      p = a.path || a.file || (a.args && (a.args.path || a.args.file)) || '';
    } catch (e) {
      const mm = /"(?:path|file)"\s*:\s*"([^"]+)"/.exec(b.args || '');
      if (mm) p = mm[1];
    }
    if (p && !seen.has(p)) { seen.add(p); out.push(p); }
  }
  return out;
}
function basenameOf(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
}

function fmtTok(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(n);
}
function usageHtml(u) {
  if (!u || typeof u !== 'object') return '';
  const inp = Number(u.input_tokens) || 0;
  const cache = Math.max(Number(u.cache_read_tokens) || 0, Number(u.cached_tokens) || 0);
  const out = Number(u.output_tokens) || 0;
  const parts = [];
  if (inp) parts.push('输入 ' + fmtTok(inp));
  if (cache) parts.push('缓存 ' + fmtTok(cache));
  if (out) parts.push('输出 ' + fmtTok(out));
  return parts.length ? `<div class="chat-step-meta">${escapeHtml(parts.join(' · '))}</div>` : '';
}

function foldChev() {
  return `<span class="chat-fold-chev" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 12 12" focusable="false"><path d="M4 2.2 8 6 4 9.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
}

function thinkHtml(th, key) {
  const text = typeof th === 'string' ? th : flattenContent(th);
  if (!text || !String(text).trim()) return '';
  const hint = String(text).replace(/\s+/g, ' ').trim().slice(0, 60);
  return (
    `<details class="chat-fold chat-think"${key ? ` data-k="${escapeHtml(key)}"` : ''}>` +
    `<summary class="chat-fold-head">${icon('sliders', 14)}<span class="chat-fold-title">思考过程</span>` +
    `<span class="chat-fold-hint">${escapeHtml(hint)}</span>${foldChev()}</summary>` +
    `<div class="chat-fold-body"><pre>${escapeHtml(text)}</pre></div>` +
    '</details>'
  );
}

function toolCardHtml(t, key) {
  if (!t || typeof t !== 'object') return '';
  const name = t.name || (t.function && t.function.name) || t.tool || t.title || '工具调用';
  let args = t.arguments ?? t.input ?? t.params ?? t.args ?? '';
  if (typeof args === 'string') {
    try { args = JSON.stringify(JSON.parse(args), null, 2); } catch (e) { /* 保留原文 */ }
  } else if (args && typeof args === 'object') {
    args = JSON.stringify(args, null, 2);
  }
  const result = t.result ?? t.output ?? t.observation ?? '';
  const resultText = typeof result === 'string' ? result : result ? JSON.stringify(result, null, 2) : '';
  const argsText = String(args || '');
  const hint = argsText.replace(/\s+/g, ' ').trim().slice(0, 70);
  return (
    `<details class="chat-fold chat-tool"${key ? ` data-k="${escapeHtml(key)}"` : ''}>` +
    `<summary class="chat-fold-head">${icon('ops', 14)}<span class="chat-fold-title">${escapeHtml(String(name))}</span>` +
    `<span class="chat-fold-hint">${escapeHtml(hint)}</span>${foldChev()}</summary>` +
    '<div class="chat-fold-body">' +
    (argsText.trim() ? `<div class="chat-fold-sec">参数</div><pre>${escapeHtml(argsText)}</pre>` : '') +
    (resultText.trim() ? `<div class="chat-fold-sec">输出</div><pre>${escapeHtml(resultText)}</pre>` : '') +
    '</div></details>'
  );
}

function blockHtml(b, key) {
  if (!b) return '';
  if (b.kind === 'thinking') return thinkHtml(b.text, key);
  if (b.kind === 'tool') return toolCardHtml({ name: b.name, arguments: b.args, result: b.result }, key);
  if (b.kind === 'prose') return `<div class="chat-md">${renderMarkdown(b.text)}</div>`;
  return '';
}
function blocksHtml(blocks, prefix) {
  let out = '';
  (blocks || []).forEach((b, idx) => { out += blockHtml(b, prefix + '-' + idx); });
  return out;
}

function stepHtml(run, isLast, opts) {
  const live = !!(opts && opts.live);
  const open = isLast && !(opts && opts.openLast === false);
  const key = 's' + run.i;
  const title = run.title || ('第 ' + run.n + ' 轮');
  const idx = live && isLast ? `<i class="chat-run-dot"></i>步骤 ${run.n}` : `步骤 ${run.n}`;
  return (
    `<details class="chat-step" data-k="${key}"${open ? ' open' : ''}>` +
    `<summary class="chat-step-head"><span class="chat-step-idx">${idx}</span>` +
    `<span class="chat-step-title">${escapeHtml(title)}</span>${foldChev()}</summary>` +
    `<div class="chat-step-body">${usageHtml(run.usage)}${blocksHtml(run.blocks, key)}</div>` +
    '</details>'
  );
}

function scopeDetailKeys(root) {
  if (!root) return;
  root.querySelectorAll('.chat-msg').forEach((m, mi) => {
    if (m.dataset.kscoped) return;
    m.dataset.kscoped = '1';
    m.querySelectorAll('details[data-k]').forEach((d, di) => { d.dataset.k = mi + ':' + d.dataset.k + ':' + di; });
  });
}

/* ===== R25: 文件改动 diff 查看 + 在线编辑 =====
 * 数据来源与桌面 ga-admin 同源：直接解析消息里的 tool block 参数（file_patch / file_write 等），
 * 不依赖额外后端接口；打开面板时再经自建 /api/mobile-fs/read|write 读写磁盘上的真实文件。 */
const RE_FILE_TOOL = /^(file_patch|file_write|file_edit|file_append|apply_patch|patch)$/i;
const FILE_STORE = new Map();

function normFsPath(p) {
  let s = String(p == null ? '' : p).trim();
  if (!s) return '';
  const unc = /^\\\\/.test(s);
  let rest = unc ? s.slice(2) : s;
  rest = rest.replace(/\\{2,}/g, '\\').replace(/\/{2,}/g, '/');
  return (unc ? '\\\\' : '') + rest;
}

function parseToolArgs(args) {
  if (!args) return null;
  if (typeof args === 'object') return args;
  const txt = String(args);
  try {
    const o = JSON.parse(txt);
    if (o && typeof o === 'object') return o;
  } catch (e) { /* 宽松兜底：从文本里抓 path / old / new */ }
  const m = /"(?:path|file|file_path|target_file)"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(txt);
  return m ? { path: m[1].replace(/\\\\/g, '\\') } : null;
}

function toolLooksFailed(res) {
  const r = String(res == null ? '' : res);
  if (!r) return false;
  if (/patched successfully|success|written|ok/i.test(r)) return false;
  return /\b(error|failed|exception|traceback|not found)\b|失败|错误/i.test(r);
}

/* 行级 LCS diff：返回 [{t:'ctx'|'add'|'del', a:旧行号, b:新行号, text}] */
function diffRowsOf(oldText, newText) {
  const toLines = (t) => { const x = String(t == null ? '' : t).replace(/\r\n/g, '\n'); return x === '' ? [] : x.split('\n'); };
  const A = toLines(oldText), B = toLines(newText);
  const n = A.length, m = B.length;
  const rows = [];
  if (n * m > 2000000) {
    for (let i = 0; i < n; i++) rows.push({ t: 'del', a: i + 1, b: 0, text: A[i] });
    for (let j = 0; j < m; j++) rows.push({ t: 'add', a: 0, b: j + 1, text: B[j] });
    return rows;
  }
  const W = m + 1;
  const dp = new Uint32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * W + j] = A[i] === B[j]
        ? dp[(i + 1) * W + j + 1] + 1
        : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    }
  }
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { rows.push({ t: 'ctx', a: i + 1, b: j + 1, text: A[i] }); i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) { rows.push({ t: 'del', a: i + 1, b: 0, text: A[i] }); i++; }
    else { rows.push({ t: 'add', a: 0, b: j + 1, text: B[j] }); j++; }
  }
  while (i < n) { rows.push({ t: 'del', a: i + 1, b: 0, text: A[i] }); i++; }
  while (j < m) { rows.push({ t: 'add', a: 0, b: j + 1, text: B[j] }); j++; }
  return rows;
}

function diffStatOf(oldText, newText) {
  let added = 0, removed = 0;
  for (const r of diffRowsOf(oldText, newText)) { if (r.t === 'add') added++; else if (r.t === 'del') removed++; }
  return { added, removed };
}

function diffViewHtml(oldText, newText, ctx) {
  ctx = ctx == null ? 2 : ctx;
  const rows = diffRowsOf(oldText, newText);
  const keep = new Array(rows.length).fill(false);
  rows.forEach((r, i) => {
    if (r.t === 'ctx') return;
    const lo = Math.max(0, i - ctx), hi = Math.min(rows.length - 1, i + ctx);
    for (let k = lo; k <= hi; k++) keep[k] = true;
  });
  let out = '', skipped = 0;
  const pushGap = () => {
    if (skipped > 0) {
      out += `<div class="chat-diff-row chat-diff-gap"><span class="chat-diff-no"></span><span class="chat-diff-sign"></span><span class="chat-diff-text">⋯ ${skipped} 行未改动 ⋯</span></div>`;
      skipped = 0;
    }
  };
  rows.forEach((r, i) => {
    if (!keep[i]) { skipped++; return; }
    pushGap();
    const no = r.t === 'add' ? r.b : r.a;
    const sign = r.t === 'add' ? '+' : (r.t === 'del' ? '−' : ' ');
    out += `<div class="chat-diff-row chat-diff-${r.t}"><span class="chat-diff-no">${no || ''}</span><span class="chat-diff-sign">${sign}</span><span class="chat-diff-text">${escapeHtml(r.text)}</span></div>`;
  });
  pushGap();
  return `<div class="chat-diff">${out}</div>`;
}

/* 按文件聚合本消息内的 file_patch / file_write 操作 */
function fileChangesOf(runs) {
  const map = new Map();
  let seq = 0;
  for (const r of runs || []) {
    for (const b of r.blocks || []) {
      if (!b || b.kind !== 'tool' || !RE_FILE_TOOL.test(b.name || '')) continue;
      const a = parseToolArgs(b.args) || {};
      const path = normFsPath(a.path || a.file || a.file_path || a.target_file || '');
      if (!path) continue;
      seq++;
      let rec = map.get(path);
      if (!rec) { rec = { path, ops: [], added: 0, removed: 0, turn: r.n }; map.set(path, rec); }
      const failed = toolLooksFailed(b.result);
      if (/patch|edit/i.test(b.name)) {
        const oc = String(a.old_content != null ? a.old_content : (a.old_string != null ? a.old_string : (a.oldText != null ? a.oldText : (a.old_str != null ? a.old_str : ''))));
        const nc = String(a.new_content != null ? a.new_content : (a.new_string != null ? a.new_string : (a.newText != null ? a.newText : (a.new_str != null ? a.new_str : ''))));
        const st = diffStatOf(oc, nc);
        rec.ops.push({ idx: seq, kind: 'patch', oldText: oc, newText: nc, added: st.added, removed: st.removed, failed });
        rec.added += st.added; rec.removed += st.removed;
      } else if (/append/i.test(b.name)) {
        const c = String(a.content != null ? a.content : (a.text != null ? a.text : ''));
        const lines = c ? c.split('\n').length : 0;
        rec.ops.push({ idx: seq, kind: 'append', content: c, added: lines, removed: 0, failed });
        rec.added += lines;
      } else if (/write/i.test(b.name)) {
        const c = String(a.content != null ? a.content : (a.text != null ? a.text : ''));
        const lines = c ? c.split('\n').length : 0;
        rec.ops.push({ idx: seq, kind: 'write', content: c, added: lines, removed: 0, failed });
        rec.added += lines;
      } else {
        const txt = String(a.patch || a.content || a.diff || b.args || '');
        const st = diffStatOf('', txt);
        rec.ops.push({ idx: seq, kind: 'raw', text: txt, added: st.added, removed: st.removed, failed });
        rec.added += st.added; rec.removed += st.removed;
      }
    }
  }
  return Array.from(map.values());
}

function fileChangeHtml(files) {
  if (!files || !files.length) return '';
  const totalAdd = files.reduce((s, f) => s + (f.added || 0), 0);
  const totalDel = files.reduce((s, f) => s + (f.removed || 0), 0);
  const rows = files.map((f) => {
    const name = basenameOf(f.path);
    const dir = f.path.slice(0, Math.max(0, f.path.length - name.length)).replace(/[\\/]+$/, '');
    return (
      `<button type="button" class="chat-file-row" data-fkey="${escapeHtml(f.key || '')}">` +
        `<span class="chat-file-icon">${icon('edit', 13)}</span>` +
        `<span class="chat-file-main">` +
          `<span class="chat-file-name">${escapeHtml(name)}</span>` +
          (dir ? `<span class="chat-file-dir">${escapeHtml(dir)}</span>` : '') +
        `</span>` +
        `<span class="chat-file-stats">` +
          `<span class="chat-file-ops">${f.ops.length} 处</span>` +
          (f.added ? `<span class="stat-add">+${f.added}</span>` : '') +
          (f.removed ? `<span class="stat-rem">−${f.removed}</span>` : '') +
        `</span>` +
        `<span class="chat-file-go">${foldChev()}</span>` +
      `</button>`
    );
  }).join('');
  return (
    `<details class="chat-files" data-k="files"${files.length <= 4 ? ' open' : ''}>` +
      `<summary class="chat-files-head">${icon('file', 13)}` +
        `<span class="chat-files-title">文件改动 · ${files.length}</span>` +
        `<span class="chat-files-totals">` +
          (totalAdd ? `<span class="stat-add">+${totalAdd}</span>` : '') +
          (totalDel ? `<span class="stat-rem">−${totalDel}</span>` : '') +
        `</span>${foldChev()}</summary>` +
      `<div class="chat-files-list">${rows}</div>` +
    `</details>`
  );
}

function fileOpHtml(op) {
  const kindLabel = op.kind === 'patch' ? '修改' : (op.kind === 'write' ? '写入' : (op.kind === 'append' ? '追加' : '补丁'));
  let bodyHtml = '';
  if (op.kind === 'patch') {
    bodyHtml = diffViewHtml(op.oldText, op.newText, 2);
  } else {
    const c = String(op.content != null ? op.content : (op.text || ''));
    const lines = c ? c.split('\n').length : 0;
    const pre = `<pre class="chat-file-content">${escapeHtml(c)}</pre>`;
    if (op.kind === 'write' && lines > 24) {
      bodyHtml = `<details class="chat-file-newblk"><summary>完整文件内容 · ${lines} 行</summary>${pre}</details>`;
    } else {
      bodyHtml = pre;
    }
  }
  return (
    `<div class="chat-file-op${op.failed ? ' is-failed' : ''}">` +
      `<div class="chat-file-op-head">` +
        `<span class="chat-file-op-idx">#${op.idx}</span>` +
        `<span class="chat-file-op-kind">${kindLabel}</span>` +
        `<span class="chat-file-op-stats">` +
          (op.added ? `<span class="stat-add">+${op.added}</span>` : '') +
          (op.removed ? `<span class="stat-rem">−${op.removed}</span>` : '') +
        `</span>` +
        (op.failed ? '<span class="chat-file-op-fail">疑似失败</span>' : '') +
      `</div>` +
      bodyHtml +
    `</div>`
  );
}

function openFileSheet(f) {
  const name = basenameOf(f.path);
  const diffHtml = f.ops.map(fileOpHtml).join('') || '<div class="chat-file-empty">没有可显示的差异记录</div>';
  const html =
    `<div class="fsheet">` +
      `<div class="fsheet-path" title="${escapeHtml(f.path)}">${escapeHtml(f.path)}</div>` +
      `<div class="fsheet-tabs" role="tablist">` +
        `<button type="button" class="fsheet-tab is-active" data-ftab="diff" role="tab" aria-selected="true">改动 · ${f.ops.length} 处</button>` +
        `<button type="button" class="fsheet-tab" data-ftab="edit" role="tab" aria-selected="false">编辑文件</button>` +
      `</div>` +
      `<div class="fsheet-pane" data-fpane="diff">` +
        `<div class="fsheet-totals">` +
          (f.added ? `<span class="stat-add">+${f.added}</span>` : '') +
          (f.removed ? `<span class="stat-rem">−${f.removed}</span>` : '') +
          `<span class="fsheet-hint">来自对话记录中的工具调用</span>` +
        `</div>` +
        diffHtml +
      `</div>` +
      `<div class="fsheet-pane" data-fpane="edit" hidden>` +
        `<div class="fsheet-edit-status">切到本页时读取磁盘当前内容…</div>` +
        `<textarea class="fsheet-editor" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="文件内容编辑器" disabled></textarea>` +
        `<div class="fsheet-edit-bar">` +
          `<span class="fsheet-edit-info"></span>` +
          `<button type="button" class="btn btn-ghost fsheet-reload-btn">重新载入</button>` +
          `<button type="button" class="btn btn-primary fsheet-save-btn" disabled>保存</button>` +
        `</div>` +
      `</div>` +
    `</div>`;
  openSheet({
    title: name,
    html,
    onMount: (bodyEl) => {
      let loaded = false, loading = false, saving = false, origText = '', baseMtime = 0, fileEol = '\n';
      const q = (sel) => bodyEl.querySelector(sel);
      const tabs = Array.from(bodyEl.querySelectorAll('.fsheet-tab'));
      const panes = Array.from(bodyEl.querySelectorAll('.fsheet-pane'));
      const editor = q('.fsheet-editor');
      const statusEl = q('.fsheet-edit-status');
      const infoEl = q('.fsheet-edit-info');
      const saveBtn = q('.fsheet-save-btn');
      const reloadBtn = q('.fsheet-reload-btn');

      const updateDirty = () => {
        if (!loaded) return;
        const dirty = editor.value !== origText;
        const lines = editor.value === '' ? 0 : editor.value.split('\n').length;
        saveBtn.disabled = !dirty || saving;
        infoEl.textContent = dirty ? `已修改 · ${lines} 行` : `${lines} 行 · 未修改`;
      };
      const setTab = (nm) => {
        tabs.forEach((t) => {
          const on = t.dataset.ftab === nm;
          t.classList.toggle('is-active', on);
          t.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        panes.forEach((p) => { p.hidden = p.dataset.fpane !== nm; });
        if (nm === 'edit' && !loaded && !loading) loadFile();
      };
      const loadFile = async () => {
        loading = true;
        statusEl.textContent = '正在读取当前文件…';
        statusEl.className = 'fsheet-edit-status';
        editor.disabled = true;
        saveBtn.disabled = true;
        try {
          const data = await apiFetch('/api/mobile-fs/read?path=' + encodeURIComponent(f.path));
          const rawText = String(data && data.content != null ? data.content : '');
          fileEol = rawText.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
          origText = rawText.replace(/\r\n/g, '\n');
          baseMtime = Number(data && data.mtime ? data.mtime : 0);
          editor.value = origText;
          editor.disabled = false;
          loaded = true;
          statusEl.textContent = `已读取磁盘当前内容${data && data.size != null ? ' · ' + data.size + ' 字节' : ''}${data && data.encoding ? ' · ' + data.encoding : ''}`;
          updateDirty();
        } catch (err) {
          origText = '';
          baseMtime = 0;
          editor.value = '';
          editor.disabled = false;
          loaded = true;
          statusEl.className = 'fsheet-edit-status is-err';
          statusEl.textContent = '读取失败：' + (err && err.message ? err.message : String(err)) + '（保存将尝试新建/覆盖该路径）';
          infoEl.textContent = '';
        } finally { loading = false; }
      };
      tabs.forEach((t) => t.addEventListener('click', () => setTab(t.dataset.ftab)));
      editor.addEventListener('input', updateDirty);
      reloadBtn.addEventListener('click', () => {
        if (loaded && editor.value !== origText && !window.confirm('放弃当前未保存修改并重新载入磁盘内容？')) return;
        loaded = false;
        loadFile();
      });
      saveBtn.addEventListener('click', async () => {
        if (saving || !loaded) return;
        saving = true;
        saveBtn.disabled = true;
        statusEl.className = 'fsheet-edit-status';
        statusEl.textContent = '正在保存…';
        try {
          const outText = fileEol === '\r\n' ? editor.value.replace(/\r?\n/g, '\r\n') : editor.value;
          const out = await apiFetch('/api/mobile-fs/write', { method: 'POST', body: { path: f.path, content: outText, base_mtime: baseMtime } });
          origText = editor.value;
          baseMtime = Number(out && out.mtime ? out.mtime : baseMtime);
          statusEl.className = 'fsheet-edit-status is-ok';
          statusEl.textContent = `已保存${out && out.size != null ? ' · ' + out.size + ' 字节' : ''} · ${new Date().toLocaleTimeString()}`;
          saving = false;
          updateDirty();
          toast('已保存', 'success');
        } catch (err) {
          saving = false;
          statusEl.className = 'fsheet-edit-status is-err';
          if (err && err.status === 409) {
            statusEl.textContent = '未保存：文件在你打开之后被其他程序改过，为避免覆盖已拒绝写入。请点「重新载入」查看最新内容后再改。';
            toast('文件已被外部修改，未保存', 'error');
          } else {
            statusEl.textContent = '保存失败：' + (err && err.message ? err.message : String(err));
            toast('保存失败', 'error');
          }
          saveBtn.disabled = false;
        }
      });
      setTab('diff');
    },
  });
}

/* ---------------- R35: 本地文件路径链接 — 应用内预览弹层 ---------------- */

const LP_ERR_HINT = {
  400: '路径不允许或为目录',
  401: '需要登录或登录已过期，请重新登录后重试',
  404: '文件不存在',
  413: '文件过大（>4MiB），无法预览',
  415: '二进制文件或不支持的编码，无法预览',
};

function openLocalPreviewSheet(rawPath) {
  /* 剥 #L 行号锚点，再规范化路径（盘符大小写/斜杠统一由 normFsPath 处理） */
  const stripped = String(rawPath == null ? '' : rawPath).replace(/#L\d+(?:-L?\d+)?$/i, '');
  const path = normFsPath(stripped);
  if (!path) { toast('无效的文件路径', 'error'); return; }
  const name = basenameOf(path);
  const ext = (name.match(/\.[A-Za-z0-9]+$/) || [''])[0].toLowerCase();
  const isMd = ext === '.md' || ext === '.markdown';
  const isHtml = ext === '.html' || ext === '.htm';
  const hasTabs = isMd || isHtml;

  const tabsHtml = hasTabs
    ? `<div class="fsheet-tabs" role="tablist">
        <button type="button" class="fsheet-tab is-active" data-lptab="preview" role="tab" aria-selected="true">预览</button>
        <button type="button" class="fsheet-tab" data-lptab="src" role="tab" aria-selected="false">源码</button>
      </div>`
    : '';
  const previewInit = hasTabs
    ? '<div class="lpreview-state">加载中…</div>'
    : '<pre class="lpreview-src"></pre>';
  const html =
    `<div class="lpreview">` +
      `<div class="lpreview-meta">${escapeHtml(path)}</div>` +
      tabsHtml +
      `<div class="lpreview-pane" data-lppane="preview">${previewInit}</div>` +
      (hasTabs ? '<div class="lpreview-pane" data-lppane="src" hidden><pre class="lpreview-src"></pre></div>' : '') +
      `<div class="lpreview-bar">` +
        `<span class="lpreview-info"></span>` +
        `<button type="button" class="btn btn-ghost lp-copy-path-btn">复制路径</button>` +
        `<button type="button" class="btn btn-ghost lp-copy-src-btn" disabled>复制原文</button>` +
        /* R36: 下载按钮——内容加载成功后启用（load 内切换 disabled） */
        `<button type="button" class="btn btn-ghost lp-download-btn" data-lp-action="download" disabled>下载</button>` +
        `<button type="button" class="btn btn-ghost lp-reload-btn">重新载入</button>` +
      `</div>` +
    `</div>`;

  openSheet({
    title: name,
    html,
    onMount: (bodyEl) => {
      const previewPane = bodyEl.querySelector('[data-lppane="preview"]');
      const srcPane = bodyEl.querySelector('[data-lppane="src"]');
      const infoEl = bodyEl.querySelector('.lpreview-info');
      const copySrcBtn = bodyEl.querySelector('.lp-copy-src-btn');
      const downloadBtn = bodyEl.querySelector('.lp-download-btn');
      let contentText = '';
      let iframeEl = null;

      const setState = (msg, isErr) => {
        previewPane.innerHTML = `<div class="lpreview-state${isErr ? ' is-err' : ''}">${escapeHtml(msg)}</div>`;
        iframeEl = null; /* iframe 随 innerHTML 销毁，引用一并清空 */
      };
      const setTab = (nm) => {
        if (!hasTabs) return;
        bodyEl.querySelectorAll('.fsheet-tab[data-lptab]').forEach((b) => {
          const on = b.dataset.lptab === nm;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        previewPane.hidden = nm !== 'preview';
        if (srcPane) srcPane.hidden = nm !== 'src';
      };
      const renderPreview = () => {
        if (isHtml) {
          /* 沙箱 iframe：仅 allow-scripts，严禁 allow-same-origin（防读取父页/cookie/localStorage）；
           * 内容经 srcdoc 属性注入，不用 document.write / data: URL */
          if (!iframeEl) {
            iframeEl = document.createElement('iframe');
            iframeEl.className = 'lpreview-iframe';
            iframeEl.setAttribute('sandbox', 'allow-scripts');
            iframeEl.setAttribute('referrerpolicy', 'no-referrer');
            previewPane.innerHTML = '';
            previewPane.appendChild(iframeEl);
          }
          iframeEl.srcdoc = contentText;
        } else if (isMd) {
          iframeEl = null;
          previewPane.innerHTML = `<div class="lpreview-md">${renderMarkdown(contentText)}</div>`;
        } else {
          iframeEl = null;
          previewPane.innerHTML = `<pre class="lpreview-src">${escapeHtml(contentText)}</pre>`;
        }
      };
      const load = async () => {
        setState('加载中…', false);
        copySrcBtn.disabled = true;
        downloadBtn.disabled = true;
        infoEl.textContent = '';
        try {
          const data = await apiFetch('/api/mobile-fs/read?path=' + encodeURIComponent(path));
          contentText = String(data && data.content != null ? data.content : '');
          const meta = [];
          if (data && data.size != null) meta.push(data.size + ' bytes');
          if (data && data.encoding) meta.push(data.encoding);
          infoEl.textContent = meta.join(' · ');
          copySrcBtn.disabled = false;
          downloadBtn.disabled = false;
          renderPreview();
          if (srcPane) srcPane.querySelector('pre').textContent = contentText;
          setTab('preview');
        } catch (err) {
          contentText = '';
          copySrcBtn.disabled = true;
          downloadBtn.disabled = true;
          const st = err && err.status;
          const hint = (st && LP_ERR_HINT[st]) || (err && err.message) || String(err || '未知错误');
          setState(`加载失败：${hint}${st ? `（HTTP ${st}）` : ''}`, true);
        }
      };

      /* 弹层内委托：tab 切换 / 复制路径 / 复制原文 / 重新载入 */
      bodyEl.addEventListener('click', (ev) => {
        const tab = ev.target.closest('.fsheet-tab[data-lptab]');
        if (tab) { setTab(tab.dataset.lptab); return; }
        if (ev.target.closest('.lp-copy-path-btn')) {
          copyTextToClipboard(path).then((ok) => {
            if (ok) toast('路径已复制', 'success');
            else toast('复制失败，请手动复制', 'error');
          });
          return;
        }
        if (ev.target.closest('.lp-copy-src-btn')) {
          if (!contentText) return;
          copyTextToClipboard(contentText).then((ok) => {
            if (ok) toast('原文已复制', 'success');
            else toast('复制失败，请手动复制', 'error');
          });
          return;
        }
        /* R36/R37: 下载——APK v9 原生保存桥优先（window.GADownload.saveTextFile），
         * 普通浏览器/旧版 APK 回退 Blob + 临时 <a download>；按扩展名选 MIME；成功/失败均 toast */
        if (ev.target.closest('[data-lp-action="download"]')) {
          if (!contentText) { toast('内容尚未加载，无法下载', 'error'); return; }
          try {
            const mimeMap = {
              '.md': 'text/markdown;charset=utf-8',
              '.markdown': 'text/markdown;charset=utf-8',
              '.html': 'text/html;charset=utf-8',
              '.htm': 'text/html;charset=utf-8',
              '.json': 'application/json;charset=utf-8',
              '.css': 'text/css;charset=utf-8',
              '.js': 'text/javascript;charset=utf-8',
              '.mjs': 'text/javascript;charset=utf-8',
              '.csv': 'text/csv;charset=utf-8',
            };
            const mime = mimeMap[ext] || 'text/plain;charset=utf-8';
            /* R37: APK v9 原生桥——存在则走原生保存，不走 Blob 分支 */
            if (window.GADownload && typeof window.GADownload.saveTextFile === 'function') {
              const raw = window.GADownload.saveTextFile(name, mime, contentText);
              let res = raw;
              if (typeof raw === 'string') {
                try { res = JSON.parse(raw); } catch (e) { res = null; }
              }
              if (res && res.ok) toast('已保存到：' + (res.location || res.name || name), 'success');
              else toast('保存失败：' + ((res && res.error) || '未知错误'), 'error');
              return;
            }
            const blob = new Blob([contentText], { type: mime });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.download = name;
            a.href = url;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            toast('已触发下载：' + name, 'success');
          } catch (e) {
            toast('下载失败：' + ((e && e.message) || e || '当前浏览器不支持'), 'error');
          }
          return;
        }
        if (ev.target.closest('.lp-reload-btn')) load();
      });

      load();
    },
  });
}

function runsHtml(runs, opts) {
  if (!runs || !runs.length) return '';
  const live = !!(opts && opts.live);
  let steps = '';
  runs.forEach((r, i) => { steps += stepHtml(r, i === runs.length - 1, opts); });
  const files = fileChangesOf(runs);
  const fkey = opts && opts.fileKey;
  if (fkey) files.forEach((f) => { f.key = fkey + '|' + f.path; FILE_STORE.set(f.key, f); });
  const fileHtml = fileChangeHtml(files);
  return (
    fileHtml +
    `<details class="chat-runs${live ? ' is-live' : ''}" data-k="runs"${live || (opts && opts.openStack) ? ' open' : ''}>` +
    '<summary class="chat-runs-head"><span class="chat-run-dot"></span>' +
    `<span class="chat-runs-label">${live ? '正在执行' : '执行过程'}</span>` +
    `<span class="chat-runs-count">${runs.length} 步</span>` +
    (live ? '' : '<span class="chat-runs-done">已完成</span>') +
    `${foldChev()}</summary>` +
    `<div class="chat-runs-body">${steps}</div>` +
    '</details>'
  );
}

/* R12-P1-2: 附件 URL 协议白名单（ui.js safeUrl 未导出，本地等效实现）
 * 仅放行同源根相对路径与 http(s) 绝对地址；过滤 javascript:/data:/vbscript: 等不安全协议 */
function safeAttUrl(u) {
  const s = String(u == null ? '' : u).trim();
  if (!s) return '';
  if (s.startsWith('/')) return s;
  if (/^https?:\/\//i.test(s)) return s;
  return '';
}

function fileCardHtml(f) {
  if (!f) return '';
  const obj = typeof f === 'string' ? { path: f } : f;
  const path = obj.path || obj.file || obj.url || obj.name || '';
  const name = obj.name || String(path).split('/').pop() || '附件';
  const isImg =
    obj.type === 'image' || obj.kind === 'image' ||
    /\.(png|jpe?g|gif|webp|svg|bmp)(\?|$)/i.test(String(path)) ||
    (obj.url && /^data:image\//.test(obj.url));
  if (isImg) {
    const src = obj.url && /^(data:|https?:|\/)/.test(obj.url) ? obj.url : `/api/files/image?path=${encodeURIComponent(path)}`;
    const dl = path ? `/api/files/download?path=${encodeURIComponent(path)}` : '';
    return (
      `<a class="card" ${dl ? `href="${escapeHtml(dl)}" target="_blank" rel="noopener"` : ''} style="display:inline-block;max-width:100%;padding:4px">` +
      `<img src="${escapeHtml(src)}" alt="${escapeHtml(String(name))}" loading="lazy" class="chat-att-img" style="max-width:100%;border-radius:8px">` +
      '</a>'
    );
  }
  const dl = path ? `/api/files/download?path=${encodeURIComponent(path)}` : safeAttUrl(obj.url);
  return (
    `<a class="card row gap-8" ${dl ? `href="${escapeHtml(dl)}" target="_blank" rel="noopener"` : ''} style="align-items:center;padding:8px 10px;text-decoration:none;max-width:100%">` +
    `${icon('file', 16)}<span class="list-main" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(String(name))}</span>` +
    `${icon('download', 14)}</a>`
  );
}

function messageHtml(m, fidx) {
  if (!m || typeof m !== 'object') return '';
  const role = String(m.role || m.type || 'assistant').toLowerCase();
  const time = m.created_at || m.timestamp || m.time;
  const metaLine = time ? `<div class="list-meta" style="margin-top:2px">${escapeHtml(fmtTime(time))}</div>` : '';

  if (role === 'user') {
    const atts = asArray(m.attachments || m.files || m.images);
    let attHtml = '';
    for (const a of atts) {
      if (!a) continue;
      const obj = typeof a === 'string'
        ? { url: a, name: a.startsWith('data:image/') ? '图片' : '附件' }
        : Object.assign({}, a, { url: a.dataURL || a.dataUrl || a.url || a.path || '' });
      attHtml += `<div style="margin-top:6px">${fileCardHtml(obj)}</div>`;
    }
    let statusHtml = '';
    if (m._status === 'sending') {
      statusHtml = '<div class="list-meta" style="margin-top:2px;opacity:.75">发送中…</div>';
    } else if (m._status === 'failed') {
      const errTip = escapeHtml(m._error || '发送失败');
      const cid = escapeHtml(m._clientId || '');
      statusHtml =
        `<div class="list-meta row gap-8" style="margin-top:4px;align-items:center;justify-content:flex-end;color:var(--danger,#ef4444)">` +
        `<span>${errTip}</span>` +
        `<button type="button" class="btn btn-ghost chat-retry-msg-btn" data-retry-msg="${cid}" style="min-height:32px;padding:2px 10px;font-size:12px">重试</button>` +
        `</div>`;
    }
    return (
      '<div class="chat-msg user">' +
      `<div class="chat-bubble" style="white-space:pre-wrap">${escapeHtml(flattenContent(m.content ?? m.message ?? m.text))}${attHtml}</div>` +
      (statusHtml || metaLine) + '</div>'
    );
  }
  if (role === 'system' || role === 'error') {
    const txt = flattenContent(m.content ?? m.message ?? m.text);
    if (!txt.trim()) return '';
    return '<div class="chat-msg error">' + `<div class="chat-bubble">${escapeHtml(txt)}</div>` + '</div>';
  }

  /* assistant / tool / 未知 role → 左侧助手卡片 */
  let inner = '';
  if (m.type === 'think') return '<div class="chat-msg assistant">' + thinkHtml(m) + '</div>';
  if (m.type === 'tool') return '<div class="chat-msg assistant">' + toolCardHtml(m) + '</div>';
  inner += thinkHtml(m.thinking ?? m.reasoning ?? m.reasoning_content);
  const content = flattenContent(m.content ?? m.text ?? m.message);
  /* R24: raw 文本 → 执行过程折叠 + 最终回复（无 LLM Running 分段时退化为 blocks 直出） */
  const parsed = content && content.trim() ? parseRuns(content, asArray(m.usages)) : { runs: [], lead: [], plain: [] };
  let answerText = '';
  if (parsed.lead && parsed.lead.length) inner += blocksHtml(parsed.lead, 'lead');
  if (parsed.runs.length) {
    inner += runsHtml(parsed.runs, { live: false, fileKey: 'm' + (fidx || 0) });
    const fin = finalBlocksOf(parsed.runs);
    if (fin.length) {
      inner += '<div class="chat-final"><div class="chat-final-label">回复</div>' + blocksHtml(fin, 'f') + '</div>';
      answerText = fin.map((b) => b.text).join('\n');
    }
  } else if (parsed.plain && parsed.plain.length) {
    inner += blocksHtml(parsed.plain, 'p');
    answerText = parsed.plain.filter((b) => b.kind === 'prose').map((b) => b.text).join('\n');
  }
  for (const t of asArray(m.tool_calls)) inner += toolCardHtml(t);
  for (const e of asArray(m.events)) {
    if (!e || typeof e !== 'object') continue;
    const et = String(e.type || e.event || '').toLowerCase();
    if (EV_THINK.has(et)) inner += thinkHtml(e);
    else if (EV_TOOL.has(et)) inner += toolCardHtml(e);
    else if (EV_FILE.has(et)) inner += fileCardHtml(e);
    else if (e.name) inner += toolCardHtml(e);
  }
  if (!inner.trim()) return '';
  /* R6-A P1-3: 底部操作行——时间戳 + 「复制」按钮（仅在存在实际文本内容时显示）；
   * 点击由 bindMsgDelegates 事件委托统一处理，整表重渲无需额外绑定 */
  const hasText = !!(answerText && answerText.trim());
  const copyBtn = hasText
    ? '<button type="button" class="btn btn-ghost chat-copy-msg-btn" data-copy-msg aria-label="复制整条回复">复制</button>'
    : '';
  const foot = (metaLine || copyBtn) ? `<div class="chat-msg-foot">${metaLine}${copyBtn}</div>` : '';
  return '<div class="chat-msg assistant">' + inner + foot + '</div>';
}

function welcomeHtml() {
  return (
    '<div class="chat-welcome stack gap-12" style="padding:24px 4px">' +
    '<div class="state-title" style="text-align:center">' + icon('chat', 36) + '<div style="margin-top:8px">开始新对话</div></div>' +
    '<div class="state-desc" style="text-align:center">选择下面的示例提示词，或直接在输入框打字</div>' +
    '<div class="stack gap-8" style="margin-top:8px">' +
    SAMPLE_PROMPTS.map((p, i) =>
      `<button type="button" class="card row gap-8 chat-sample" data-sample="${i}" style="align-items:flex-start;text-align:left;padding:12px;min-height:56px;width:100%">` +
      `<span style="flex:none;margin-top:2px">${icon(p.ic, 18)}</span>` +
      '<span class="stack" style="gap:2px;min-width:0">' +
      `<span class="list-title">${escapeHtml(p.title)}</span>` +
      `<span class="list-desc" style="white-space:normal">${escapeHtml(p.text)}</span>` +
      '</span></button>'
    ).join('') +
    '</div></div>'
  );
}

/* ---------------- 消息列表渲染与滚动 ---------------- */

/* R2-P1-3: 超长 <pre>/工具输出限高折叠 —— 文本 >500 字符或 >12 行时加
 * .code-collapsible.is-collapsed（限高 220px + 底部渐变遮罩），并在其下方插入
 * 「展开全部 / 收起」切换按钮（44px），避免超长输出拖垮移动端滚动性能。
 * 仅在整表渲染后应用；流式追加过程不干预，回合结束整表重渲时生效。 */
function applyCodeCollapsing(root) {
  if (!root) return;
  root.querySelectorAll('pre').forEach((pre) => {
    if (pre.classList.contains('code-collapsible')) return;
    const text = pre.textContent || '';
    if (text.length <= COLLAPSE_MIN_CHARS && text.split('\n').length <= COLLAPSE_MIN_LINES) return;
    pre.classList.add('code-collapsible', 'is-collapsed');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-ghost code-expand-btn';
    btn.style.minHeight = '44px';
    btn.textContent = '展开全部';
    btn.addEventListener('click', () => {
      const collapsed = pre.classList.toggle('is-collapsed');
      btn.textContent = collapsed ? '展开全部' : '收起';
    });
    pre.insertAdjacentElement('afterend', btn);
  });
}

function renderMessages(S) {
  if (S.disposed || !S.els.msgs) return;
  S.streamEl = null;
  let conductorHead = '';
  const cur = S.session;
  if (cur && isConductorWorker(cur)) {
    const pid = conductorParentId(cur);
    if (pid) {
      conductorHead += `<button type="button" class="c-conductor-back" data-goto-parent="${escapeHtml(pid)}">← 返回 Conductor</button>`;
    }
    if (cur.conductor && cur.conductor.recovery) {
      conductorHead += `<div class="c-conductor-banner" role="status">恢复待确认：本实例无法确认该任务是否仍在运行，保留原记录且不自动重跑。</div>`;
    }
  }
  if (!S.messages.length) {
    S.els.msgs.innerHTML = conductorHead + welcomeHtml();
  } else {
    /* R2-P1-3: 增量渲染 —— 默认仅渲染最后 visibleCount 条（初始 30，切会话重置），
     * 总数超出时在列表最顶部渲染「加载更早消息（剩余 X 条）」按钮 */
    const total = S.messages.length;
    const vc = Math.min(S.visibleCount || INITIAL_VISIBLE_MSGS, total);
    const visible = total > vc ? S.messages.slice(total - vc) : S.messages;
    FILE_STORE.clear();
    const remaining = total - visible.length;
    let html = conductorHead;
    if (remaining > 0) {
      html += `<button type="button" class="btn btn-ghost load-more-btn" id="cLoadMore" style="min-height:44px">加载更早消息（剩余 ${remaining} 条）</button>`;
    }
    html += visible.map(messageHtml).filter(Boolean).join('');
    /* R24: 折叠展开状态跨重渲染保留 —— 状态记在 S._openKeys（DOM 可能在 selectSession 时已被清空），
     * 且 data-k 经 scopeDetailKeys 加消息作用域前缀，避免多条消息的 "runs"/步骤键互相串 */
    if (S._openSid !== S.sessionId) { S._openSid = S.sessionId; S._openKeys = new Set(); }
    if (!S._openKeys) S._openKeys = new Set();
    S.els.msgs.querySelectorAll('details[data-k][open]').forEach(d => S._openKeys.add(d.dataset.k));
    S.els.msgs.innerHTML = html;
    scopeDetailKeys(S.els.msgs);
    if (S._openKeys.size) S.els.msgs.querySelectorAll('details[data-k]').forEach(d => { if (S._openKeys.has(d.dataset.k)) d.open = true; });
    applyCodeCollapsing(S.els.msgs);
  }
  bindMsgDelegates(S);
  updateFab(S);
  scheduleScroll(S, !S.messages.length);
}

function bindMsgDelegates(S) {
  const box = S.els.msgs;
  if (!box || box.__chatBound) return;
  box.__chatBound = true;
  box.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (d && d.tagName === 'DETAILS' && d.dataset.k) {
      if (!S._openKeys) S._openKeys = new Set();
      if (d.open) S._openKeys.add(d.dataset.k); else S._openKeys.delete(d.dataset.k);
    }
  }, true);
  box.addEventListener('click', (ev) => {
    /* R35: 本地文件路径链接 — 应用内预览拦截（preventDefault 阻止页面导航弹跳） */
    const localLink = ev.target.closest('a.chat-local-file-link[data-local-path]');
    if (localLink) {
      ev.preventDefault();
      ev.stopPropagation();
      openLocalPreviewSheet(localLink.dataset.localPath);
      return;
    }
    const backBtn = ev.target.closest('[data-goto-parent]');
    if (backBtn) {
      const pid = backBtn.dataset.gotoParent;
      if (pid) selectSession(S, pid);
      return;
    }
    const retryBtn = ev.target.closest('.chat-retry-msg-btn');
    if (retryBtn) {
      const cid = retryBtn.dataset.retryMsg;
      if (cid) retryFailedMessage(S, cid);
      return;
    }
    /* R6-A P1-3: 整条复制助手回复（clipboard API + execCommand 兜底） */
    const copyBtn = ev.target.closest('.chat-copy-msg-btn');
    if (copyBtn) {
      const msgEl = copyBtn.closest('.chat-msg');
      const md = msgEl && (msgEl.querySelector('.chat-final .chat-md') || msgEl.querySelector('.chat-md'));
      const txt = md ? (md.innerText || md.textContent || '') : '';
      if (!txt.trim()) { toast('无可复制内容', 'info'); return; }
      copyTextToClipboard(txt).then((ok) => {
        if (ok) toast('已复制回复', 'success');
        else toast('复制失败，请长按手动复制', 'error');
      });
      return;
    }
    /* R2-P1-3: 「加载更早消息」—— visibleCount += LOAD_MORE_STEP 后重渲染，
     * 用 scrollHeight 差值补偿滚动位置，保持当前阅读锚点不跳动 */
    const more = ev.target.closest('#cLoadMore');
    if (more) {
      const sc = S.els.scroll;
      const prevH = sc ? sc.scrollHeight : 0;
      S.autoScroll = false; /* 阅读历史时暂停吸底；滚回底部后 scroll 监听会自动恢复 */
      S.visibleCount = (S.visibleCount || INITIAL_VISIBLE_MSGS) + LOAD_MORE_STEP;
      renderMessages(S);
      if (sc) {
        requestAnimationFrame(() => {
          if (!S.disposed) sc.scrollTop += sc.scrollHeight - prevH;
        });
      }
      return;
    }
    const frow = ev.target.closest('.chat-file-row');
    if (frow) {
      const rec = FILE_STORE.get(frow.dataset.fkey || '');
      if (!rec) { toast('找不到该文件的改动记录，请刷新后重试', 'info'); return; }
      openFileSheet(rec);
      return;
    }
    const sample = ev.target.closest('[data-sample]');
    if (sample && SAMPLE_PROMPTS[Number(sample.dataset.sample)]) {
      const p = SAMPLE_PROMPTS[Number(sample.dataset.sample)];
      S.els.input.value = p.text;
      autoResize(S);
      S.els.input.focus();
      return;
    }
    const img = ev.target.closest('img');
    if (img) {
      /* 点击图片附件：新窗口放大（下载链接优先） */
      const a = img.closest('a');
      if (a && a.href) window.open(a.href, '_blank', 'noopener');
    }
  });
}

/* R6-A P1-3: 剪贴板复制——优先 clipboard API（需安全上下文），失败回退隐藏 textarea + execCommand */
async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* 继续走 execCommand 兜底 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.left = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    if (ta.setSelectionRange) ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return !!ok;
  } catch (e) {
    return false;
  }
}

/* ---------------- R6-A P1-3: 未发送草稿自动保存/恢复（localStorage，防抖 250ms） ---------------- */
function draftKeyOf(S) {
  return 'ga_chat_draft_' + (S.sessionId || 'new');
}

function saveDraftNow(S) {
  try {
    const v = S.els.input ? S.els.input.value : '';
    if (v) localStorage.setItem(draftKeyOf(S), v);
    else localStorage.removeItem(draftKeyOf(S));
  } catch (e) { /* 隐私模式/存储满：忽略 */ }
}

function clearDraft(S, extraKey) {
  if (S.draftTimer) { try { clearTimeout(S.draftTimer); } catch (e) { /* ignore */ } S.draftTimer = null; }
  try {
    localStorage.removeItem(draftKeyOf(S));
    if (extraKey) localStorage.removeItem(extraKey); /* 建会话前 'new' 草稿一并清理 */
  } catch (e) { /* ignore */ }
}

function restoreDraft(S) {
  try {
    if (!S.els.input || S.els.input.value) return; /* 不覆盖已有输入 */
    const v = localStorage.getItem(draftKeyOf(S));
    if (v) { S.els.input.value = v; autoResize(S); }
  } catch (e) { /* ignore */ }
}

function scheduleDraftSave(S) {
  if (S.draftTimer) { try { clearTimeout(S.draftTimer); } catch (e) { /* ignore */ } }
  S.draftTimer = setTimeout(() => { S.draftTimer = null; saveDraftNow(S); }, 250);
}

function updateFab(S) {
  const fab = S.els.fab;
  if (!fab) return;
  const sc = S.els.scroll;
  const hasContent = S.messages.length > 0 || !!S.streamEl;
  const nearBottom = !sc || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80;
  fab.hidden = nearBottom || !hasContent;
}

function scheduleScroll(S, force) {
  if (S.disposed) return;
  if (!force && !S.autoScroll) return;
  requestAnimationFrame(() => {
    if (S.disposed || !S.els.scroll) return;
    S.els.scroll.scrollTop = S.els.scroll.scrollHeight;
  });
}




/* ---------------- 流式状态与 SSE ---------------- */
function setSseBadge(S, mode) {
  const el = S.els && S.els.sse;
  S.sseMode = mode;
  if (!el) return;
  if (mode === 'hide') {
    el.hidden = true;
    el.className = 'sse-badge connecting';
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.className = 'sse-badge ' + (mode === 'ok' ? 'sse-ok' : mode === 'err' ? 'sse-err' : 'connecting');
  el.textContent = mode === 'ok' ? '已连接' : mode === 'err' ? '已断开' : '连接中';
}

function closeStream(S) {
  if (S.sse) { try { S.sse.close(); } catch (e) { /* ignore */ } S.sse = null; }
  /* R33: 直读 POST 流句柄一并拆除（幂等 close，抑制收尾/续传回调） */
  if (S.streamClose) { try { S.streamClose.close(); } catch (e) { /* ignore */ } S.streamClose = null; }
  mstreamTeardown(S); /* P0-B: 持久移动端流一并拆除 */
}

function setStreaming(S, on) {
  S.streaming = on;
  const btn = S.els && S.els.send;
  if (!btn) return;
  btn.innerHTML = icon(on ? 'stop' : 'send', 20);
  btn.setAttribute('aria-label', on ? '停止生成' : '发送');
  btn.style.background = on ? 'var(--danger, #e5484d)' : '';
  if (!on) setSseBadge(S, 'hide');
}

/* ---------------- P0-B: 持久移动端 SSE（mstream） ---------------- */

function mstreamClearTimer(S) {
  if (S.mstreamTimer) { try { clearTimeout(S.mstreamTimer); } catch (e) { /* ignore */ } S.mstreamTimer = null; }
}

function mstreamTeardown(S) {
  mstreamClearTimer(S);
  if (S.mobileStream) { try { S.mobileStream.close(); } catch (e) { /* ignore */ } S.mobileStream = null; }
  S.mstreamActive = false;
}

/* 看门狗：长时间无任何帧（连接静默死/后台冻结）→ 主动带 from 游标重连追帧 */
function mstreamArmWatchdog(S) {
  mstreamClearTimer(S);
  S.mstreamTimer = setTimeout(() => {
    if (S.disposed || !S.mstreamActive || !S.streaming) return;
    mstreamForceReconnect(S);
  }, S.mstreamWatchdogMs || 45000);
}

function mstreamForceReconnect(S) {
  if (S.disposed || !S.streaming) return;
  mstreamTeardown(S);
  S.mstreamFails = 0;
  setSseBadge(S, 'connecting');
  mstreamConnect(S);
}

function mstreamConnect(S) {
  if (S.disposed || !S.sessionId) return;
  mstreamClearTimer(S);
  const from = Number(S.mstreamFrom) || 0;
  const opts = {
    lastEventId: S.mstreamLastEventId || '',
    onReady: (obj) => {
      if (S.disposed) return;
      S.mstreamFails = 0;
      S.mstreamWatchdogMs = Math.max(45000, (Number(obj && obj.heartbeat_ms) || 15000) * 3);
      if (obj && obj.cursor != null) S.mstreamCursor = obj.cursor;
      if (obj && obj.cursor != null) S.mstreamLastEventId = `${S.sessionId}:${obj.cursor}`;
      S.mstreamLastFrameAt = Date.now();
      setSseBadge(S, 'ok');
      mstreamArmWatchdog(S);
    },
    onMessage: (d, id) => {
      if (S.disposed) return;
      S.mstreamLastFrameAt = Date.now();
      S.lastEventAt = Date.now();
      if (id) S.mstreamLastEventId = id;
      handleStreamEvent(S, 'message', d);
      mstreamArmWatchdog(S);
    },
    onHeartbeat: () => {
      if (S.disposed) return;
      /* 心跳即活性证明：防 onRoundEnd 的 15s 停滞看门狗误判 finishStream */
      S.mstreamLastFrameAt = Date.now();
      S.lastEventAt = Date.now();
      mstreamArmWatchdog(S);
    },
    onDone: () => {
      if (S.disposed) return;
      mstreamTeardown(S);
      finishStream(S); /* done=服务端 idle 确认；finishStream 内 refreshSession/refreshState 对账 */
    },
    onError: (err) => {
      if (S.disposed) return;
      const msg = (err && (err.message || err.error)) || '流连接失败';
      mstreamTeardown(S);
      failStream(S, msg);
    },
  };
  openMobileStream(S.sessionId, from, opts).then(
    (handle) => {
      if (S.disposed) { try { handle.close(); } catch (e) { /* ignore */ } return; }
      S.mobileStream = handle;
      S.mstreamActive = true;
      mstreamArmWatchdog(S);
    },
    (err) => {
      if (S.disposed) return;
      if (err && err.status === 404) { openStreamLegacy(S, S.mstreamSendResp); return; } /* 旧后端：降级旧路径 */
      S.mstreamFails = (S.mstreamFails || 0) + 1;
      if (S.mstreamFails <= 3 && S.streaming) {
        /* 瞬时故障：指数退避重连（1s/2s/4s），from 游标保留以追帧 */
        const delay = Math.min(1000 * Math.pow(2, S.mstreamFails - 1), 30000);
        S.mstreamTimer = setTimeout(() => { if (!S.disposed && S.streaming) mstreamConnect(S); }, delay);
        return;
      }
      setSseBadge(S, 'err');
      setStreaming(S, false);
      toast((err && err.message) || '流连接失败', 'error');
      refreshSession(S, { silent: true });
    }
  );
}

function mstreamStart(S, sendResp) {
  S.mstreamFrom = (sendResp && (sendResp.offset != null ? sendResp.offset : sendResp.from)) || 0;
  S.mstreamSendResp = sendResp || null;
  S.mstreamFails = 0;
  S.mstreamLastFrameAt = Date.now();
  S.mstreamLastEventId = '';
  mstreamConnect(S);
}

/* R24: 流式渲染 —— 用同一解析器把累积 raw 文本折成「执行过程」；120ms 节流合并连续 chunk */
function renderStream(S) {
  if (!S.streamEl || S.disposed) return;
  if (S.streamPaint) return;
  const wait = Math.max(0, 120 - (Date.now() - (S.streamPaintAt || 0)));
  const run = () => { S.streamPaint = 0; S.streamPaintAt = Date.now(); paintStream(S); };
  if (wait === 0) S.streamPaint = requestAnimationFrame(run);
  else S.streamPaint = setTimeout(run, wait);
}

function paintStream(S) {
  if (!S.streamEl || S.disposed) return;
  const b = S.streamBuf;
  const text = b.text || '';
  const parsed = text.trim() ? parseRuns(text, null) : { runs: [], lead: [], plain: [] };
  const prevOpen = new Set();
  S.streamEl.querySelectorAll('details[open][data-k]').forEach((d) => prevOpen.add(d.dataset.k));
  let html = '';
  if (parsed.runs.length) {
    html += runsHtml(parsed.runs, { live: true, fileKey: 'live' });
    const fin = finalBlocksOf(parsed.runs);
    if (fin.length) html += '<div class="chat-final">' + blocksHtml(fin, 'f') + '</div>';
  } else if (parsed.plain.length) {
    html += blocksHtml(parsed.plain, 'p');
  }
  const th = b.thinking ? String(b.thinking) : '';
  if (th.trim() && !(text && text.indexOf(th.trim().slice(0, 24)) >= 0)) html += thinkHtml(th, 'sx-think');
  const textHasTools = text.indexOf('Tool:') >= 0 || /<(code_run|file_read|file_write|file_patch|view_image)>/.test(text);
  if (!textHasTools) for (let i = 0; i < b.tools.length; i++) html += toolCardHtml(b.tools[i], 'sx-tool' + i);
  for (let i = 0; i < b.files.length; i++) html += fileCardHtml(b.files[i]);
  html += '<span class="chat-stream-caret" aria-hidden="true">▍</span>';
  S.streamEl.innerHTML = html;
  scopeDetailKeys(S.streamEl);
  if (prevOpen.size) S.streamEl.querySelectorAll('details[data-k]').forEach((d) => { if (prevOpen.has(d.dataset.k)) d.open = true; });
  scheduleScroll(S);
  updateFab(S);
}

function appendText(S, t) {
  if (t == null || t === '') return;
  S.streamBuf.text += String(t);
  renderStream(S);
}
function appendThink(S, t) {
  if (!t) return;
  S.streamBuf.thinking += String(t);
  renderStream(S);
}
function pushTool(S, d) {
  const obj = typeof d === 'string' ? { name: d } : (d && typeof d === 'object' ? d : { raw: d });
  S.streamBuf.tools.push(obj);
  renderStream(S);
}
function pushFile(S, d) {
  S.streamBuf.files.push(typeof d === 'string' ? { path: d } : d);
  renderStream(S);
}

function handleStreamEvent(S, name, d) {
  if (S.disposed || !S.streaming) return;
  S.lastEventAt = Date.now();
  let obj = d;
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj); } catch (e) { obj = { text: obj }; }
  }
  const type = String((obj && typeof obj === 'object' && (obj.type || obj.event)) || name || '').toLowerCase();
  if (!type || type === 'ping' || type === 'heartbeat') return;
  if (type === 'status' || name === 'status') { refreshState(S); return; }
  if (EV_USER.has(type)) return; /* 上游回放 user 帧：前端已乐观渲染用户气泡，不混入助手流 */
  if (EV_TEXT.has(type)) appendText(S, pickText(obj));
  else if (EV_THINK.has(type)) appendThink(S, pickText(obj));
  else if (EV_TOOL.has(type)) pushTool(S, obj);
  else if (EV_FILE.has(type)) pushFile(S, obj);
  else if (EV_ROUNDEND.has(type)) onRoundEnd(S);
  else if (EV_END.has(type)) finishStream(S);
  else if (EV_ERR.has(type)) failStream(S, pickText(obj) || (obj && obj.message) || '生成出错');
  /* 未知事件：优雅忽略 */
}

function onRoundEnd(S) {
  /* 回合结束：刷新会话；若 15s 内再无事件且仍在流式，看门狗收流防界面卡死 */
  refreshSession(S, { silent: true });
  refreshState(S);
  const t = setTimeout(() => {
    if (S.disposed || !S.streaming) return;
    if (Date.now() - S.lastEventAt > 15000) finishStream(S);
  }, 16000);
  S.timers.push(t);
}

function finishStream(S) {
  if (!S.streaming && !S.sse) return;
  closeStream(S);
  setStreaming(S, false);
  refreshSession(S, { silent: true });
  refreshState(S);
}

function failStream(S, msg) {
  closeStream(S);
  setStreaming(S, false);
  toast(msg || '生成出错', 'error');
  refreshSession(S, { silent: true });
}

function openStream(S, sendResp) {
  if (!S.sessionId) return;
  /* P0-B: 优先持久移动端 SSE；每轮重置游标状态（清空 Last-Event-ID 防跨轮跳帧） */
  mstreamTeardown(S);
  S.mstreamFails = 0;
  S.mstreamCursor = 0;
  S.mstreamLastEventId = '';
  S.mstreamSendResp = sendResp || null;
  openStreamCore(S, sendResp);
}

function openStreamCore(S, sendResp) {
  closeStream(S);
  S.streamBuf = { text: '', thinking: '', tools: [], files: [] };
  S.streamPaint = 0; S.streamPaintAt = 0;
  S.lastEventAt = Date.now();
  setStreaming(S, true);
  setSseBadge(S, 'connecting');
  if (S.els.msgs) {
    S.streamEl = document.createElement('div');
    S.streamEl.className = 'chat-msg assistant streaming';
    S.streamEl.innerHTML = '<span class="chat-stream-caret" aria-hidden="true">▍</span>';
    S.els.msgs.appendChild(S.streamEl);
  }
  mstreamStart(S, sendResp);
  scheduleScroll(S, true);
}

/* R33: 直读 POST /api/chat/{sid} 返回的流式响应体（SSE/NDJSON）。
 * 复用 openStreamCore 的容器/流式态初始化，但**跳过 mstreamStart**——流就在当前响应里，
 * 无需再发 /api/mobile/stream GET。onError 时若仍在流式 → 带 from 游标走持久移动端流无缝续传，
 * 绝不 markFailed（POST 已被服务端接受，仅传输中断）。 */
function startPostStream(S, res) {
  closeStream(S);
  S.streamBuf = { text: '', thinking: '', tools: [], files: [] };
  S.streamPaint = 0; S.streamPaintAt = 0;
  S.lastEventAt = Date.now();
  S.mstreamFails = 0;
  S.mstreamCursor = 0;
  S.mstreamLastEventId = '';
  setStreaming(S, true); /* 先置流式态：handleStreamEvent 以 S.streaming 为闸门 */
  setSseBadge(S, 'connecting');
  if (S.els.msgs) {
    S.streamEl = document.createElement('div');
    S.streamEl.className = 'chat-msg assistant streaming';
    S.streamEl.innerHTML = '<span class="chat-stream-caret" aria-hidden="true">▍</span>';
    S.els.msgs.appendChild(S.streamEl);
  }
  let cursor = 0;
  const ct = String((res && res.headers && res.headers.get ? res.headers.get('content-type') : '') || '').toLowerCase();
  const mode = (ct.indexOf('application/x-ndjson') >= 0 || ct.indexOf('application/json-seq') >= 0) ? 'ndjson' : 'sse';
  const handle = consumeResponseStream(res.body, {
    mode,
    onEvent: (name, d, id) => {
      if (S.disposed) return;
      cursor += 1;
      S.mstreamCursor = cursor;
      if (id) S.mstreamLastEventId = id;
      S.lastEventAt = Date.now();
      handleStreamEvent(S, name, d);
    },
    onDone: () => {
      if (S.disposed) return;
      if (S.streaming) finishStream(S); /* 正常收尾：关流 + 对账刷新 */
    },
    onError: () => {
      if (S.disposed) return;
      if (!S.streaming) return;
      /* 传输中断：带 from 游标走持久移动端流续传（绝不 markFailed） */
      mstreamStart(S, { offset: cursor });
    },
  });
  S.streamClose = handle;
  scheduleScroll(S, true);
}

/* 旧后端降级：原 /api/chat/stream 路径（保持 P0-B 前行为 verbatim） */
function openStreamLegacy(S, sendResp) {
  closeStream(S);
  let path = `/api/chat/stream/${encodeURIComponent(S.sessionId)}`;
  const from = sendResp && (sendResp.offset != null ? sendResp.offset : sendResp.from);
  if (from != null) path += `?from=${encodeURIComponent(from)}`;
  S.sse = openSSE(path, {
    onOpen: () => { if (!S.disposed) setSseBadge(S, 'ok'); },
    onEvent: (name, d) => {
      try { S.lastDispatch = JSON.stringify([name, d]); } catch (e) { S.lastDispatch = null; }
      handleStreamEvent(S, name, d);
    },
    onMessage: (d) => {
      /* fetch 流模式下 onEvent('message') 已分发，此处仅兜底 EventSource 回退路径 */
      let key = null;
      try { key = JSON.stringify(['message', d]); } catch (e) { /* ignore */ }
      if (key && key === S.lastDispatch) return;
      handleStreamEvent(S, 'message', d);
    },
    onClose: () => {
      if (S.disposed) return;
      if (S.streaming) finishStream(S);
    },
    onError: (err) => {
      if (S.disposed) return;
      setSseBadge(S, 'err');
      closeStream(S);
      setStreaming(S, false);
      toast((err && err.message) || '流连接失败', 'error');
      refreshSession(S, { silent: true });
    },
  });
  scheduleScroll(S, true);
}

/* ---------------- 输入栏 ---------------- */
function autoResize(S) {
  const ta = S.els && S.els.input;
  if (!ta) return;
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 144) + 'px';
}

function hideSlash(S) {
  if (S.els && S.els.slash) { S.els.slash.hidden = true; S.els.slash.innerHTML = ''; }
  S.slashHits = [];
}

function maybeSlash(S) {
  const v = S.els.input.value;
  const m = /^\/([^\s/]*)$/.exec(v);
  if (!m || !S.slashCommands.length) { hideSlash(S); return; }
  const prefix = m[1].toLowerCase();
  const hits = S.slashCommands
    .filter((c) => String(c.cmd || '').toLowerCase().includes(prefix))
    .slice(0, 8);
  if (!hits.length) { hideSlash(S); return; }
  S.slashHits = hits;
  const el = S.els.slash;
  el.hidden = false;
  el.innerHTML = hits
    .map((c, i) => {
      const cmd = '/' + String(c.cmd || '').replace(/^\//, '');
      return `<button type="button" class="btn btn-ghost" data-si="${i}" style="min-height:44px;padding:4px 10px;font-size:12px">${escapeHtml(cmd)}<span class="list-desc" style="margin-left:6px">${escapeHtml(c.desc || '')}</span></button>`;
    })
    .join('');
}

async function sendBtw(S, q) {
  if (!S.sessionId) { toast('请先选择或新建会话', 'info'); return; }
  const sheet = openSheet({
    title: '/btw 旁路提问',
    html: `<div id="cBtwBody">${loadingHtml('提问中…')}</div>`,
  });
  const setBody = (html) => {
    const b = sheet.el && sheet.el.querySelector('#cBtwBody');
    if (b) b.innerHTML = html;
  };
  try {
    const r = await apiFetch(`/api/chat/btw/${encodeURIComponent(S.sessionId)}`, {
      method: 'POST',
      body: { message: q, prompt: '/btw ' + q },
    });
    if (S.disposed) return;
    setBody(`<div class="chat-md">${renderMarkdown(pickAnswer(r) || '（无内容）')}</div>`);
  } catch (e) {
    if (S.disposed) return;
    setBody(errorHtml(e.message || '提问失败', 'cBtwRetry'));
    const rb = sheet.el && sheet.el.querySelector('#cBtwRetry');
    if (rb) rb.addEventListener('click', () => { setBody(loadingHtml('提问中…')); sendBtw(S, q); });
  }
}

async function dispatchChatMessage(S, text, pendingAtts, opts = {}) {
  const clientId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  /* R30: 发送前基线——当前会话已落库的“真实”用户消息条数（排除本地乐观/失败消息，_clientId='m_*' 标记），
   * 供超时对账做增量比对，避免把更早历史里的相同文本误判为本次已落库 */
  const isLocalMsg = (m) => !!(m && typeof m._clientId === 'string' && m._clientId.indexOf('m_') === 0);
  const baselineUserCount = (S.messages || []).filter((m) => m && m.role === 'user' && !isLocalMsg(m)).length;
  const sidAtSend = S.sessionId; /* R30: 发送时会话锚点——对账期间用户切会话则放弃 UI 更新，防串台 */

  const optMsg = {
    role: 'user', content: text, _status: 'sending', _clientId: clientId,
    ...(pendingAtts.length ? { files: pendingAtts.map((a) => ({ name: a.name, size: a.size, type: a.type, url: a.url })) } : {}),
  };
  S.messages.push(optMsg);
  renderMessages(S);
  scheduleScroll(S, true);

  /* R31: 恢复上游 ga-admin POST /api/chat/{sid} handler 认得的完整字段——
   * handler 解码结构体只有 prompt/files/settings/client_user_id/source_user_message_id（无 text）；
   * r30 曾把内容改走 text → Go json 静默丢弃 → 空消息回归。按旧版 verbatim 恢复：
   * prompt/message 均为用户文本，settings 带当前 llm_no，client_user_id=本次唯一 clientId
   * （R39: 上游把 client_user_id 当作用户消息 id，同 id 再次发送会“原位覆盖”旧 user 消息→旧 prompt 消失；
   * 必须每条消息用唯一 id，绝不能固定 'mobile-pwa'），
   * files 构造与 r30 一致（name/type/url），preset 附加字段照常。R30 直发/18s 超时/对账逻辑不变。 */
  const body = {
    session_id: S.sessionId,
    message: text,
    prompt: text,
    settings: { llm_no: (S.state && S.state.llm_no) || 0 },
    client_user_id: clientId,
    ...(pendingAtts.length ? { files: pendingAtts.map((a) => ({ name: a.name, type: a.type, url: a.url })) } : {}),
  };
  if (S.presetId) body.extra_sys_prompt_preset_id = S.presetId;
  if (S.presetContent) body.extra_system_prompt = S.presetContent;
  /* R30: 统一失败出口——乐观消息标 failed（绝不永久停留“发送中”），保留重试入口（_clientId） */
  const markFailed = (errMsg) => {
    if (S.disposed) return;
    setStreaming(S, false);
    optMsg._status = 'failed';
    optMsg._error = errMsg || '发送失败';
    renderMessages(S);
    scheduleScroll(S, true);
    toast(optMsg._error, 'error');
  };
  /* R30: 超时/网络错误后对账——GET 当前会话（10s 超时），检查基线之后本次消息是否已落库；
   * 已落库→用服务端真实消息刷新会话（清“发送中”占位）+重连流；未落库/对账失败→标 failed */
  const reconcilePersisted = async () => {
    let r;
    try {
      r = await apiFetch(`/api/chat/session/${encodeURIComponent(sidAtSend)}`, { timeoutMs: 10000, cache: 'no-store' });
    } catch (e) {
      if (S.disposed || S.sessionId !== sidAtSend) return; /* 用户已切会话：目标会话自行刷新，不串台 */
      markFailed(`发送未成功，且对账失败（${(e && e.message) || '网络错误'}），请重试`);
      return;
    }
    if (S.disposed || S.sessionId !== sidAtSend) return;
    const norm = (v) => String(v == null ? '' : v).trim();
    const target = norm(text);
    const serverUsers = extractMessages(r).filter((m) => m && m.role === 'user' && !isLocalMsg(m));
    /* 仅比对基线之后新增的用户消息（trim 归一化），更早历史里的相同文本不会误判 */
    const found = serverUsers.slice(baselineUserCount).some((m) => norm(pickText(m.content)) === target);
    if (!found) {
      markFailed('发送未成功（服务端未找到该消息），请重试');
      return;
    }
    /* 已落库：用服务端真实消息刷新会话（乐观占位自然消失），重连流 */
    optMsg._status = 'sent';
    const newSid = r && (r.session_id || r.id);
    if (newSid && newSid !== S.sessionId) { S.sessionId = newSid; loadSessions(S).catch(() => {}); }
    if (!opts.isRetry && pendingAtts.length) { S.pendingAttachments = []; renderAttachPreview(S); }
    S.session = (r && r.session) || r || S.session;
    const failedLocal = (S.messages || []).filter((m) => m && m._status === 'failed');
    S.messages = extractMessages(r).concat(failedLocal);
    renderMessages(S);
    renderHeader(S);
    scheduleScroll(S, true);
    setStreaming(S, true);
    openStream(S, r);
  };

  try {
    /* R15-C3/R30/R31: 有 sessionId 时直达 POST /api/chat/{sid}（实测 200 的终点；R31 已恢复
     * handler 认得的完整请求体 {session_id,message,prompt,settings,client_user_id,files?}——
     * r30 曾误称「格式不变」并把内容改走 text，导致空消息回归）——
     * 旧 apiTry 先 POST /api/chat（后端 307→/api/chat/→404）再 POST /api/chat/{sid}，
     * 在 ZeroNews 限速下白白多烧 2 条隧道连接；现单次发送仅 1 条连接、18s 超时，
     * 超时/网络错误走 reconcilePersisted 对账，绝不永久停留“发送中”。带附件时 body.files 照常 */
    let r;
    if (S.sessionId) {
      /* R33: rawResponse 拿未读 body 的真 Response——按 Content-Type 分流：
       * 流式（SSE/NDJSON）→ startPostStream 直读流；JSON/其他 → 读出后走原 openStream。
       * 防御：mock/纯对象无 headers.get → 按旧 JSON 结果处理，r30 行为不变。 */
      const res = await apiFetch(`/api/chat/${encodeURIComponent(S.sessionId)}`, { method: 'POST', body, timeoutMs: 18000, rawResponse: true });
      const isResponse = res && typeof res === 'object' && res.headers && typeof res.headers.get === 'function';
      if (isResponse) {
        if (!res.ok) {
          /* 非 2xx：rawResponse 下不会自动抛——读出错误体抛出带 status 的错，交回原 catch（reconcile/markFailed） */
          const text = await res.text().catch(() => '');
          let msg = text;
          try { msg = JSON.parse(text).error || text; } catch (e) { /* 保留原文 */ }
          throw Object.assign(new Error(msg || `HTTP ${res.status}`), { status: res.status, body: text });
        }
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (ct.indexOf('text/event-stream') >= 0 || ct.indexOf('application/x-ndjson') >= 0 || ct.indexOf('application/json-seq') >= 0) {
          startPostStream(S, res); /* 直读流，跳过 openStream/GET */
          return;
        }
        r = await res.json();
      } else {
        r = res; /* 防御：非 Response（测试 mock/已解析对象）→ 旧路径 */
      }
    } else {
      /* 防御分支：无 sessionId（正常不会发生，sendMessage/retryFailedMessage 均先建会话），保留旧 fallback 链 */
      r = await apiTry([
        { method: 'POST', path: '/api/chat', body },
        { method: 'POST', path: `/api/chat/${encodeURIComponent(S.sessionId)}`, body },
      ]);
    }
    const newSid = r && (r.session_id || r.id);
    if (newSid && newSid !== S.sessionId) {
      S.sessionId = newSid;
      loadSessions(S).catch(() => {});
    }
    if (!opts.isRetry && pendingAtts.length) { S.pendingAttachments = []; renderAttachPreview(S); }
    setStreaming(S, true);
    openStream(S, r);
  } catch (e) {
    if (S.disposed) return;
    if (e && e.cancelled) return;
    /* R30: 超时/网络层错误（含 5xx 网关错误）→自动对账；4xx 业务拒绝→直接标 failed */
    const st = statusOf(e);
    const needReconcile = Boolean(e && (e.isTimeout || e.networkError || e.offline)) || st >= 500;
    if (needReconcile && sidAtSend) {
      await reconcilePersisted();
      return;
    }
    markFailed((e && e.message) || '发送失败');
  }
}

async function sendMessage(S) {
  const text = S.els.input.value.trim();
  if (!text || S.streaming) return;
  const isBtw = S.btwMode || /^\/btw\s/i.test(text);
  const clean = text.replace(/^\/btw\s*/i, '');
  if (!clean) { toast('请输入内容', 'info'); return; }
  const draftKey = draftKeyOf(S); /* R6-A P1-3: 建会话可能改变 sessionId，先记录当前草稿键 */
  if (!S.sessionId) {
    const ok = await createSession(S);
    if (!ok) return;
  }
  S.els.input.value = '';
  autoResize(S);
  hideSlash(S);
  clearDraft(S, draftKey); /* R6-A P1-3: 发送成功后清除草稿 */
  if (isBtw) { await sendBtw(S, clean); return; }

  const pendingAtts = (S.pendingAttachments || []).slice();
  await dispatchChatMessage(S, text, pendingAtts, { isRetry: false });
}

async function stopStream(S) {
  if (!S.sessionId) return;
  try {
    await apiFetch(`/api/chat/cancel/${encodeURIComponent(S.sessionId)}`, { method: 'POST', body: {} });
    toast('已发送停止信号', 'info');
  } catch (e) {
    if (e && e.cancelled) return;
    toast(e.message || '停止失败', 'error');
  }
  closeStream(S);
  setStreaming(S, false);
  refreshSession(S, { silent: true });
  refreshState(S);
}

function renderChips(S) {
  const el = S.els.chips;
  if (!el) return;
  const btwOn = S.btwMode;
  el.innerHTML =
    `<button type="button" class="badge" id="cModelChip" style="min-height:36px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${icon('models', 13)} ${escapeHtml(S.currentModelLabel || '模型')}</button>` +
    (btwOn ? `<button type="button" class="badge" id="cBtwChip" aria-pressed="true" style="min-height:36px;background:var(--accent,#4f8cff);color:#fff;border-color:transparent">/btw 旁路 ×</button>` : '') +
    '<span class="sse-badge connecting" id="cSse" hidden>连接中</span>';
  S.els.sse = el.querySelector('#cSse');
  const btwChip = el.querySelector('#cBtwChip');
  if (btwChip) {
    btwChip.addEventListener('click', () => {
      S.btwMode = false;
      renderChips(S);
      toast('已关闭 /btw 模式', 'info');
    });
  }
  el.querySelector('#cModelChip').addEventListener('click', () => openModelSheet(S));
  /* 重建后恢复徽标状态（流式中 refreshState 会重渲染 chips） */
  if (S.streaming) setSseBadge(S, S.sseMode && S.sseMode !== 'hide' ? S.sseMode : 'connecting');
  else setSseBadge(S, 'hide');
}




/* ---------------- 数据加载 ---------------- */
function normalizeSession(s) {
  const conductor = s && typeof s.conductor === 'object' ? s.conductor : null;
  return {
    id: s.id || s.session_id,
    title: s.title || s.name || '未命名会话',
    pinned: !!s.pinned,
    project_id: s.project_id != null ? s.project_id : (s.project != null ? s.project : null),
    project_mode: s.project_mode,
    count: s.count != null ? s.count : (s.message_count != null ? s.message_count : 0),
    updated_at: s.updated_at != null ? s.updated_at : (s.created_at || 0),
    running: !!s.running,
    autorun: s.autorun || null,
    loop: s.loop || null,
    conductor,
    parent_session_id: String(s.parent_session_id || (conductor && conductor.parent_session_id) || ''),
    conductor_children: Array.isArray(s.conductor_children) ? s.conductor_children : [],
    raw: s,
  };
}

async function loadSessions(S) {
  const r = await apiFetch('/api/chat/sessions', { signal: S.ac.signal });
  const arr = Array.isArray(r) ? r : (r && (r.sessions || r.items)) || [];
  S.sessions = arr.map(normalizeSession).filter((s) => s.id);
  const items = (r && (r.project_items || r.projects)) || [];
  S.projectItems = items
    .map((p) => (typeof p === 'string' ? { id: p, name: p } : p))
    .filter((p) => p && (p.id != null || p.name));
}

function chatStatePath(S) {
  return S && S.sessionId ? `/api/chat/state/${encodeURIComponent(S.sessionId)}` : '/api/chat/state';
}

async function loadState(S) {
  const sidAtReq = S.sessionId;
  const r = await apiFetch(chatStatePath(S), { signal: S.ac.signal });
  if (S.disposed || S.sessionId !== sidAtReq) return;
  S.state = r || null;
  updateModelLabel(S);
  renderHeader(S);
  renderChips(S);
}

function updateModelLabel(S) {
  const st = S.state;
  const llms = (st && Array.isArray(st.llms) && st.llms) || [];
  const llmNo = Number((st && st.llm_no) || 0);
  const active =
    llms.find((l) => l && l.active) ||
    llms.find((l, i) => l && Number(l.index != null ? l.index : i) === llmNo) ||
    llms[llmNo];
  S.currentModelLabel = (active && (active.label || active.name || active.model)) || (S.state ? `LLM #${llmNo}` : '模型');
}

async function loadSlash(S) {
  const r = await apiFetch('/api/slash-commands', { signal: S.ac.signal });
  S.slashCommands = (r && (r.commands || r.items)) || (Array.isArray(r) ? r : []);
}

async function loadPresets(S) {
  const r = await apiFetch('/api/extra-system-prompt-presets', { signal: S.ac.signal });
  S.presets = (r && (r.presets || r.items)) || (Array.isArray(r) ? r : []);
  const pid = S.state && S.state.extra_sys_prompt_preset_id;
  if (pid != null && !S.presetId) {
    const p = S.presets.find((x) => String(x.id) === String(pid));
    if (p) { S.presetId = p.id; S.presetContent = p.content || ''; }
  }
}

async function loadModels(S) {
  const r = await apiFetch('/api/models', { signal: S.ac.signal });
  S.modelProfiles = (r && (r.profiles || r.items)) || (Array.isArray(r) ? r : []);
}

/* ---------------- 顶栏 ---------------- */
function renderHeader(S) {
  if (S.disposed) return;
  const s = S.session;
  const title = (s && (s.title || s.name)) || 'Chat';
  const count = (s && s.count != null ? s.count : S.messages.length) || 0;
  const running = S.streaming || (S.state && S.state.running) || (s && s.running);
  const sub = `${running ? '运行中 · ' : ''}${count} 条消息`;
  S.ctx.setHeader({
    title,
    subtitle: sub,
    leftHtml: `<button type="button" class="icon-btn" id="cDrawerBtn" aria-label="会话列表">${icon('menu', 20)}</button>`,
    rightHtml:
      `<button type="button" class="icon-btn" id="cMoreBtn" aria-label="更多">${icon('more', 20)}</button>` +
      `<button type="button" class="icon-btn" id="cThemeBtn" aria-label="切换主题">${icon(getTheme() === 'dark' ? 'sun' : 'moon', 20)}</button>`,
  });
}

/* ---------------- 会话选择 / 创建 ---------------- */
function extractMessages(r) {
  if (Array.isArray(r)) return r;
  if (!r || typeof r !== 'object') return [];
  if (Array.isArray(r.messages)) return r.messages;
  if (r.session && Array.isArray(r.session.messages)) return r.session.messages;
  return [];
}

function isSessionRunning(r) {
  if (!r || typeof r !== 'object') return false;
  if (r.running || r.streaming || r.in_progress) return true;
  const sess = r.session;
  return Boolean(sess && typeof sess === 'object' && (sess.running || sess.streaming || sess.in_progress));
}

/* R41: running 真相源 —— GET /api/chat/session/{id} 的载荷不含 running 字段，
 * 运行态只在 GET /api/chat/state/{id}（state.running）与会话列表项（s.running）。
 * 切换/恢复会话时先看 session 载荷，再 await 拉一次 state；state 请求失败才退回本地列表线索。 */
function sessionListRunning(S, id) {
  const list = (S && Array.isArray(S.sessions)) ? S.sessions : [];
  const e = list.find((x) => x && x.id === id);
  return Boolean(e && (e.running || e.streaming || e.in_progress));
}
async function detectSessionRunning(S, r, id) {
  const sid = id || S.sessionId;
  if (!sid) return false;
  if (isSessionRunning(r)) return true;
  const st = await refreshState(S);
  if (S.disposed || S.sessionId !== sid) return false;
  if (st) return Boolean(st.running || st.streaming || st.in_progress);
  return sessionListRunning(S, sid);
}

async function selectSession(S, id) {
  if (!id) return;
  closeStream(S);
  setStreaming(S, false);
  S.sessionId = id;
  S.state = null; /* R41: 清掉上一会话的 state，避免顶栏短暂显示旧“运行中” */
  S.messages = [];
  S.visibleCount = INITIAL_VISIBLE_MSGS; /* R2-P1-3: 切换会话时重置增量渲染窗口 */
  if (S.els.msgs) S.els.msgs.innerHTML = loadingHtml('加载会话…');
  renderHeader(S);
  try {
    const r = await apiFetch(`/api/chat/session/${encodeURIComponent(id)}`, { signal: S.ac.signal });
    if (S.disposed || S.sessionId !== id) return;
    S.session = (r && r.session) || r || null;
    S.messages = extractMessages(r);
    renderMessages(S);
    renderHeader(S);
    restoreDraft(S); /* R6-A P1-3: 回填本会话草稿（输入框为空才填） */
    scheduleScroll(S, true);
    /* R41: 运行中会话切换进来也要挂上流（mstream from=0 会先重放本轮已产出再续播）；
     * 原先只查 session 载荷的 running 字段，上游不返回该字段导致永不 openStream。 */
    const live = await detectSessionRunning(S, r, id);
    if (!S.disposed && S.sessionId === id && live && !S.streaming) openStream(S);
  } catch (e) {
    /* R21-P1-5: 切页取消（AbortError）静默返回 */
    if (S.disposed || S.ac.signal.aborted || e?.name === 'AbortError') return;
    if (S.els.msgs) {
      S.els.msgs.innerHTML = errorHtml(e.message || '会话加载失败', 'cRetryLoad');
      const rb = S.els.msgs.querySelector('#cRetryLoad');
      if (rb) rb.addEventListener('click', () => selectSession(S, id));
    }
  }
}

async function createSession(S) {
  if (S.creatingSession) return false; /* R14-B T3: 防双击重复建会话 */
  S.creatingSession = true;
  try {
    const r = await apiFetch('/api/chat/session/new', { method: 'POST', body: {} });
    const id = r && (r.id || r.session_id);
    if (!id) { toast('新建会话失败：未返回 id', 'error'); return false; }
    await loadSessions(S).catch(() => {});
    await selectSession(S, id);
    return true;
  } catch (e) {
    if (e && e.cancelled) return false;
    toast(e.message || '新建会话失败', 'error');
    return false;
  } finally {
    S.creatingSession = false;
  }
}

/* ---------------- 会话抽屉 ---------------- */
function sessionBadges(S, s) {
  const out = [];
  if (s.running) out.push('<span class="badge" style="min-height:0">运行中</span>');
  if (s.loop && s.loop.enabled) out.push(`<span class="badge" style="min-height:0">Loop ${s.loop.round || 0}/${s.loop.max_rounds || '?'}</span>`);
  if (s.autorun && s.autorun.enabled) out.push('<span class="badge" style="min-height:0">自动</span>');
  return out.join(' ');
}

/* ---------------- Conductor 父子层级辅助（对齐桌面端 ChatApp Et/Ec/Dc） ---------------- */
const CONDUCTOR_ACTIVE_STATUSES = new Set(['queued', 'running']);

function conductorRoleOf(s) {
  return String((s && s.conductor && s.conductor.role) || '');
}
function isConductorParent(s) {
  return conductorRoleOf(s) === 'parent';
}
function isConductorWorker(s) {
  return conductorRoleOf(s) === 'worker';
}
function conductorParentId(s) {
  return String((s && (s.parent_session_id || (s.conductor && s.conductor.parent_session_id))) || '');
}
function conductorStatusOf(s) {
  if (!s) return '';
  if ((s.conductor && s.conductor.recovery) || s.recovery) return 'recovery_pending';
  return String((s.conductor && s.conductor.status) || s.status || '').toLowerCase();
}
function conductorStatusLabel(st) {
  switch (st) {
    case 'running': return '运行中';
    case 'queued': return '排队中';
    case 'succeeded': return '已完成';
    case 'failed': return '失败';
    case 'cancelled': return '已取消';
    case 'recovery_pending': return '待确认';
    default: return st ? st : '';
  }
}
function groupConductorSessions(sessions, query) {
  const arr = Array.isArray(sessions) ? sessions : [];
  const workersByParent = new Map();
  for (const s of arr) {
    if (!isConductorWorker(s)) continue;
    const pid = conductorParentId(s);
    if (!pid) continue;
    if (!workersByParent.has(pid)) workersByParent.set(pid, []);
    workersByParent.get(pid).push(s);
  }
  const idSet = new Set(arr.map((s) => String((s && s.id) || '')));
  const nodes = arr
    .filter((s) => {
      if (!isConductorWorker(s)) return true;
      const pid = conductorParentId(s);
      return !pid || !idSet.has(pid);
    })
    .map((s) => {
      const workers = (workersByParent.get(String((s && s.id) || '')) || []).slice();
      workers.sort((a, b) => tsOf(b.updated_at) - tsOf(a.updated_at));
      return { session: s, workers };
    });
  const q = String(query || '').trim().toLowerCase();
  const matchTitle = (s) => !q || String((s && s.title) || '').toLowerCase().includes(q);
  const filtered = q
    ? nodes.filter((n) => matchTitle(n.session) || n.workers.some(matchTitle))
    : nodes;
  const sortNodes = (list) =>
    list.sort((a, b) => (b.session.pinned ? 1 : 0) - (a.session.pinned ? 1 : 0) || tsOf(b.session.updated_at) - tsOf(a.session.updated_at));
  return {
    pinned: sortNodes(filtered.filter((n) => n.session.pinned)),
    conductors: sortNodes(filtered.filter((n) => !n.session.pinned && (isConductorParent(n.session) || isConductorWorker(n.session) || n.workers.length > 0))),
    recent: sortNodes(filtered.filter((n) => !n.session.pinned && !isConductorParent(n.session) && !isConductorWorker(n.session) && n.workers.length === 0)),
    matchTitle,
  };
}

function drawerSessionRowHtml(S, s, opts) {
  const o = opts || {};
  const sid = escapeHtml(String(s.id));
  const isActive = S.sessionId != null && String(S.sessionId) === String(s.id);
  const role = isConductorParent(s) ? 'parent' : (isConductorWorker(s) ? 'worker' : '');
  const st = role === 'worker' ? conductorStatusOf(s) : '';
  const stLabel = conductorStatusLabel(st);
  const workers = Array.isArray(o.workers) ? o.workers : [];
  const hasWorkers = workers.length > 0;
  const childRunningCount = hasWorkers
    ? workers.filter((w) => w.running || CONDUCTOR_ACTIVE_STATUSES.has(conductorStatusOf(w))).length
    : 0;
  const expanded = !!o.expanded;
  let roleBadge = '';
  if (role === 'parent') {
    if (hasWorkers) {
      roleBadge =
        `<button type="button" class="c-conductor-badge c-conductor-badge-toggle" data-act="toggle-tree" data-sid="${sid}" ` +
        `aria-expanded="${expanded ? 'true' : 'false'}" aria-label="${expanded ? '收起子任务' : '展开子任务'}">` +
        `指挥家 ${workers.length} <span class="c-chevron" aria-hidden="true">${expanded ? '⌄' : '›'}</span>` +
        `</button>`;
    } else {
      roleBadge = `<span class="c-conductor-badge">指挥家</span>`;
    }
  } else if (role === 'worker' && !o.nested) {
    roleBadge = `<span class="c-conductor-worker-badge">子任务</span>`;
  }
  const childRunBadge = childRunningCount > 0
    ? `<span class="badge c-worker-status is-running" style="min-height:0">${childRunningCount} 运行中</span>`
    : '';
  const workerStBadge = role === 'worker' && stLabel
    ? `<span class="badge c-worker-status is-${escapeHtml(st)}" style="min-height:0">${escapeHtml(stLabel)}</span>`
    : '';
  const meta =
    `${escapeHtml(fmtTime(s.updated_at) || '—')} · ${s.count} 条` +
    (s.project_id != null && s.project_id !== '' ? ' · 项目 ' + escapeHtml(String(s.project_id)) : '');
  return (
    `<div class="list-item card${isActive ? ' is-active' : ''}${o.nested ? ' c-session-worker' : ''}${s.running || childRunningCount > 0 ? ' is-running' : ''}" data-sid="${sid}" style="align-items:center;gap:8px;padding:${o.nested ? '8px 10px' : '10px 12px'};min-height:${o.nested ? '48px' : '56px'}">` +
    '<div class="list-main" style="min-width:0">' +
    `<div class="list-title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${s.pinned ? icon('pin', 12) + ' ' : ''}${escapeHtml(s.title)}</div>` +
    `<div class="list-meta" style="display:flex;flex-wrap:wrap;align-items:center;gap:4px">${roleBadge}${childRunBadge}${workerStBadge}<span>${meta}</span></div>` +
    '</div>' +
    `<div class="row gap-8" style="flex:none;align-items:center">${sessionBadges(S, s)}` +
    `<button type="button" class="icon-btn" data-act="pin" data-sid="${sid}" aria-label="置顶">${icon('pin', 16)}</button>` +
    `<button type="button" class="icon-btn" data-act="menu" data-sid="${sid}" aria-label="会话操作">${icon('menu', 16)}</button>` +
    '</div></div>'
  );
}

function drawerNodeHtml(S, node, q, matchTitle) {
  const s = node.session;
  const workers = node.workers || [];
  if (!workers.length) return drawerSessionRowHtml(S, s, {});
  const sid = String(s.id);
  const hasActiveChild = S.sessionId != null && workers.some((w) => String(w.id) === String(S.sessionId));
  const childMatched = !!(q && workers.some(matchTitle));
  const expanded = (S.expandedConductors && S.expandedConductors.has(sid)) || hasActiveChild || childMatched;
  const visibleWorkers = q && !matchTitle(s) ? workers.filter(matchTitle) : workers;
  return (
    `<div class="c-conductor-tree">` +
    drawerSessionRowHtml(S, s, { workers, expanded }) +
    (expanded
      ? `<div class="c-conductor-tree-children">${visibleWorkers.map((w) => drawerSessionRowHtml(S, w, { nested: true })).join('')}</div>`
      : '') +
    `</div>`
  );
}

function drawerSectionHtml(S, key, label, nodes, q, matchTitle) {
  if (!nodes.length) return '';
  const collapsed = S.drawerCollapsedSections && S.drawerCollapsedSections.has(key);
  return (
    `<section class="c-drawer-section" data-section="${escapeHtml(key)}">` +
    `<button type="button" class="c-drawer-section-toggle" data-act="toggle-section" data-section="${escapeHtml(key)}" aria-expanded="${collapsed ? 'false' : 'true'}">` +
    `<span class="c-chevron" aria-hidden="true">${collapsed ? '›' : '⌄'}</span>` +
    `<span>${escapeHtml(label)}</span>` +
    `<span class="c-drawer-section-count">${nodes.length}</span>` +
    `</button>` +
    (collapsed
      ? ''
      : `<div class="c-drawer-section-body stack gap-8">${nodes.map((n) => drawerNodeHtml(S, n, q, matchTitle)).join('')}</div>`) +
    `</section>`
  );
}

function drawerListHtml(S) {
  const q = String(S.drawerQuery || '').trim().toLowerCase();
  let list = S.sessions.slice();
  if (S.drawerProject != null && S.drawerProject !== '') {
    list = list.filter((s) => String(s.project_id) === String(S.drawerProject));
  }
  const { pinned, conductors, recent, matchTitle } = groupConductorSessions(list, q);
  if (!pinned.length && !conductors.length && !recent.length) {
    return emptyHtml('没有匹配的会话', '换个关键词，或点击右上角新建');
  }
  return (
    '<div class="list stack gap-8" id="cSessList">' +
    drawerSectionHtml(S, 'pinned', '置顶', pinned, q, matchTitle) +
    drawerSectionHtml(S, 'conductors', '指挥家', conductors, q, matchTitle) +
    drawerSectionHtml(S, 'recent', '最近会话', recent, q, matchTitle) +
    '</div>'
  );
}

function refreshDrawerList(S) {
  const box = S.els.drawerBody && S.els.drawerBody.querySelector('#cSessListWrap');
  if (box) box.innerHTML = drawerListHtml(S);
}

async function togglePin(S, id) {
  const s = S.sessions.find((x) => String(x.id) === String(id));
  const pinned = !(s && s.pinned);
  try {
    await apiTry([
      { method: 'POST', path: `/api/chat/pin/${encodeURIComponent(id)}`, body: { pinned } },
      { method: 'PATCH', path: `/api/chat/pin/${encodeURIComponent(id)}`, body: { pinned } },
    ]);
    toast(pinned ? '已置顶' : '已取消置顶', 'info');
  } catch (e) {
    if (e && e.cancelled) return;
    toast(e.message || '置顶失败', 'error');
  }
  await loadSessions(S).catch(() => {});
  refreshDrawerList(S);
}

async function renameSession(S, id) {
  const s = S.sessions.find((x) => String(x.id) === String(id));
  const sheet = openSheet({
    title: '重命名会话',
    html:
      '<div class="field"><label class="field-label" for="cRenameInput">标题</label>' +
      `<input class="input" id="cRenameInput" type="text" value="${escapeHtml((s && s.title) || '')}" style="width:100%">` +
      '</div><div class="row gap-8" style="margin-top:12px"><button type="button" class="btn" id="cRenameOk" style="min-height:44px;flex:1">保存</button></div>',
  });
  const input = sheet.el && sheet.el.querySelector('#cRenameInput');
  const ok = sheet.el && sheet.el.querySelector('#cRenameOk');
  if (ok) ok.addEventListener('click', async () => {
    const title = (input && input.value.trim()) || '';
    if (!title) { toast('标题不能为空', 'info'); return; }
    try {
      await apiFetch(`/api/chat/session/${encodeURIComponent(id)}`, { method: 'PATCH', body: { title } });
      toast('已重命名', 'info');
      closeSheet();
      await loadSessions(S).catch(() => {});
      refreshDrawerList(S);
      if (String(S.sessionId) === String(id)) { S.session = { ...(S.session || {}), title }; renderHeader(S); }
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || '重命名失败', 'error');
    }
  });
  if (input) { input.focus(); }
}

async function deleteSession(S, id) {
  const s = S.sessions.find((x) => String(x.id) === String(id));
  try {
    /* apiFetch dangerous:true 内置 confirmSheet 二次确认 + X-GA-Confirm 头 */
    await apiFetch(`/api/chat/session/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      dangerous: true,
      dangerousTitle: '删除会话',
      dangerousDesc: `「${(s && s.title) || id}」及其全部消息将被永久删除，无法恢复。`,
    });
    toast('会话已删除', 'info');
  } catch (e) {
    if (e && e.cancelled) return;
    toast(e.message || '删除失败', 'error');
    return;
  }
  if (String(S.sessionId) === String(id)) {
    S.sessionId = null;
    S.session = null;
    S.messages = [];
  }
  await loadSessions(S).catch(() => {});
  refreshDrawerList(S);
  if (!S.sessionId && S.sessions.length) await selectSession(S, S.sessions[0].id);
  else { renderMessages(S); renderHeader(S); }
}

function openSessionMenu(S, id) {
  const s = S.sessions.find((x) => String(x.id) === String(id));
  const sheet = openSheet({
    title: (s && s.title) || '会话操作',
    html:
      '<div class="stack gap-8">' +
      `<button type="button" class="btn" data-m="rename" style="min-height:48px;justify-content:flex-start">${icon('edit', 16)} 重命名</button>` +
      `<button type="button" class="btn" data-m="pin" style="min-height:48px;justify-content:flex-start">${icon('pin', 16)} ${s && s.pinned ? '取消置顶' : '置顶'}</button>` +
      `<button type="button" class="btn btn-danger" data-m="del" style="min-height:48px;justify-content:flex-start">${icon('trash', 16)} 删除会话</button>` +
      '</div>',
  });
  sheet.el.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-m]');
    if (!b) return;
    closeSheet();
    const m = b.dataset.m;
    if (m === 'rename') renameSession(S, id);
    else if (m === 'pin') togglePin(S, id);
    else if (m === 'del') deleteSession(S, id);
  });
}

function triggerSwitchHost() {
  try {
    if (window.GAHub && typeof window.GAHub.openHub === 'function') {
      window.GAHub.openHub();
      return;
    }
    if (window.GAHub && typeof window.GAHub.switchHost === 'function') {
      window.GAHub.switchHost();
      return;
    }
    if (window.GAHub && typeof window.GAHub.open === 'function') {
      window.GAHub.open('https://localhost', '');
      return;
    }
    if (window.GaShell && typeof window.GaShell.switchHost === 'function') {
      window.GaShell.switchHost();
      return;
    }
    if (window.AndroidBridge && typeof window.AndroidBridge.switchHost === 'function') {
      window.AndroidBridge.switchHost();
      return;
    }
    if (window.Android && typeof window.Android.switchHost === 'function') {
      window.Android.switchHost();
      return;
    }
    if (typeof window.__GA_SWITCH_HOST__ === 'function') {
      window.__GA_SWITCH_HOST__();
      return;
    }
    const ev = new CustomEvent('ga:switch-host', { cancelable: true });
    const handled = !window.dispatchEvent(ev);
    if (handled) return;
  } catch (e) { /* ignore */ }
  toast('当前浏览器模式暂不支持切换电脑，请在手机 App 内使用', 'info');
}

function openDrawer(S) {
  loadSessions(S).then(() => { if (!S.disposed) refreshDrawerList(S); }).catch(() => {});
  const sheet = openSheet({
    title: '会话',
    html:
      '<div class="stack gap-8">' +
      '<div class="row gap-8">' +
      `<input class="input" id="cDrawerSearch" type="search" placeholder="搜索会话…" style="flex:1;min-width:0">` +
      `<button type="button" class="btn" id="cNewSess" style="min-height:44px;flex:none">${icon('plus', 16)} 新建</button>` +
      '</div>' +
      `<button type="button" class="btn btn-ghost" id="cSwitchHostBtn" style="min-height:40px;justify-content:flex-start;width:100%">切换电脑</button>` +
      drawerProjectsHtml(S) +
      '<div id="cSessListWrap" class="scroll-y" style="max-height:56vh;overflow-y:auto">' + drawerListHtml(S) + '</div>' +
      '</div>',
    onMount(bodyEl) {
      S.els.drawerBody = bodyEl;
      const search = bodyEl.querySelector('#cDrawerSearch');
      if (search) search.addEventListener('input', () => { S.drawerQuery = search.value; refreshDrawerList(S); });
      const newBtn = bodyEl.querySelector('#cNewSess');
      if (newBtn) newBtn.addEventListener('click', async () => { closeSheet(); await createSession(S); });
      const switchBtn = bodyEl.querySelector('#cSwitchHostBtn');
      if (switchBtn) switchBtn.addEventListener('click', () => { closeSheet(); triggerSwitchHost(); });
      bodyEl.addEventListener('click', (ev) => {
        const projBtn = ev.target.closest('[data-proj]');
        if (projBtn) {
          const v = projBtn.dataset.proj;
          S.drawerProject = v === '' ? null : v;
          refreshDrawerProjects(S);
          refreshDrawerList(S);
          return;
        }
        if (ev.target.closest('#cProjAdd')) { openAddProjectSheet(S); return; }
        if (ev.target.closest('#cProjManage')) { openProjectManageSheet(S); return; }
        const actBtn = ev.target.closest('button[data-act]');
        if (actBtn) {
          const act = actBtn.dataset.act;
          const sid = actBtn.dataset.sid;
          if (act === 'toggle-tree' && sid) {
            if (!S.expandedConductors) S.expandedConductors = new Set();
            if (S.expandedConductors.has(sid)) S.expandedConductors.delete(sid);
            else S.expandedConductors.add(sid);
            refreshDrawerList(S);
          } else if (act === 'toggle-section') {
            const key = actBtn.dataset.section;
            if (key) {
              if (!S.drawerCollapsedSections) S.drawerCollapsedSections = new Set();
              if (S.drawerCollapsedSections.has(key)) S.drawerCollapsedSections.delete(key);
              else S.drawerCollapsedSections.add(key);
              refreshDrawerList(S);
            }
          } else if (act === 'pin') togglePin(S, sid);
          else if (act === 'menu') openSessionMenu(S, sid);
          return;
        }
        const item = ev.target.closest('[data-sid]');
        if (item) { closeSheet(); selectSession(S, item.dataset.sid); }
      });
    },
  });
  refreshDrawerList(S);
  return sheet;
}

/* ---------------- 项目（添加 / 本机删除 / 恢复） ---------------- */
const LS_HIDDEN_PROJECTS = 'ga_mobile_hidden_projects';

function loadHiddenProjects() {
  try {
    const a = JSON.parse(localStorage.getItem(LS_HIDDEN_PROJECTS) || '[]');
    return Array.isArray(a) ? a.map(String) : [];
  } catch (e) {
    return [];
  }
}

function saveHiddenProjects(list) {
  try {
    localStorage.setItem(LS_HIDDEN_PROJECTS, JSON.stringify(Array.from(new Set((list || []).map(String)))));
  } catch (e) { /* ignore quota/private mode */ }
}

function projectPid(p) {
  return String(p && p.id != null ? p.id : (p && p.name != null ? p.name : ''));
}

function visibleProjectItems(S) {
  const hidden = S.hiddenProjects || [];
  return (S.projectItems || []).filter((p) => {
    const pid = projectPid(p);
    const name = String((p && p.name) || '');
    return !hidden.includes(pid) && !hidden.includes(name);
  });
}

function hideProject(S, p) {
  const keys = [projectPid(p), String((p && p.name) || '')].filter(Boolean);
  S.hiddenProjects = Array.from(new Set([...(S.hiddenProjects || []), ...keys]));
  saveHiddenProjects(S.hiddenProjects);
}

function restoreProject(S, p) {
  const keys = new Set([projectPid(p), String((p && p.name) || '')].filter(Boolean));
  S.hiddenProjects = (S.hiddenProjects || []).filter((k) => !keys.has(k));
  saveHiddenProjects(S.hiddenProjects);
}

function drawerProjectsHtml(S) {
  const list = visibleProjectItems(S);
  const cur = S.drawerProject == null ? '' : String(S.drawerProject);
  const btn = (id, label) =>
    `<button type="button" class="badge${cur === id ? ' active' : ''}" data-proj="${escapeHtml(id)}" style="min-height:36px;flex:none">${escapeHtml(label)}</button>`;
  const more = (S.projectItems || []).length
    ? `<button type="button" class="btn" id="cProjManage" aria-label="管理项目" style="min-height:34px;padding:0 12px;font-size:13px;flex:none">${icon('sliders', 14)} 管理</button>`
    : '';
  return (
    '<div class="stack gap-8" id="cProjSection">' +
    '<div class="row" style="justify-content:space-between;align-items:center">' +
    '<div class="field-label" style="margin:0">项目</div>' +
    '<div class="row gap-8">' +
    `<button type="button" class="btn" id="cProjAdd" aria-label="添加项目" style="min-height:34px;padding:0 12px;font-size:13px;flex:none">${icon('plus', 14)} 添加</button>` +
    more +
    '</div></div>' +
    '<div class="scroll-x row gap-8" id="cProjRow" style="padding-bottom:4px;align-items:center">' +
    btn('', '全部') +
    list.map((p) => btn(projectPid(p), String(p.name || p.id))).join('') +
    '</div></div>'
  );
}

function refreshDrawerProjects(S) {
  const body = S.els && S.els.drawerBody;
  if (!body) return;
  const old = body.querySelector('#cProjSection');
  if (!old) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = drawerProjectsHtml(S);
  if (tmp.firstElementChild) old.replaceWith(tmp.firstElementChild);
}

function openAddProjectSheet(S) {
  const sheet = openSheet({
    title: '添加项目',
    html:
      '<div class="stack gap-8">' +
      '<div class="field-label">项目名称</div>' +
      '<input class="input" id="cProjName" type="text" placeholder="输入项目名称" maxlength="60" style="width:100%">' +
      `<button type="button" class="btn" id="cProjCreate" style="min-height:48px">${icon('plus', 16)} 创建项目</button>` +
      '</div>',
  });
  const el = sheet.el;
  const input = el.querySelector('#cProjName');
  const btn = el.querySelector('#cProjCreate');
  if (input) setTimeout(() => { try { input.focus(); } catch (e) { /* ignore */ } }, 60);
  let busy = false;
  const submit = async () => {
    if (busy) return;
    const name = (input && input.value ? input.value : '').trim();
    if (!name) { toast('请输入项目名称', 'info'); return; }
    busy = true;
    if (btn) btn.disabled = true;
    try {
      await apiFetch('/api/chat/projects', { method: 'POST', body: { name, provider: 'official' } });
      S.hiddenProjects = (S.hiddenProjects || []).filter((k) => k !== name);
      saveHiddenProjects(S.hiddenProjects);
      toast(`项目「${name}」已添加`, 'info');
      closeSheet();
      await loadSessions(S).catch(() => {});
      refreshDrawerProjects(S);
      refreshDrawerList(S);
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || '添加项目失败', 'error');
    } finally {
      busy = false;
      if (btn) btn.disabled = false;
    }
  };
  if (btn) btn.addEventListener('click', submit);
  if (input) input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); submit(); } });
}

function openProjectManageSheet(S) {
  const all = S.projectItems || [];
  const hidden = S.hiddenProjects || [];
  const rows = all.length
    ? all
        .map((p) => {
          const pid = projectPid(p);
          const name = String(p.name || p.id || '');
          const isHidden = hidden.includes(pid) || hidden.includes(name);
          const action = isHidden
            ? `<button type="button" class="btn btn-ghost" data-proj-restore="${escapeHtml(pid)}" style="min-height:40px;flex:none">恢复</button>`
            : `<button type="button" class="btn btn-danger" data-proj-del="${escapeHtml(pid)}" style="min-height:40px;flex:none">${icon('trash', 14)} 删除</button>`;
          return (
            `<div class="row gap-8" style="align-items:center;min-height:48px${isHidden ? ';opacity:.55' : ''}">` +
            `<span class="list-main" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${icon('folder', 15)} ${escapeHtml(name)}</span>` +
            action +
            '</div>'
          );
        })
        .join('')
    : '<div class="state-desc">暂无项目</div>';
  const sheet = openSheet({
    title: '项目管理',
    html: `<div class="stack gap-8">${rows}<div class="state-desc" style="margin-top:4px">删除仅从本机项目列表中移除，可随时恢复；不会影响服务端会话与项目数据。</div></div>`,
  });
  const el = sheet.el;
  if (!el) return;
  el.addEventListener('click', async (ev) => {
    const del = ev.target.closest('[data-proj-del]');
    const res = ev.target.closest('[data-proj-restore]');
    if (!del && !res) return;
    if (del) {
      const pid = del.dataset.projDel;
      const p = all.find((x) => projectPid(x) === pid) || { id: pid, name: pid };
      const name = String(p.name || pid);
      const ok = await confirmSheet({
        title: '删除项目',
        message: `「${name}」将从本机项目列表中移除（不会删除服务端会话与项目数据，可随时恢复）。`,
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;
      hideProject(S, p);
      if (S.drawerProject != null && (String(S.drawerProject) === pid || String(S.drawerProject) === name)) S.drawerProject = null;
      toast(`已移除项目「${name}」`, 'info');
    } else if (res) {
      const pid = res.dataset.projRestore;
      const p = all.find((x) => projectPid(x) === pid) || { id: pid, name: pid };
      restoreProject(S, p);
      toast('项目已恢复', 'info');
    }
    closeSheet();
    refreshDrawerProjects(S);
    refreshDrawerList(S);
    openProjectManageSheet(S);
  });
}




/* ---------------- 刷新 ---------------- */
async function refreshSession(S, opts = {}) {
  const sid = S.sessionId;
  if (S.disposed || !sid) return null;
  try {
    const r = await apiFetch(`/api/chat/session/${encodeURIComponent(sid)}`, { signal: S.ac.signal });
    if (S.disposed || S.sessionId !== sid) return null;
    S.session = (r && r.session) || r || S.session;
    const failedLocal = (S.messages || []).filter((m) => m && m._status === 'failed');
    S.messages = extractMessages(r).concat(failedLocal);
    if (!(S.streaming && S.streamEl)) {
      renderMessages(S);
      renderHeader(S);
    }
    return r;
  } catch (e) {
    if (S.ac.signal.aborted || e?.name === 'AbortError') return null; /* R21-P1-5: 切页取消静默 */
    if (!opts.silent && !S.disposed) toast(e.message || '刷新失败', 'error');
    return null;
  }
}

async function refreshState(S) {
  if (S.disposed) return null;
  const sidAtReq = S.sessionId;
  try {
    const r = await apiFetch(chatStatePath(S), { signal: S.ac.signal });
    if (S.disposed || S.sessionId !== sidAtReq) return null;
    S.state = r || null;
    updateModelLabel(S);
    renderHeader(S);
    renderChips(S);
    return S.state; /* R41: 供 detectSessionRunning 取得 running 真相 */
  } catch (e) { /* 静默：状态刷新失败不打扰 */ return null; }
}

/* ---------------- 更多菜单 ---------------- */
function sectionHtml(title, inner) {
  return `<div class="stack gap-8" style="margin-bottom:14px"><div class="field-label">${escapeHtml(title)}</div>${inner}</div>`;
}

function loopBadgeHtml(loop) {
  if (!loop || !loop.enabled) return '<div class="state-desc" style="margin-bottom:6px">Loop 未启用</div>';
  return `<div class="row gap-8" style="margin-bottom:6px"><span class="badge">${escapeHtml(String(loop.status || 'enabled'))}</span><span class="list-meta">第 ${loop.round || 0}/${loop.max_rounds || '?'} 轮</span></div>`;
}

function loopBodyHtml(loop) {
  return (
    loopBadgeHtml(loop) +
    '<div class="field"><input class="input" id="cLoopObj" type="text" placeholder="循环目标" style="width:100%">' +
    `<input class="input" id="cLoopRounds" type="number" min="1" max="99" value="${(loop && loop.max_rounds) || 5}" placeholder="最大轮数" style="width:100%;margin-top:6px"></div>` +
    `<div class="row gap-8"><button type="button" class="btn" id="cLoopStart" style="min-height:44px;flex:1">${icon('play', 16)} 启动</button><button type="button" class="btn btn-ghost" id="cLoopStop" style="min-height:44px;flex:1">${icon('stop', 16)} 停止</button></div>`
  );
}

function openModelSheet(S) {
  const st = S.state;
  const llms = (st && Array.isArray(st.llms) && st.llms) || [];
  const curLlmNo = Number((st && st.llm_no) || 0);
  let rows;
  if (llms.length) {
    rows = llms
      .map((l, i) => {
        const idx = l.index != null ? l.index : i;
        const active = !!l.active || Number(idx) === curLlmNo;
        return `<button type="button" class="btn ${active ? '' : 'btn-ghost'}" data-llm="${escapeHtml(String(idx))}" style="min-height:48px;justify-content:flex-start;text-align:left">` +
          `${icon(active ? 'check' : 'models', 16)} <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(l.label || l.name || l.model || 'LLM #' + idx)}</span>` +
          (l.model ? `<span class="list-meta" style="margin-left:auto;flex:none">${escapeHtml(String(l.model))}</span>` : '') + '</button>';
      })
      .join('');
  } else {
    rows = S.modelProfiles
      .map((p) => {
        const label = p.name || p.var_name || p.model || 'Profile';
        return `<button type="button" class="btn btn-ghost" data-model-name="${escapeHtml(String(p.model || p.var_name || label))}" style="min-height:48px;justify-content:flex-start">${icon('models', 16)} ${escapeHtml(label)}</button>`;
      })
      .join('') || '<div class="state-desc">暂无可用模型</div>';
  }
  const sheet = openSheet({ title: '切换模型', html: `<div class="stack gap-8">${rows}</div>` });
  sheet.el.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-llm]');
    if (!b) return;
    if (!S.sessionId) { toast('请先选择会话', 'info'); return; }
    const nextLlm = Number(b.dataset.llm);
    const body = { llm_no: nextLlm };
    const curEffort = S.state && S.state.settings && S.state.settings.reasoning_effort;
    if (curEffort) body.reasoning_effort = curEffort;
    try {
      await apiTry([
        { method: 'POST', path: `/api/chat/settings/${encodeURIComponent(S.sessionId)}`, body },
        { method: 'PATCH', path: `/api/chat/settings/${encodeURIComponent(S.sessionId)}`, body },
      ]);
      toast('模型已切换', 'info');
      closeSheet();
      await refreshState(S);
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || '切换失败', 'error');
    }
  });
}

function openPresetSheet(S) {
  const noneActive = S.presetId == null;
  const rows = [
    `<button type="button" class="btn ${noneActive ? '' : 'btn-ghost'}" data-pid="" style="min-height:48px;justify-content:flex-start">${icon(noneActive ? 'check' : 'x', 16)} 无</button>`,
  ];
  for (const p of S.presets) {
    const active = String(p.id) === String(S.presetId);
    rows.push(
      `<button type="button" class="btn ${active ? '' : 'btn-ghost'}" data-pid="${escapeHtml(String(p.id))}" style="min-height:48px;justify-content:flex-start;text-align:left">` +
      `${icon(active ? 'check' : 'edit', 16)} <span class="stack" style="gap:2px;min-width:0"><span class="list-title">${escapeHtml(p.name || '预设')}</span>` +
      `<span class="list-desc" style="white-space:normal">${escapeHtml(String(p.content || '').slice(0, 80))}</span></span></button>`
    );
  }
  const sheet = openSheet({ title: '额外系统提示词', html: `<div class="stack gap-8">${rows.join('')}</div>` });
  sheet.el.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-pid]');
    if (!b) return;
    const pid = b.dataset.pid;
    if (pid === '') { S.presetId = null; S.presetContent = ''; toast('已清除额外系统提示词', 'info'); }
    else {
      const p = S.presets.find((x) => String(x.id) === pid);
      S.presetId = p ? p.id : pid;
      S.presetContent = (p && p.content) || '';
      toast('已启用预设：' + ((p && p.name) || pid), 'info');
    }
    closeSheet();
  });
}

function extractNodes(r) {
  if (Array.isArray(r)) return r;
  if (!r || typeof r !== 'object') return [];
  const w = r.worldline && typeof r.worldline === 'object' ? r.worldline : null;
  return r.nodes || (w && w.nodes) || r.branches || (w && w.branches) || (Array.isArray(r.items) ? r.items : []) || [];
}

async function openWorldlineSheet(S) {
  if (!S.sessionId) { toast('请先选择会话', 'info'); return; }
  const sheet = openSheet({ title: 'Worldline 分支', html: '<div id="cWlBody">' + loadingHtml('加载…') + '</div>' });
  const setBody = (html) => { const b = sheet.el && sheet.el.querySelector('#cWlBody'); if (b) b.innerHTML = html; };
  let nodes = [];
  try {
    const r = await apiFetch(`/api/chat/worldline/${encodeURIComponent(S.sessionId)}`, { signal: S.ac.signal });
    if (S.disposed) return;
    nodes = extractNodes(r);
  } catch (e) {
    /* R21-P1-5: 切页取消（AbortError）静默返回 */
    if (S.disposed || S.ac.signal.aborted || e?.name === 'AbortError') return;
    setBody(errorHtml(e.message || 'Worldline 加载失败', 'cWlRetry'));
    const rb = sheet.el && sheet.el.querySelector('#cWlRetry');
    if (rb) rb.addEventListener('click', () => openWorldlineSheet(S));
    return;
  }
  if (!nodes.length) { setBody(emptyHtml('暂无分支', '该会话还没有 Worldline 节点')); return; }
  setBody(
    '<div class="stack gap-8">' +
    nodes
      .map((n, i) => {
        const id = n.id != null ? n.id : (n.node_id != null ? n.node_id : (n.branch_id != null ? n.branch_id : i));
        const name = n.name || n.title || n.label || n.summary || '节点 ' + (i + 1);
        const active = !!(n.active || n.is_active || n.current);
        return `<button type="button" class="btn ${active ? '' : 'btn-ghost'}" data-node="${escapeHtml(String(id))}" data-idx="${i}" style="min-height:48px;justify-content:flex-start;text-align:left">` +
          `${icon(active ? 'branch' : 'chevron-right', 16)} <span style="min-width:0"><span class="list-title" style="display:block">${escapeHtml(String(name))}</span>` +
          (n.summary && String(n.summary) !== String(name) ? `<span class="list-desc" style="display:block;white-space:normal">${escapeHtml(String(n.summary).slice(0, 60))}</span>` : '') +
          '</span></button>';
      })
      .join('') +
    '</div>'
  );
  sheet.el.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-node]');
    if (!b) return;
    try {
      await apiTry([
        { method: 'POST', path: `/api/chat/worldline/${encodeURIComponent(S.sessionId)}/switch`, body: { node_id: b.dataset.node } },
        { method: 'POST', path: `/api/chat/worldline/${encodeURIComponent(S.sessionId)}/switch`, body: { branch_id: b.dataset.node } },
        { method: 'POST', path: `/api/chat/worldline/${encodeURIComponent(S.sessionId)}/switch`, body: { index: Number(b.dataset.idx) } },
      ]);
      toast('已切换分支', 'info');
      closeSheet();
      await refreshSession(S);
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || '切换失败', 'error');
    }
  });
}

/* ---------------- Queue ---------------- */
function queueText(it) {
  if (!it) return '';
  if (typeof it === 'string') return it;
  const m = it.message && typeof it.message === 'object' ? it.message : null;
  return it.text || (m && (m.text || m.message)) || it.prompt || it.content || JSON.stringify(it);
}

async function renderQueue(S, wrapEl) {
  if (!wrapEl) return;
  if (!S.sessionId) { wrapEl.innerHTML = '<div class="state-desc">请先选择会话</div>'; return; }
  let items = null;
  try {
    const r = await apiFetch(`/api/chat/queue/${encodeURIComponent(S.sessionId)}`, { signal: S.ac.signal });
    items = (r && (r.items || r.queue)) || (Array.isArray(r) ? r : []);
  } catch (e) {
    /* R21-P1-5: 切页取消（AbortError）静默返回 */
    if (S.disposed || S.ac.signal.aborted || e?.name === 'AbortError') return;
    wrapEl.innerHTML = `<div class="state-desc">队列不可用：${escapeHtml(e.message || '未知错误')}</div>`;
    return;
  }
  if (!items.length) { wrapEl.innerHTML = '<div class="state-desc">队列为空</div>'; return; }
  wrapEl.innerHTML = items
    .map((it, i) => {
      const id = it && it.id != null ? it.id : i;
      return `<div class="list-item row gap-8" style="align-items:center"><div class="list-main" style="min-width:0"><div class="list-desc" style="white-space:normal">${escapeHtml(String(queueText(it)).slice(0, 120))}</div></div><button type="button" class="icon-btn" data-qdel="${escapeHtml(String(id))}" aria-label="移除">${icon('x', 14)}</button></div>`;
    })
    .join('');
}

/* ---------------- 会话设置视图 ---------------- */
function settingsViewHtml(obj) {
  if (!obj || typeof obj !== 'object') return '<div class="state-desc">无设置</div>';
  const rows = Object.entries(obj).filter(([, v]) => v == null || ['string', 'number', 'boolean'].includes(typeof v));
  if (!rows.length) return '<div class="state-desc">无标量设置项</div>';
  return (
    '<div class="stack gap-8">' +
    rows
      .map(([k, v]) => `<div class="row" style="justify-content:space-between;gap:8px"><span class="list-desc" style="flex:none">${escapeHtml(k)}</span><span class="list-meta" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(String(v))}</span></div>`)
      .join('') +
    '</div>'
  );
}

/* ---------------- 导出 ---------------- */
function exportSession(S) {
  if (!S.messages.length) { toast('没有可导出的消息', 'info'); return; }
  const title = (S.session && S.session.title) || 'Chat 导出';
  const lines = [`# ${title}`, '', `> 导出时间 ${fmtTime(Date.now())} · 会话 ${S.sessionId || '-'}`, ''];
  for (const m of S.messages) {
    const role = m.role === 'user' ? '用户' : m.role === 'system' ? '系统' : '助手';
    const t = m.created_at ? ' · ' + fmtTime(m.created_at) : '';
    lines.push(`## ${role}${t}`, '');
    lines.push(flattenContent(m.content != null ? m.content : (m.text != null ? m.text : m.message)) || '—', '');
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `chat-${S.sessionId || 'export'}-${Date.now()}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  const t = setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 5000);
  S.timers.push(t);
  toast('已导出 Markdown', 'info');
}




/* ---------------- 更多菜单（组装） ---------------- */
function openMoreSheet(S) {
  const st = S.state;
  const loop = (S.session && S.session.loop) || (st && st.loop) || null;
  const autorunOn =
    !!((S.session && S.session.autorun && S.session.autorun.enabled) || (st && st.autorun && st.autorun.enabled));
  const html =
    '<div class="stack">' +
    sectionHtml('模型', `<button type="button" class="btn btn-ghost" id="cModelPick" style="min-height:44px;justify-content:flex-start">${icon('models', 16)} ${escapeHtml(S.currentModelLabel || '切换模型')}</button>`) +
    sectionHtml('额外系统提示词', `<button type="button" class="btn btn-ghost" id="cPresetPick" style="min-height:44px;justify-content:flex-start">${icon('edit', 16)} ${S.presetId != null ? '已选预设（点击更换）' : '选择预设'}</button>`) +
    sectionHtml('Worldline', `<button type="button" class="btn btn-ghost" id="cWlOpen" style="min-height:44px;justify-content:flex-start">${icon('branch', 16)} 查看/切换分支</button>`) +
    sectionHtml('Loop', loopBodyHtml(loop)) +
    sectionHtml('Autorun', `<button type="button" class="btn ${autorunOn ? '' : 'btn-ghost'}" id="cAutorunBtn" style="min-height:44px">${icon(autorunOn ? 'pause' : 'play', 16)} ${autorunOn ? '已开启 · 点击关闭' : '已关闭 · 点击开启'}</button>`) +
    sectionHtml(
      'Queue',
      '<div id="cQueueWrap" class="stack gap-8">' + loadingHtml('加载…') + '</div>' +
        `<div class="row gap-8" style="margin-top:6px"><input class="input" id="cQueueInput" type="text" placeholder="加入队列…" style="flex:1;min-width:0"><button type="button" class="btn" id="cQueueAdd" aria-label="加入队列" style="min-height:44px;flex:none">${icon('plus', 16)}</button><button type="button" class="btn btn-ghost" id="cQueueClear" aria-label="清空队列" style="min-height:44px;flex:none">${icon('trash', 16)}</button></div>`
    ) +
    sectionHtml('会话设置', '<div id="cSettingsWrap">' + loadingHtml('加载…') + '</div>') +
    '<div class="row gap-8 wrap">' +
    `<button type="button" class="btn btn-ghost" id="cExportBtn" style="min-height:44px">${icon('download', 16)} 导出</button>` +
    `<button type="button" class="btn btn-ghost" id="cRefreshBtn" style="min-height:44px">${icon('refresh', 16)} 刷新</button>` +
    '</div></div>';

  const sheet = openSheet({ title: '更多', html });
  const el = sheet.el;
  const q = (sel) => el && el.querySelector(sel);

  q('#cModelPick') && q('#cModelPick').addEventListener('click', () => openModelSheet(S));
  q('#cPresetPick') && q('#cPresetPick').addEventListener('click', () => openPresetSheet(S));
  q('#cWlOpen') && q('#cWlOpen').addEventListener('click', () => openWorldlineSheet(S));

  q('#cLoopStart') && q('#cLoopStart').addEventListener('click', async () => {
    if (!S.sessionId) { toast('请先选择会话', 'info'); return; }
    const obj = (q('#cLoopObj') && q('#cLoopObj').value.trim()) || '';
    if (!obj) { toast('请输入循环目标', 'info'); return; }
    const rounds = Math.max(1, Number(q('#cLoopRounds') && q('#cLoopRounds').value) || 5);
    try {
      await apiFetch(`/api/chat/loop/${encodeURIComponent(S.sessionId)}/start`, {
        method: 'POST',
        body: { objective: obj, max_rounds: rounds, controller_llm_no: (st && st.llm_no) || 0 },
      });
      toast('Loop 已启动', 'info');
      closeSheet();
      await refreshSession(S);
      await refreshState(S);
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || 'Loop 启动失败', 'error');
    }
  });
  q('#cLoopStop') && q('#cLoopStop').addEventListener('click', async () => {
    if (!S.sessionId) { toast('请先选择会话', 'info'); return; }
    try {
      await apiFetch(`/api/chat/loop/${encodeURIComponent(S.sessionId)}/stop`, { method: 'POST', body: {} });
      toast('Loop 已停止', 'info');
      closeSheet();
      await refreshSession(S);
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || 'Loop 停止失败', 'error');
    }
  });

  q('#cAutorunBtn') && q('#cAutorunBtn').addEventListener('click', async () => {
    if (!S.sessionId) { toast('请先选择会话', 'info'); return; }
    const next = !autorunOn;
    try {
      await apiTry([
        { method: 'POST', path: `/api/chat/autorun/${encodeURIComponent(S.sessionId)}`, body: { enabled: next } },
        { method: 'PATCH', path: `/api/chat/autorun/${encodeURIComponent(S.sessionId)}`, body: { enabled: next, language: 'zh' } },
      ]);
      toast(next ? 'Autorun 已开启' : 'Autorun 已关闭', 'info');
      closeSheet();
      await refreshState(S);
      loadSessions(S).catch(() => {});
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || 'Autorun 切换失败', 'error');
    }
  });

  const queueWrap = q('#cQueueWrap');
  renderQueue(S, queueWrap);
  q('#cQueueAdd') && q('#cQueueAdd').addEventListener('click', async () => {
    const input = q('#cQueueInput');
    const text = (input && input.value.trim()) || '';
    if (!text) { toast('请输入内容', 'info'); return; }
    if (!S.sessionId) { toast('请先选择会话', 'info'); return; }
    const msg = { id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text, queuedAt: Date.now() };
    try {
      await apiTry([
        { method: 'POST', path: `/api/chat/queue/${encodeURIComponent(S.sessionId)}`, body: { text, message: msg } },
        { method: 'PATCH', path: `/api/chat/queue/${encodeURIComponent(S.sessionId)}`, body: { op: 'enqueue', message: msg } },
      ]);
      input.value = '';
      toast('已加入队列', 'info');
      renderQueue(S, queueWrap);
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || '加入队列失败', 'error');
    }
  });
  q('#cQueueClear') && q('#cQueueClear').addEventListener('click', async () => {
    if (!S.sessionId) return;
    try {
      await apiTry([
        { method: 'DELETE', path: `/api/chat/queue/${encodeURIComponent(S.sessionId)}` },
        { method: 'PATCH', path: `/api/chat/queue/${encodeURIComponent(S.sessionId)}`, body: { op: 'clear' } },
      ]);
      toast('队列已清空', 'info');
      renderQueue(S, queueWrap);
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || '清空失败', 'error');
    }
  });
  el && el.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-qdel]');
    if (!b || !S.sessionId) return;
    try {
      await apiFetch(`/api/chat/queue/${encodeURIComponent(S.sessionId)}`, {
        method: 'PATCH',
        body: { op: 'remove', id: b.dataset.qdel },
      });
      renderQueue(S, queueWrap);
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || '移除失败', 'error');
    }
  });

  /* 会话设置视图（懒加载） */
  (async () => {
    const wrap = q('#cSettingsWrap');
    if (!wrap) return;
    if (!S.sessionId) { wrap.innerHTML = '<div class="state-desc">请先选择会话</div>'; return; }
    try {
      const r = await apiFetch(`/api/chat/settings/${encodeURIComponent(S.sessionId)}`, { signal: S.ac.signal });
      if (S.disposed) return;
      const obj = (r && (r.settings || r)) || null;
      wrap.innerHTML = settingsViewHtml(obj);
    } catch (e) {
      /* R21-P1-5: 切页取消（AbortError）静默返回 */
      if (S.disposed || S.ac.signal.aborted || e?.name === 'AbortError') return;
      wrap.innerHTML = `<div class="state-desc">设置加载失败：${escapeHtml(e.message || '')}</div>`;
    }
  })();

  q('#cExportBtn') && q('#cExportBtn').addEventListener('click', () => exportSession(S));
  q('#cRefreshBtn') && q('#cRefreshBtn').addEventListener('click', async () => {
    closeSheet();
    await Promise.all([refreshSession(S), refreshState(S)]);
    toast('已刷新', 'info');
  });
}

/* ---------------- 骨架与事件绑定 ---------------- */
function buildSkeleton(S) {
  S.container.innerHTML =
    '<div class="chat-wrap">' +
    '<div class="chat-scroll" id="cScroll">' +
    '<div class="chat-msgs stack" id="cMsgs" style="padding:12px"></div>' +
    '</div>' +
    `<button type="button" class="chat-bottom-fab" id="cFab" aria-label="回到底部" hidden><span style="display:inline-flex;transform:rotate(90deg)">${icon('chevron-right', 18)}</span></button>` +
    '<div class="chat-input-bar">' +
    '<div class="scroll-x row gap-8" id="cSlash" hidden style="padding:0 12px 6px"></div>' +
    '<div class="scroll-x row gap-8" id="cAttachPreview" hidden style="padding:0 12px 6px"></div>' +
    '<div class="scroll-x row gap-8" id="cChips" style="padding:0 12px 6px"></div>' +
    '<div class="row chat-composer" style="display:flex;align-items:flex-end;gap:8px;padding:0 12px 10px">' +
    `<button type="button" class="icon-btn chat-plus-btn" id="cPlus" aria-label="更多操作" aria-haspopup="menu" style="flex:none;width:44px;height:44px;border:1px solid var(--border);border-radius:50%">${icon('plus', 20)}</button>` +
    '<textarea class="chat-input" id="cInput" rows="1" placeholder="输入消息，/ 唤起命令" style="flex:1;min-width:0;max-height:144px"></textarea>' +
    `<button type="button" class="chat-send-btn" id="cSend" aria-label="发送" style="flex:none;width:48px;height:48px">${icon('send', 20)}</button>` +
    '</div>' +
    '<input type="file" id="cFilePick" hidden>' +
    '<input type="file" id="cPhotoPick" accept="image/*" multiple hidden>' +
    '</div></div>';
  S.els.root = S.container.querySelector('.chat-wrap');
  S.els.scroll = S.container.querySelector('#cScroll');
  S.els.msgs = S.container.querySelector('#cMsgs');
  S.els.fab = S.container.querySelector('#cFab');
  S.els.slash = S.container.querySelector('#cSlash');
  S.els.attach = S.container.querySelector('#cAttachPreview');
  S.els.chips = S.container.querySelector('#cChips');
  S.els.input = S.container.querySelector('#cInput');
  S.els.send = S.container.querySelector('#cSend');
  S.els.plus = S.container.querySelector('#cPlus');
  S.els.filePick = S.container.querySelector('#cFilePick');
  S.els.photoPick = S.container.querySelector('#cPhotoPick');

  // R12-P1-2: 附件图片捕获阶段 error 守卫（替代内联 onerror，符合 CSP script-src 'self'）
  const onAttImgError = (ev) => {
    const t = ev.target;
    if (t && t.tagName === 'IMG' && t.classList && t.classList.contains('chat-att-img')) {
      t.style.display = 'none';
    }
  };
  S.els.msgs.addEventListener('error', onAttImgError, true);
  S.cleanups.push(() => {
    try { S.els.msgs.removeEventListener('error', onAttImgError, true); } catch (e) { /* ignore */ }
  });
}

function bindInputBar(S) {
  const ta = S.els.input;
  ta.addEventListener('input', () => { autoResize(S); maybeSlash(S); scheduleDraftSave(S); });
  ta.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      if (!S.streaming) sendMessage(S);
    } else if (ev.key === 'Escape') {
      hideSlash(S);
    }
  });
  S.els.send.addEventListener('click', () => {
    if (S.streaming) stopStream(S);
    else sendMessage(S);
  });
  if (S.els.plus) S.els.plus.addEventListener('click', () => openPlusMenu(S));
  const bindPicker = (input) => {
    if (!input) return;
    input.addEventListener('change', async () => {
      const files = Array.from(input.files || []);
      input.value = '';
      if (files.length) await addAttachments(S, files);
    });
  };
  bindPicker(S.els.filePick);
  bindPicker(S.els.photoPick);
  if (S.els.attach) {
    S.els.attach.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-att-rm]');
      if (!b) return;
      const id = b.dataset.attRm;
      S.pendingAttachments = (S.pendingAttachments || []).filter((a) => String(a.id) !== id);
      renderAttachPreview(S);
    });
  }
  S.els.slash.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-si]');
    if (!b) return;
    const c = S.slashHits[Number(b.dataset.si)];
    if (!c) return;
    let insert = c.insert != null ? String(c.insert) : '/' + String(c.cmd || '').replace(/^\//, '') + ' ';
    if (!/\s$/.test(insert)) insert += ' ';
    S.els.input.value = insert;
    hideSlash(S);
    autoResize(S);
    S.els.input.focus();
  });
  S.els.scroll.addEventListener('scroll', () => {
    const sc = S.els.scroll;
    S.autoScroll = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80;
    updateFab(S);
  });
  S.els.fab.addEventListener('click', () => {
    S.autoScroll = true;
    scheduleScroll(S, true);
    updateFab(S);
  });
}

function bindHeaderDelegates(S) {
  const left = document.getElementById('header-left');
  const right = document.getElementById('header-right');
  const onLeft = (ev) => { if (ev.target.closest('#cDrawerBtn')) openDrawer(S); };
  const onRight = (ev) => {
    if (ev.target.closest('#cMoreBtn')) openMoreSheet(S);
    else if (ev.target.closest('#cThemeBtn')) { toggleTheme(); renderHeader(S); }
  };
  if (left) left.addEventListener('click', onLeft);
  if (right) right.addEventListener('click', onRight);
  S.cleanups.push(() => {
    if (left) left.removeEventListener('click', onLeft);
    if (right) right.removeEventListener('click', onRight);
  });
}

/* ---------------- + 菜单 / 附件 / Loop / 指挥家 ---------------- */
const MAX_ATTACHMENTS = 8;
const MAX_ATTACH_BYTES = 300 * 1024 * 1024;

function readAttachment(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({
        id: `att-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        name: file.name || 'attachment',
        type: file.type || 'application/octet-stream',
        size: Number(file.size) || 0,
        dataURL: String(reader.result || ''),
      });
    reader.onerror = () => reject(new Error(`读取附件失败：${file.name || ''}`));
    reader.readAsDataURL(file);
  });
}

async function addAttachments(S, files) {
  const cur = S.pendingAttachments || [];
  const arr = (files || []).filter(Boolean);
  if (!arr.length) return;
  if (cur.length + arr.length > MAX_ATTACHMENTS) {
    toast(`最多添加 ${MAX_ATTACHMENTS} 个附件`, 'info');
    return;
  }
  const total = cur.reduce((n, a) => n + (Number(a.size) || 0), 0) + arr.reduce((n, f) => n + (Number(f.size) || 0), 0);
  if (total > MAX_ATTACH_BYTES) {
    toast('附件总大小不能超过 300MiB', 'error');
    return;
  }
  try {
    const added = await Promise.all(arr.map(readAttachment));
    S.pendingAttachments = [...cur, ...added];
    renderAttachPreview(S);
    toast(`已添加 ${added.length} 个附件`, 'info');
  } catch (e) {
    toast(e.message || '读取附件失败', 'error');
  }
}

function renderAttachPreview(S) {
  const el = S.els && S.els.attach;
  if (!el) return;
  const list = S.pendingAttachments || [];
  if (!list.length) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  el.innerHTML = list
    .map((a) => {
      const isImg = /^data:image\//.test(a.dataURL || '');
      const inner = isImg
        ? `<img src="${escapeHtml(a.dataURL)}" alt="" style="width:40px;height:40px;object-fit:cover;border-radius:8px">`
        : icon('file', 18);
      return (
        '<span class="chat-att-chip" style="position:relative;display:inline-flex;align-items:center;gap:6px;flex:none;padding:4px 28px 4px 6px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2);max-width:200px">' +
        inner +
        (isImg
          ? ''
          : `<span class="list-main" style="max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px">${escapeHtml(String(a.name || '附件'))}</span>`) +
        `<button type="button" class="icon-btn" data-att-rm="${escapeHtml(String(a.id))}" aria-label="移除附件" style="position:absolute;right:0;top:50%;transform:translateY(-50%);width:26px;height:26px;min-width:26px">${icon('x', 14)}</button>` +
        '</span>'
      );
    })
    .join('');
}

function isAutorunOn(S) {
  const st = S.state;
  return !!((S.session && S.session.autorun && S.session.autorun.enabled) || (st && st.autorun && st.autorun.enabled));
}

async function toggleAutorun(S) {
  if (!S.sessionId) { toast('请先选择会话', 'info'); return; }
  const next = !isAutorunOn(S);
  try {
    await apiTry([
      { method: 'POST', path: `/api/chat/autorun/${encodeURIComponent(S.sessionId)}`, body: { enabled: next } },
      { method: 'PATCH', path: `/api/chat/autorun/${encodeURIComponent(S.sessionId)}`, body: { enabled: next, language: 'zh' } },
    ]);
    toast(next ? '自主行动已开启' : '自主行动已关闭', 'info');
    await refreshSession(S, { silent: true });
    await refreshState(S);
    loadSessions(S).catch(() => {});
  } catch (e) {
    if (e && e.cancelled) return;
    toast(e.message || '自主行动切换失败', 'error');
  }
}

function isConductorActive(S) {
  const s = S.session || {};
  const c = s.conductor || {};
  const st = String(c.status || '').toLowerCase();
  return !!(c.role === 'parent' || c.enabled || c.active || st === 'active' || st === 'running' || st === 'paused' || st === 'idle' || st === 'waiting' || s.is_conductor);
}

async function toggleConductor(S) {
  if (!S.sessionId) { toast('请先选择会话', 'info'); return; }
  const active = isConductorActive(S);
  try {
    await apiFetch(`/api/chat/conductor/${encodeURIComponent(S.sessionId)}/${active ? 'disable' : 'enable'}`, {
      method: 'POST',
      body: {},
    });
    toast(active ? '已切换为普通会话' : '已升级为指挥家', 'info');
    await refreshSession(S, { silent: true });
    await refreshState(S);
    loadSessions(S).catch(() => {});
  } catch (e) {
    if (e && e.cancelled) return;
    toast(e.message || '指挥家切换失败', 'error');
  }
}

function openLoopSheet(S) {
  const st = S.state;
  const loop = (S.session && S.session.loop) || (st && st.loop) || null;
  const sheet = openSheet({ title: 'Loop', html: `<div class="stack gap-8">${loopBodyHtml(loop)}</div>` });
  const el = sheet.el;
  if (!el) return;
  const q = (sel) => el.querySelector(sel);
  q('#cLoopStart') && q('#cLoopStart').addEventListener('click', async () => {
    if (!S.sessionId) { toast('请先选择会话', 'info'); return; }
    const obj = (q('#cLoopObj') && q('#cLoopObj').value.trim()) || '';
    if (!obj) { toast('请输入循环目标', 'info'); return; }
    const rounds = Math.max(1, Number(q('#cLoopRounds') && q('#cLoopRounds').value) || 5);
    try {
      await apiFetch(`/api/chat/loop/${encodeURIComponent(S.sessionId)}/start`, {
        method: 'POST',
        body: { objective: obj, max_rounds: rounds, controller_llm_no: (st && st.llm_no) || 0 },
      });
      toast('Loop 已启动', 'info');
      closeSheet();
      await refreshSession(S);
      await refreshState(S);
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || 'Loop 启动失败', 'error');
    }
  });
  q('#cLoopStop') && q('#cLoopStop').addEventListener('click', async () => {
    if (!S.sessionId) { toast('请先选择会话', 'info'); return; }
    try {
      await apiFetch(`/api/chat/loop/${encodeURIComponent(S.sessionId)}/stop`, { method: 'POST', body: {} });
      toast('Loop 已停止', 'info');
      closeSheet();
      await refreshSession(S);
    } catch (e) {
      if (e && e.cancelled) return;
      toast(e.message || 'Loop 停止失败', 'error');
    }
  });
}

function openCommandsSheet(S) {
  const cmds = S.slashCommands || [];
  const rows = cmds.length
    ? cmds
        .map((c) => {
          const cmd = '/' + String(c.cmd || '').replace(/^\//, '');
          return `<button type="button" class="btn btn-ghost" data-cmd="${escapeHtml(cmd)}" style="min-height:44px;justify-content:flex-start;gap:10px"><span style="font-weight:600">${escapeHtml(cmd)}</span><span class="list-desc" style="margin-left:4px;text-align:left">${escapeHtml(c.desc || '')}</span></button>`;
        })
        .join('')
    : '<div class="state-desc">暂无可用命令</div>';
  const sheet = openSheet({
    title: '命令',
    html: `<div class="stack gap-8 scroll-y" style="max-height:56vh;overflow-y:auto">${rows}</div>`,
  });
  const el = sheet.el;
  if (!el) return;
  el.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-cmd]');
    if (!b) return;
    const cmd = b.dataset.cmd || '';
    closeSheet();
    if (S.els.input) {
      S.els.input.value = cmd + ' ';
      try { S.els.input.focus(); } catch (e) { /* ignore */ }
      autoResize(S);
    }
  });
}

function openPlusMenu(S) {
  const autorunOn = isAutorunOn(S);
  const conductorActive = isConductorActive(S);
  const item = (key, ic, label, extra) =>
    `<button type="button" class="btn btn-ghost oa-plus-item" data-plus="${key}" style="min-height:48px;justify-content:flex-start;gap:10px;width:100%">${icon(ic, 17)}<span style="flex:1;text-align:left">${escapeHtml(label)}</span>${extra || ''}</button>`;
  const html =
    '<div class="stack gap-8">' +
    item('photos', 'image', '相册') +
    item('attach', 'file', '附件') +
    item('cmd', 'ops', '命令') +
    item('preset', 'edit', S.presetId != null ? '系统提示（已启用）' : '系统提示') +
    item('keychain', 'keychain', '密钥管理') +
    item('autorun', autorunOn ? 'pause' : 'play', autorunOn ? '自主行动（已开启）' : '自主行动') +
    item('loop', 'refresh', 'Loop') +
    item('conductor', 'instances', conductorActive ? '切换为普通会话' : '升级为指挥家', !S.sessionId ? '<span class="list-meta">需会话</span>' : '') +
    item('btw', 'chat', S.btwMode ? '旁路提问 /btw（已开启）' : '旁路提问 /btw') +
    '</div>';
  const sheet = openSheet({ title: '更多操作', html });
  const el = sheet.el;
  if (!el) return;
  el.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-plus]');
    if (!b) return;
    const k = b.dataset.plus;
    if (k === 'photos') {
      closeSheet();
      if (S.els.photoPick) { S.els.photoPick.value = ''; S.els.photoPick.click(); }
    } else if (k === 'attach') {
      closeSheet();
      if (S.els.filePick) { S.els.filePick.value = ''; S.els.filePick.click(); }
    } else if (k === 'cmd') {
      closeSheet();
      openCommandsSheet(S);
    } else if (k === 'preset') {
      closeSheet();
      openPresetSheet(S);
    } else if (k === 'keychain') {
      closeSheet();
      navigate('/keychain');
    } else if (k === 'autorun') {
      closeSheet();
      await toggleAutorun(S);
    } else if (k === 'loop') {
      closeSheet();
      openLoopSheet(S);
    } else if (k === 'conductor') {
      closeSheet();
      await toggleConductor(S);
    } else if (k === 'btw') {
      closeSheet();
      S.btwMode = !S.btwMode;
      renderChips(S);
      toast(S.btwMode ? '/btw 模式：下一条消息走旁路问答' : '已关闭 /btw 模式', 'info');
    }
  });
}

/* ---------------- 入口 ---------------- */
export async function render(container, ctx) {
  const S = {
    container,
    ctx,
    els: {},
    sessionId: null,
    session: null,
    state: null,
    sessions: [],
    projectItems: [],
    messages: [],
    visibleCount: INITIAL_VISIBLE_MSGS, /* R2-P1-3: 增量渲染窗口（初始 30 条） */
    slashCommands: [],
    presets: [],
    modelProfiles: [],
    presetId: null,
    presetContent: '',
    currentModelLabel: '',
    btwMode: false,
    streaming: false,
    sse: null,
    streamClose: null, /* R33: 直读 POST 流句柄（closeStream 统一拆除） */
    /* P0-B: 持久移动端 SSE 状态 */
    mobileStream: null,
    mstreamActive: false,
    mstreamFails: 0,
    mstreamCursor: 0,
    mstreamLastEventId: '',
    mstreamLastFrameAt: 0,
    mstreamWatchdogMs: 45000,
    mstreamTimer: null,
    mstreamFrom: 0,
    mstreamSendResp: null,
    streamEl: null,
    streamBuf: { text: '', thinking: '', tools: [], files: [] },
    autoScroll: true,
    drawerQuery: '',
    drawerProject: null,
    expandedConductors: new Set(),
    drawerCollapsedSections: new Set(),
    timers: [],
    cleanups: [],
    disposed: false,
    ac: new AbortController(), /* R21-P1-5: 页面级取消控制器——cleanup 时 abort 在途读取请求 */
    lastEventAt: 0,
    lastDispatch: null,
    slashHits: [],
    pendingImages: [],
    pendingAttachments: [], /* 待发送附件（FileReader dataURL，随消息 files 字段发送） */
    hiddenProjects: loadHiddenProjects(), /* 本机项目隐藏列表（项目删除=本机移除，可恢复） */
    draftTimer: null, /* R6-A P1-3: 草稿防抖定时器 */
  };

  buildSkeleton(S);
  bindInputBar(S);
  bindHeaderDelegates(S);
  renderChips(S);
  renderAttachPreview(S);
  autoResize(S);

  await Promise.all([
    loadSessions(S).catch(() => {}),
    loadState(S).then(() => loadPresets(S)).catch(() => {}),
    loadSlash(S).catch(() => {}),
    loadModels(S).catch(() => {}),
  ]);
  if (S.disposed) return () => {};

  const query = (ctx && ctx.query) || {};
  let sid = query.session_id || query.sid || null;
  if (!sid && S.sessions.length) {
    const sorted = S.sessions
      .slice()
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || tsOf(b.updated_at) - tsOf(a.updated_at));
    sid = sorted[0].id;
  }
  if (sid) await selectSession(S, sid);
  else { renderMessages(S); renderHeader(S); restoreDraft(S); } /* R6-A P1-3: 新聊天首渲回填草稿 */

  let lastResumeAt = 0;
  const onResumeSync = async () => {
    if (S.disposed || !S.sessionId) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastResumeAt < 1200) return;
    lastResumeAt = now;
    if (S.streaming) {
      /* P0-B: 持久流活跃时用帧级活性（mstreamLastFrameAt）判静默；否则按旧逻辑 */
      const aliveAt = S.mstreamActive ? (S.mstreamLastFrameAt || 0) : (S.lastEventAt || 0);
      if (now - aliveAt > 8000) {
        if (S.mstreamActive) {
          mstreamForceReconnect(S); /* 带 from 游标重连追帧 */
        } else {
          closeStream(S);
          setStreaming(S, false);
          const r = await refreshSession(S, { silent: true });
          const sidAtCheck = S.sessionId;
          const live = await detectSessionRunning(S, r, sidAtCheck);
          if (!S.disposed && S.sessionId === sidAtCheck && live && !S.streaming) openStream(S);
        }
      }
      return;
    }
    const r = await refreshSession(S, { silent: true });
    const sidAtCheck = S.sessionId;
    const live = await detectSessionRunning(S, r, sidAtCheck);
    if (!S.disposed && S.sessionId === sidAtCheck && live && !S.streaming) openStream(S);
  };
  const onVisChange = () => { if (document.visibilityState === 'visible') onResumeSync(); };
  document.addEventListener('visibilitychange', onVisChange);
  window.addEventListener('pageshow', onResumeSync);
  /* P0-B: 网络恢复即时重连持久流（移动端切网/休眠唤醒常见场景） */
  const onOnline = () => {
    if (S.disposed) return;
    if (S.streaming && S.mstreamActive) mstreamForceReconnect(S);
    else refreshState(S);
  };
  window.addEventListener('online', onOnline);
  S.cleanups.push(() => {
    document.removeEventListener('visibilitychange', onVisChange);
    window.removeEventListener('pageshow', onResumeSync);
    window.removeEventListener('online', onOnline);
  });

  return function cleanup() {
    S.disposed = true;
    try { S.ac?.abort(); } catch (e) { /* ignore */ } /* R21-P1-5: 取消在途读取请求 */
    closeStream(S);
    for (const t of S.timers) { try { clearTimeout(t); } catch (e) { /* ignore */ } }
    if (S.draftTimer) { try { clearTimeout(S.draftTimer); } catch (e) { /* ignore */ } } /* R6-A P1-3 */
    for (const fn of S.cleanups) { try { fn(); } catch (e) { /* ignore */ } }
    try { closeSheet(); } catch (e) { /* ignore */ }
    try {
      if (S.els.root && S.els.root.parentNode === container) {
        S.els.root.remove();
      }
    } catch (e) { /* ignore */ }
  };
}
