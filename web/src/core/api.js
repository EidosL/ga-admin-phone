/* core/api.js — 网络层：apiFetch / openSSE / mobile token
 * 契约见 ARCHITECTURE.md §2。服务端鉴权：X-Mobile-Token 头 或 ga_mobile_token Cookie。
 * 401 {"error":"mobile_auth_required"} → 弹登录 Sheet → POST /api/mobile-auth/login → 重试一次。
 * 401（非 mobile_auth_required，上游 ga-admin 开启密码保护）→ 弹 GA-Admin 账号登录 Sheet
 *   → POST /api/auth/login → 登录成功后携带会话 Cookie 自动重试原请求一次。
 */
import { openSheet, closeSheet, confirmSheet, toast, escapeHtml } from './ui.js';
import { icon } from './icons.js';

const TOKEN_KEY = 'ga_mobile_token';

export function getMobileToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}

export function setMobileToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* 隐私模式忽略 */ }
}

/* ---------------- 登录 Sheet（去重） ---------------- */

let loginPromise = null;

/** 弹出 token 登录 Sheet；成功 resolve(true)，取消 resolve(false)。并发调用共享同一 Promise。 */
function ensureLoggedIn() {
  if (loginPromise) return loginPromise;
  loginPromise = new Promise((resolve) => {
    let settled = false;
    const done = (val) => { if (!settled) { settled = true; loginPromise = null; resolve(val); } };

    const sheet = openSheet({
      title: '需要访问令牌',
      html: `
        <div class="stack">
          <p class="card-sub">服务端已启用移动端鉴权。请输入 GA_MOBILE_TOKEN（保存在本机，不会上传）。</p>
          <div class="field">
            <label class="field-label" for="login-token-input">访问令牌</label>
            <input id="login-token-input" class="input" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="GA_MOBILE_TOKEN">
          </div>
          <div class="row" style="gap:10px">
            <button type="button" class="btn btn-ghost" data-act="cancel" style="flex:1">取消</button>
            <button type="button" class="btn btn-primary" data-act="ok" style="flex:1">${icon('lock', 16)} 登录</button>
          </div>
        </div>`,
      onMount(bodyEl, close) {
        const input = bodyEl.querySelector('#login-token-input');
        const submit = async () => {
          const token = input.value.trim();
          if (!token) { toast('请输入令牌', 'warn'); input.focus(); return; }
          const btn = bodyEl.querySelector('[data-act="ok"]');
          btn.disabled = true; btn.textContent = '验证中...';
          try {
            const res = await fetch('/api/mobile-auth/login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({ token }),
            });
            if (res.ok) {
              setMobileToken(token); // Cookie 已由服务端设置；localStorage 供 SSE/刷新兜底
              toast('登录成功', 'success');
              close();
              done(true);
            } else {
              const body = await res.json().catch(() => ({}));
              toast(body.error || `登录失败 (${res.status})`, 'error');
              btn.disabled = false; btn.innerHTML = `${icon('lock', 16)} 登录`;
            }
          } catch (err) {
            toast(`网络错误: ${err.message}`, 'error');
            btn.disabled = false; btn.innerHTML = `${icon('lock', 16)} 登录`;
          }
        };
        bodyEl.querySelector('[data-act="cancel"]').addEventListener('click', () => { close(); done(false); });
        bodyEl.querySelector('[data-act="ok"]').addEventListener('click', submit);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        setTimeout(() => input.focus(), 250);
      },
    });
    // 用户点背景/手势关闭 → 视为取消
    const obs = new MutationObserver(() => {
      if (!document.body.contains(sheet.el)) { obs.disconnect(); done(false); }
    });
    obs.observe(document.getElementById('sheet-root') || document.body, { childList: true });
  });
  return loginPromise;
}

/* ---------------- 上游 GA-Admin 账号登录 Sheet（去重） ----------------
 * 反代未配置 mobile Token 而上游 ga-admin 开启密码保护时，业务 API 返回上游 401
 * （非 mobile_auth_required）。此时弹账号登录 Sheet：POST /api/auth/login
 * （同源 fetch），上游设置会话 Cookie 后由 apiFetch 自动重试原请求一次。
 */

let upstreamLoginPromise = null;

/** 弹出 GA-Admin 账号登录 Sheet；成功 resolve(true)，取消 resolve(false)。并发调用共享同一 Promise。 */
function openUpstreamLoginSheet() {
  if (upstreamLoginPromise) return upstreamLoginPromise;
  upstreamLoginPromise = new Promise((resolve) => {
    let settled = false;
    const done = (val) => { if (!settled) { settled = true; upstreamLoginPromise = null; resolve(val); } };

    const sheet = openSheet({
      title: 'GA-Admin 账号登录',
      html: `
        <div class="stack">
          <p class="card-sub">上游 GA-Admin 已开启密码保护。请输入 GA-Admin 账号与密码（登录态由服务器保存为会话 Cookie）。</p>
          <div class="field">
            <label class="field-label" for="upstream-user-input">用户名</label>
            <input id="upstream-user-input" class="input" type="text" value="admin" autocomplete="username" autocapitalize="off" spellcheck="false">
          </div>
          <div class="field">
            <label class="field-label" for="upstream-pass-input">密码</label>
            <input id="upstream-pass-input" class="input" type="password" autocomplete="current-password" placeholder="请输入 ga-admin 访问密码">
          </div>
          <div class="row" style="gap:10px">
            <button type="button" class="btn btn-ghost" data-act="cancel" style="flex:1;min-height:44px">取消</button>
            <button type="button" class="btn btn-primary" data-act="ok" style="flex:1;min-height:44px">${icon('lock', 16)} 登录</button>
          </div>
        </div>`,
      onMount(bodyEl, close) {
        const userInput = bodyEl.querySelector('#upstream-user-input');
        const passInput = bodyEl.querySelector('#upstream-pass-input');
        const showError = (msg) => toast(msg, 'error');
        const submit = async () => {
          const username = userInput.value.trim() || 'admin';
          const password = passInput.value;
          if (!password) { showError('请输入密码'); passInput.focus(); return; }
          const btn = bodyEl.querySelector('[data-act="ok"]');
          btn.disabled = true; btn.textContent = '验证中...';
          try {
            const res = await fetch('/api/auth/login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({ username, password }),
            });
            if (res.ok) {
              toast('GA-Admin 登录成功', 'success');
              close();
              done(true);
            } else {
              const body = await res.json().catch(() => ({}));
              showError(body.error || `登录失败 (${res.status})，请检查账号与密码`);
              btn.disabled = false; btn.innerHTML = `${icon('lock', 16)} 登录`;
            }
          } catch (err) {
            showError(`网络错误: ${err.message}`);
            btn.disabled = false; btn.innerHTML = `${icon('lock', 16)} 登录`;
          }
        };
        bodyEl.querySelector('[data-act="cancel"]').addEventListener('click', () => { close(); done(false); });
        bodyEl.querySelector('[data-act="ok"]').addEventListener('click', submit);
        userInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        passInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        setTimeout(() => passInput.focus(), 250);
      },
    });
    // 用户点背景/手势关闭 → 视为取消
    const obs = new MutationObserver(() => {
      if (!document.body.contains(sheet.el)) { obs.disconnect(); done(false); }
    });
    obs.observe(document.getElementById('sheet-root') || document.body, { childList: true });
  });
  return upstreamLoginPromise;
}

/* ---------------- apiFetch ---------------- */

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof FormData) && !(v instanceof Blob) && !(v instanceof ArrayBuffer);
}

/**
 * @param {string} path  如 '/api/overview'
 * @param {{method?:string, body?:any, headers?:object, dangerous?:boolean,
 *          dangerousTitle?:string, dangerousDesc?:string, rawResponse?:boolean, signal?:AbortSignal,
 *          timeoutMs?:number}} opts
 *          R30: timeoutMs——可选请求超时（毫秒）。AbortController+setTimeout 实现（兼容旧版 Android WebView，
 *          不依赖 AbortSignal.timeout）；缺省或 <=0 时不设超时，行为与旧版完全一致。
 *          超时抛出带 isTimeout=true 的 AbortError；与外部 signal 联动：外部 abort 保持原 AbortError 语义。
 * @returns {Promise<any>} JSON（rawResponse 时为 Response）
 */
export async function apiFetch(path, opts = {}) {
  const timeoutMs = opts && opts.timeoutMs;
  if (!timeoutMs || !(timeoutMs > 0)) return apiFetchImpl(path, opts); /* R30: 未传超时→直通，行为零变化 */
  /* R30: 兼容型超时——AbortController + setTimeout；与外部 signal 联动：
   * 外部 abort → 内部 abort（保持原 AbortError 语义）；超时触发 → 内部 abort，
   * catch 处补 isTimeout 标记后重抛（name 保持 AbortError，不覆写 DOMException.name） */
  const extSignal = opts.signal;
  const ctrl = new AbortController();
  let timedOut = false;
  const onExtAbort = () => { try { ctrl.abort(); } catch (e) { /* noop */ } };
  if (extSignal) {
    if (extSignal.aborted) onExtAbort();
    else extSignal.addEventListener('abort', onExtAbort, { once: true });
  }
  const timer = setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch (e) { /* noop */ } }, timeoutMs);
  try {
    return await apiFetchImpl(path, { ...opts, signal: ctrl.signal });
  } catch (err) {
    if (timedOut) {
      const e = (err && typeof err === 'object') ? err : new Error('请求超时');
      try { e.isTimeout = true; e.timeoutMs = timeoutMs; } catch (e2) { /* noop */ }
      throw e;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (extSignal && extSignal.removeEventListener) {
      try { extSignal.removeEventListener('abort', onExtAbort); } catch (e) { /* noop */ }
    }
  }
}

async function apiFetchImpl(path, opts = {}) {
  const {
    method = 'GET', body, dangerous = false,
    dangerousTitle, dangerousDesc, rawResponse = false, signal, _retried = false,
  } = opts;
  /* R21-P0-2: headers 浅拷贝——绝不原地修改调用方传入的原对象 */
  const headers = { ...(opts.headers || {}) };

  if (dangerous) {
    const ok = await confirmSheet({
      title: dangerousTitle || '危险操作确认',
      message: dangerousDesc || '此操作可能对服务产生不可逆影响，确认执行？',
      confirmText: '确认执行',
      danger: true,
    });
    if (!ok) throw { cancelled: true };
    /* R21-P0-2: 确认头只写入本地副本 */
    headers['X-GA-Confirm'] = 'dangerous';
  }

  const init = { method, headers: { ...headers }, credentials: 'same-origin', signal };
  /* R33: 透传 fetch cache 选项（对账 GET 用 'no-store'，防缓存命中拿到陈旧会话） */
  if (opts.cache) init.cache = opts.cache;
  init._retried = _retried;
  if (body !== undefined && body !== null) {
    if (isPlainObject(body)) {
      init.body = JSON.stringify(body);
      if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
    } else {
      init.body = body;
    }
  }
  const token = getMobileToken();
  if (token) init.headers['X-Mobile-Token'] = token;

  /* R21-P0-2: 401 自动登录重试参数——复用本地 headers 副本（含 X-GA-Confirm: dangerous），
   * dangerous:false 确保登录成功后不再弹出第二次危险确认框，也不污染调用方原对象 */
  const retryOpts = { ...opts, headers, dangerous: false, signal, _retried: true };

  let res;
  try {
    res = await fetch(path, init);
  } catch (err) {
    // AbortError 保留 AbortController 语义，原样抛出
    if (err?.name === 'AbortError') throw err;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw Object.assign(new Error('当前处于离线状态，无法连接服务器，请检查网络后重试'), { offline: true, cause: err });
    }
    throw Object.assign(new Error('网络连接失败，请确认服务可用后重试'), { networkError: true, cause: err });
  }

  // 401 + mobile_auth_required → 登录 Sheet → 重试一次
  if (res.status === 401 && !init._retried) {
    const bodyText = await res.text().catch(() => '');
    if (bodyText.includes('mobile_auth_required')) {
      const loggedIn = await ensureLoggedIn();
      if (loggedIn) {
        init._retried = true;
        const t2 = getMobileToken();
        if (t2) init.headers['X-Mobile-Token'] = t2;
        /* R21-P0-2: 复用 retryOpts（含 X-GA-Confirm 副本 + dangerous:false），不再二次弹危险确认框 */
        return apiFetch(path, retryOpts);
      }
      throw Object.assign(new Error('需要登录'), { status: 401, mobileAuthRequired: true });
    }
    // 上游 ga-admin 开启密码保护（401 且非 mobile_auth_required）：
    // 弹 GA-Admin 账号登录 Sheet，登录成功后重试原请求一次（_retried 去重）；
    // /api/auth/login 本身与 /api/mobile-auth/* 不走此分支，避免死循环。
    if (!path.startsWith('/api/auth/login') && !path.startsWith('/api/mobile-auth/')) {
      const ok = await openUpstreamLoginSheet();
      /* R21-P0-2: 同上，复用 retryOpts */
      if (ok) return apiFetch(path, retryOpts);
      throw Object.assign(new Error('GA-Admin 上游需要登录'), {
        status: 401,
        upstreamAuthRequired: true,
        body: bodyText,
      });
    }
    throw Object.assign(new Error(bodyText || `HTTP ${res.status}`), { status: 401, body: bodyText });
  }

  if (rawResponse) return res;

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = text;
    try { msg = JSON.parse(text).error || text; } catch { /* 保留原文 */ }
    throw Object.assign(new Error(msg || `HTTP ${res.status}`), { status: res.status, body: text });
  }

  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) return res.json();
  return res.text();
}

/* ---------------- R33: 直读响应流（SSE / NDJSON） ---------------- */

/**
 * 直接消费 fetch Response 的 body 流——绝不 res.text() 全量缓冲（那会让长流式响应
 * 等到超时才返回）。支持两种线上格式：
 *  - mode:'sse'（默认，text/event-stream）：SSE 帧以空行分隔；event:/id:/data: 字段，
 *    多行 data 以 \n 拼接；兼容 \r\n 行尾。
 *  - mode:'ndjson'（application/x-ndjson / application/json-seq）：每行一个 JSON（可带 "data:" 前缀）。
 * 回调（主动 close 后一律抑制，防误触收尾/续传）：
 *  - onEvent(name, data, id)：每条事件；name 为 SSE event 名（ndjson 固定 'message'），data 为原始字符串。
 *  - onDone()：流正常读完。
 *  - onError(err)：读流抛错（非主动关闭）。
 * @param {ReadableStream<Uint8Array>} body  res.body
 * @param {{mode?:'sse'|'ndjson', onEvent?:Function, onDone?:Function, onError?:Function}} handlers
 * @returns {{close:()=>void}} 幂等主动关闭句柄
 */
export function consumeResponseStream(body, handlers = {}) {
  const { mode = 'sse', onEvent, onDone, onError } = handlers;
  let closed = false;
  const fire = (fn, ...args) => {
    if (closed || typeof fn !== 'function') return;
    try { fn(...args); } catch (e) { /* 回调异常不外溢，避免打断读流循环 */ }
  };
  if (!body || typeof body.getReader !== 'function') {
    Promise.resolve().then(() => fire(onDone)); /* 无流体：视作立即结束 */
    return { close() { closed = true; } };
  }
  const reader = body.getReader();

  const dispatchSSEFrame = (frame) => {
    if (!frame) return;
    let event = 'message';
    let id = '';
    const dataLines = [];
    const lines = frame.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line.charAt(0) === ':') continue; /* 空行/注释（心跳）跳过 */
      const ci = line.indexOf(':');
      let field, val;
      if (ci >= 0) { field = line.slice(0, ci); val = line.slice(ci + 1); if (val.charAt(0) === ' ') val = val.slice(1); }
      else { field = line; val = ''; }
      if (field === 'event') event = val;
      else if (field === 'id') id = val;
      else if (field === 'data') dataLines.push(val);
      /* retry 等其余字段忽略 */
    }
    if (dataLines.length === 0) return; /* 无 data 的帧（纯 comment/heartbeat）不分发 */
    fire(onEvent, event, dataLines.join('\n'), id);
  };

  const runSSE = async () => {
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const r = await reader.read();
      if (closed) return;
      if (r.done) break;
      buf += decoder.decode(r.value, { stream: true });
      buf = buf.replace(/\r\n/g, '\n'); /* 归一化 CRLF（SSE 规范允许 \r\n 行尾/帧界） */
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        dispatchSSEFrame(frame);
      }
    }
    const tail = buf.replace(/\r\n/g, '\n');
    if (tail.trim()) dispatchSSEFrame(tail); /* 收尾：无尾随空行的最后一帧 */
    fire(onDone);
  };

  const runNDJSON = async () => {
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const r = await reader.read();
      if (closed) return;
      if (r.done) break;
      buf += decoder.decode(r.value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        let line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.charAt(line.length - 1) === '\r') line = line.slice(0, -1); /* 去尾 \r */
        if (!line.trim()) continue;
        if (line.indexOf('data:') === 0) line = line.slice(5).replace(/^ /, ''); /* 可选 data: 前缀 */
        let id = '';
        try { const o = JSON.parse(line); if (o && o.id != null) id = String(o.id); } catch (e) { /* id 解析失败忽略 */ }
        fire(onEvent, 'message', line, id);
      }
    }
    const tail = buf.trim();
    if (tail) {
      const line = tail.indexOf('data:') === 0 ? tail.slice(5).replace(/^ /, '') : tail;
      let id = '';
      try { const o = JSON.parse(line); if (o && o.id != null) id = String(o.id); } catch (e) { /* ignore */ }
      fire(onEvent, 'message', line, id);
    }
    fire(onDone);
  };

  (async () => {
    try {
      if (mode === 'ndjson') await runNDJSON();
      else await runSSE();
    } catch (err) {
      if (!closed) fire(onError, err instanceof Error ? err : new Error(String(err)));
    }
  })();

  return {
    close() {
      if (closed) return;
      closed = true;
      try { reader.cancel(); } catch (e) { /* ignore */ }
    },
  };
}

/* ---------------- openSSE ---------------- */

/** 尝试把 SSE data 解析为 JSON，失败则返回原文 */
function maybeParse(data) {
  try { return JSON.parse(data); } catch { return data; }
}

/**
 * SSE 订阅。优先 fetch ReadableStream（可带 X-Mobile-Token 头）；
 * 失败时回退 EventSource（同源自动携带 HttpOnly ga_mobile_token Cookie，R21-P1-4）。
 * @param {string} path  如 '/api/chat/stream'
 * @param {{onMessage?:(data:any)=>void, onEvent?:(name:string,data:any)=>void,
 *          onError?:(err:Error)=>void, onOpen?:()=>void}} handlers
 * @returns {{close: () => void}}
 */
export function openSSE(path, { onMessage, onEvent, onError, onOpen, onClose } = {}) {
  const ctrl = new AbortController();
  let es = null;
  let closed = false;
  /* R20-T2: EventSource 的 abort 清理回调——startEventSource 注册，close() 中移除防泄漏 */
  let esAbortHandler = null;
  /* R21-P1-4: EventSource 兜底指数退避重连状态——重试计数 / 退避定时器 / 连续失败上限 */
  let esRetries = 0;
  let esRetryTimer = null;
  const ES_MAX_RETRIES = 5;

  /* R20-T2: 统一关闭入口——abort 联动清理 ES；removeEventListener 防 signal 监听器泄漏 */
  const closeSSE = () => {
    closed = true;
    /* R21-P1-4: close/abort 时立即清除退避重连定时器，防泄漏与迟到重建 */
    if (esRetryTimer) { clearTimeout(esRetryTimer); esRetryTimer = null; }
    if (esAbortHandler) {
      ctrl.signal.removeEventListener('abort', esAbortHandler);
      esAbortHandler = null;
    }
    ctrl.abort();
    if (es) { es.close(); es = null; }
  };

  const emitMessage = (data) => { if (onMessage) onMessage(maybeParse(data)); };
  const emitEvent = (name, data) => { if (onEvent) onEvent(name, maybeParse(data)); };
  const fail = (err) => { if (!closed && onError) onError(err); };

  const parseFrame = (raw) => {
    let name = 'message';
    const dataLines = [];
    /* R14-B T4: SSE 行终止符兼容 \r\n / \r / \n */
    for (const line of raw.split(/\r\n|\r|\n/)) {
      if (line.startsWith(':')) continue; // 心跳注释
      if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    }
    if (!dataLines.length && name === 'message') return;
    const data = dataLines.join('\n');
    emitEvent(name, data);
    if (name === 'message') emitMessage(data);
  };

  const parseNdjsonLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    let parsed = null;
    try {
      parsed = JSON.parse(line);
    } catch (e) {
      emitEvent('message', line);
      emitMessage(line);
      return;
    }
    if (parsed && typeof parsed === 'object') {
      const evName = (typeof parsed.type === 'string' && parsed.type)
        ? parsed.type
        : ((typeof parsed.event === 'string' && parsed.event) ? parsed.event : 'message');
      emitEvent(evName, parsed);
      if (evName === 'message') emitMessage(parsed);
    } else {
      emitEvent('message', parsed);
      emitMessage(parsed);
    }
  };

  /* R16-B P0-2: SSE 401 鉴权闭环——mobile 鉴权失败弹登录 Sheet 单次重试；
   * 上游 401 弹上游登录 Sheet 单次重试；鉴权错误不再落入 EventSource 兜底（防未鉴权流死循环）。 */
  let retried = false;
  const isMobileAuthPath = (p) => p.includes('/api/mobile-auth/') || p.includes('/api/auth/login');

  const startFetchStream = async () => {
    const headers = { Accept: 'application/x-ndjson, text/event-stream, */*' };
    const token = getMobileToken();
    if (token) headers['X-Mobile-Token'] = token;
    const res = await fetch(path, { headers, credentials: 'same-origin', signal: ctrl.signal });
    if (res.status === 401 && !retried) {
      retried = true; // 仅允许一次重试（R16-B）
      const bodyText = await res.text().catch(() => '');
      if (bodyText.includes('mobile_auth_required')) {
        // mobile 鉴权缺失/过期：登录 Sheet → 单次重试；取消或失败 → 以 401 上报调用方
        const loggedIn = await ensureLoggedIn();
        if (loggedIn) return startFetchStream();
        fail(Object.assign(new Error('需要登录'), { status: 401, mobileAuthRequired: true }));
        return;
      }
      if (!isMobileAuthPath(path)) {
        // 上游 401：上游登录 Sheet → 单次重试
        const ok = await openUpstreamLoginSheet();
        if (ok) return startFetchStream();
        fail(Object.assign(new Error('需要上游登录'), { status: 401, upstreamAuthRequired: true }));
        return;
      }
      fail(Object.assign(new Error('SSE 认证失败 (HTTP 401)'), { status: 401 }));
      return;
    }
    if (!res.ok || !res.body) {
      // R16-B: 重试后仍 401 → 标记鉴权错误，catch 不再落 EventSource 兜底
      if (res.status === 401) {
        fail(Object.assign(new Error('SSE 认证失败 (HTTP 401)'), { status: 401, authRequired: true }));
        return;
      }
      throw new Error(`SSE 连接失败 (HTTP ${res.status})`);
    }
    if (onOpen) onOpen();
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    let mode = (ct.includes('application/x-ndjson') || ct.includes('application/ndjson') || ct.includes('ndjson'))
      ? 'ndjson'
      : (ct.includes('text/event-stream') ? 'sse' : 'auto');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const drainBuffer = (isFinal) => {
      if (isFinal) {
        buf = buf.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      } else {
        /* 仅归一化已完整到达的 CR/CRLF；末尾孤立 \r 留待下一 chunk 判定是否构成 \r\n */
        const trailingCr = buf.endsWith('\r');
        const head = trailingCr ? buf.slice(0, -1) : buf;
        buf = head.replace(/\r\n/g, '\n').replace(/\r/g, '\n') + (trailingCr ? '\r' : '');
      }
      if (mode === 'auto') {
        const trimmed = buf.trimStart();
        if (trimmed) {
          if (trimmed.startsWith('{')) mode = 'ndjson';
          else if (/^(?:event:|data:|id:|retry:|:)/.test(trimmed)) mode = 'sse';
        }
      }
      if (mode === 'ndjson') {
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          parseNdjsonLine(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
        }
        if (isFinal && buf.trim()) {
          parseNdjsonLine(buf);
          buf = '';
        }
      } else {
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          parseFrame(buf.slice(0, idx));
          buf = buf.slice(idx + 2);
        }
        if (isFinal && buf.trim()) {
          if (mode === 'auto' && buf.trimStart().startsWith('{')) {
            for (const part of buf.split('\n')) parseNdjsonLine(part);
          } else {
            parseFrame(buf);
          }
          buf = '';
        }
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        buf += decoder.decode();
        drainBuffer(true);
        break;
      }
      buf += decoder.decode(value, { stream: true });
      drainBuffer(false);
    }
    if (!closed && onClose) onClose();
  };

  const startEventSource = () => {
    /* R20-T2: signal 已 abort 则不建连，直接走关闭清理 */
    if (closed || ctrl.signal.aborted) { closeSSE(); return; }
    /* R21-P1-4: 同源 EventSource 自动携带 HttpOnly ga_mobile_token Cookie，
     * 移除 URL Query 明文 token 拼接（path 中原有的非 token query 参数保持不变） */
    es = new EventSource(path);
    /* R20-T2: 联动 ctrl.signal——abort 事件触发时清理 ES 连接（close() 中 removeEventListener 防泄漏） */
    if (esAbortHandler) ctrl.signal.removeEventListener('abort', esAbortHandler);
    esAbortHandler = () => { if (es) { es.close(); es = null; } };
    ctrl.signal.addEventListener('abort', esAbortHandler);
    /* R21-P1-4: EventSource 失败 → 关闭当前连接，按指数退避重建（最多 ES_MAX_RETRIES 次，
     * 延迟 1000 * 2^(n-1) ms，上限 15000）；onopen 成功重置计数；close/abort 清定时器（见 closeSSE） */
    es.onopen = () => { esRetries = 0; if (onOpen) onOpen(); };
    es.onerror = () => {
      if (closed || ctrl.signal.aborted) return;
      if (es) { es.close(); es = null; }
      if (esRetries >= ES_MAX_RETRIES) {
        fail(new Error('SSE 重连次数已达上限'));
        return;
      }
      esRetries += 1;
      const delay = Math.min(1000 * Math.pow(2, esRetries - 1), 15000);
      esRetryTimer = setTimeout(() => {
        esRetryTimer = null;
        if (closed || ctrl.signal.aborted) return;
        try { startEventSource(); } catch (e2) { fail(e2); }
      }, delay);
    };
    /* R17-P1-2: 命名事件补全——覆盖 logs.js 实时日志页（snapshot/reset/history/line）
     * 与 chat 流（delta/done 等）；保留 'token' 以兼容 chat.js EV_TEXT 文本事件。
     * 'message' 经 emitEvent + emitMessage 双通道分发，与 fetch 流 parseFrame 行为一致
     * （chat.js 以 lastDispatch 去重，不会重复渲染）。 */
    const namedEvents = ['message', 'delta', 'done', 'error', 'log', 'status', 'heartbeat', 'ping', 'snapshot', 'reset', 'history', 'line', 'token'];
    for (const name of namedEvents) {
      es.addEventListener(name, (e) => {
        emitEvent(name, e.data);
        if (name === 'message') emitMessage(e.data);
      });
    }
  };

  startFetchStream().catch((err) => {
    if (closed || ctrl.signal.aborted) return;
    if (err.name === 'AbortError') return;
    // R16-B: 鉴权错误不再落 EventSource 兜底（防未鉴权流死循环），直接上报调用方
    if (err.mobileAuthRequired || err.upstreamAuthRequired || err.authRequired) { fail(err); return; }
    // fetch 流不可用（如某些代理）→ EventSource 兜底
    try { startEventSource(); } catch (e2) { fail(err); }
  });

  /* R20-T2: 复用统一关闭入口 closeSSE */
  return { close: closeSSE };
}

/* ---------------- P0-B: 持久移动端 SSE（/api/mobile/stream/{sid}） ---------------- */

/**
 * 持久移动端 SSE 连接。帧协议（服务端 app.py _sse_frame）：
 *   [id: {sid}:{cursor}\n]event: {ready|msg|heartbeat|done|error}\ndata: {json}\n\n
 * - ready:     {sid,cursor,heartbeat_ms} → onReady(obj)
 * - msg:       data = 上游 NDJSON 行原文 → onMessage(obj, id)（id 为 "{sid}:{cursor}"，可能缺省）
 * - heartbeat: {ts,cursor}               → onHeartbeat(obj)
 * - done:      {type:"done",cursor,reason} → onDone(obj)，流终止
 * - error:     {error,cursor}            → onError(obj)，流终止
 * 错误约定与 apiFetchImpl/openSSE 一致：
 * - 404 → throw err.status=404（旧后端无此端点，调用方降级旧 /api/chat/stream）
 * - 401 → mobile token 登录 Sheet / GA-Admin 上游登录 Sheet 各重试一次
 * - 其他非 2xx → throw {status, body}
 * @param {string} sid 会话 id
 * @param {number} from 起始游标（服务端取 max(from, Last-Event-ID)）
 * @param {object} opts {lastEventId, signal, onReady, onMessage, onHeartbeat, onDone, onError, onEvent}
 * @returns {Promise<{close: () => void}>} 连接建立后 resolve；close() 幂等，调用后抑制一切回调
 */
export async function openMobileStream(sid, from, opts = {}) {
  const cursor = Math.max(0, Number(from) || 0);
  const url = `/api/mobile/stream/${encodeURIComponent(sid)}?from=${cursor}`;
  const ctrl = new AbortController();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try { ctrl.abort(); } catch (e) { /* noop */ }
  };
  if (opts.signal) {
    if (opts.signal.aborted) close();
    else opts.signal.addEventListener('abort', close, { once: true });
  }

  /* ---- 建连：401 重试约定复用 apiFetchImpl 语义 ---- */
  let res = null;
  let retried = false;
  for (;;) {
    const headers = { Accept: 'text/event-stream' };
    if (opts.lastEventId != null && opts.lastEventId !== '') headers['Last-Event-ID'] = String(opts.lastEventId);
    const token = getMobileToken();
    if (token) headers['X-Mobile-Token'] = token;
    try {
      res = await fetch(url, { headers, credentials: 'same-origin', signal: ctrl.signal });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      throw Object.assign(new Error('网络连接失败，请检查服务是否可用后重试'), { networkError: true, cause: err });
    }
    if (res.status === 404) {
      /* 旧后端无持久流端点：带 status 抛出，调用方降级旧路径 */
      throw Object.assign(new Error('HTTP 404'), { status: 404 });
    }
    if (res.status === 401 && !retried) {
      retried = true;
      const bodyText = await res.text().catch(() => '');
      if (bodyText.includes('mobile_auth_required')) {
        const loggedIn = await ensureLoggedIn();
        if (loggedIn) continue;
        throw Object.assign(new Error('需要登录'), { status: 401, mobileAuthRequired: true });
      }
      const ok = await openUpstreamLoginSheet();
      if (ok) continue;
      throw Object.assign(new Error('GA-Admin 上游需要登录'), { status: 401, upstreamAuthRequired: true, body: bodyText });
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      let msg = text;
      try { msg = JSON.parse(text).error || text; } catch (e) { /* 保留原文 */ }
      throw Object.assign(new Error(msg || `HTTP ${res.status}`), { status: res.status, body: text });
    }
    break;
  }

  /* ---- SSE 帧解析：按 \n\n / \r\n\r\n 切帧，兼容半帧（帧跨 chunk 边界） ---- */
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let ended = false;

  const dispatchFrame = (raw) => {
    let name = 'message';
    let id = null;
    const dataLines = [];
    for (const line of raw.split(/\r\n|\r|\n/)) {
      if (!line || line.startsWith(':')) continue; /* 空行 / 注释行（含 keep-alive ':'） */
      if (line.startsWith('event:')) name = line.slice(6).replace(/^ /, '') || 'message';
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
      else if (line.startsWith('id:')) id = line.slice(3).replace(/^ /, '');
    }
    if (!dataLines.length) return false;
    const data = dataLines.join('\n');
    let obj;
    try { obj = JSON.parse(data); } catch (e) { obj = data; }
    if (name === 'ready') { if (opts.onReady) opts.onReady(obj); }
    else if (name === 'msg' || name === 'message') { if (opts.onMessage) opts.onMessage(obj, id); }
    else if (name === 'heartbeat') { if (opts.onHeartbeat) opts.onHeartbeat(obj); }
    else if (name === 'done') { ended = true; if (opts.onDone) opts.onDone(obj); }
    else if (name === 'error') { ended = true; if (opts.onError) opts.onError(obj); }
    else if (opts.onEvent) opts.onEvent(name, obj);
    return ended;
  };

  const finish = () => {
    ended = true;
    try { reader.cancel(); } catch (e) { /* noop */ }
    try { ctrl.abort(); } catch (e) { /* noop */ }
  };

  const pump = async () => {
    try {
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        buf += decoder.decode(r.value, { stream: true });
        for (;;) {
          const i1 = buf.indexOf('\n\n');
          const i2 = buf.indexOf('\r\n\r\n');
          let idx = -1;
          let sepLen = 0;
          if (i2 >= 0 && (i1 < 0 || i2 < i1)) { idx = i2; sepLen = 4; }
          else if (i1 >= 0) { idx = i1; sepLen = 2; }
          if (idx < 0) break; /* 半帧：留待下一 chunk */
          const raw = buf.slice(0, idx);
          buf = buf.slice(idx + sepLen);
          if (dispatchFrame(raw)) { finish(); return; }
        }
      }
      /* EOF：冲刷解码器，处理残留不完整帧 */
      buf += decoder.decode();
      if (buf.trim() && !ended) dispatchFrame(buf);
    } catch (err) {
      if (err && err.name === 'AbortError') return; /* 主动 close()，静默 */
      if (!closed && opts.onError) opts.onError(err instanceof Error ? err : new Error(String(err)));
    }
  };
  pump();

  return { close };
}

export default { apiFetch, openSSE, openMobileStream, consumeResponseStream, getMobileToken, setMobileToken };