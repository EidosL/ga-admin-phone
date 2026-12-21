/* core/router.js — Hash 路由：#/chat、#/ops/services 等 16 条（契约 ARCHITECTURE.md §1）
 * 页面模块统一导出 render(container, ctx) -> cleanupFn | void。
 * 动态 import 失败时渲染优雅占位（错误信息 + 重试按钮）。
 */
import { loadingHtml, errorHtml, closeAllSheets } from './ui.js';

/**
 * 解析当前（或给定）hash。
 * @param {string} [hash]
 * @returns {{path: string, query: Object<string,string>, raw: string}}
 */
export function parseRoute(hash) {
  const raw = String(hash ?? location.hash ?? '').replace(/^#/, '') || '/chat';
  const [pathPart, queryPart] = raw.split('?');
  let path = pathPart || '/chat';
  if (!path.startsWith('/')) path = '/' + path;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  const query = {};
  if (queryPart) {
    for (const [k, v] of new URLSearchParams(queryPart)) query[k] = v;
  }
  return { path, query, raw };
}

/* P0-2: 下一次 resolve() 是否由 navigate({replace:true}) 触发。
 * replace 不产生新历史条目，不应计入应用内导航深度（见 Router.resolve 的深度跟踪）。 */
let _navReplacePending = false;

/** 跳转。path 如 '/ops/services' 或 '/ops/services?id=x' */
export function navigate(path, { replace = false } = {}) {
  const target = '#' + (String(path).startsWith('/') ? path : '/' + path);
  if (replace) {
    _navReplacePending = true;
    location.replace(location.pathname + location.search + target);
    // replace 到相同 hash 不触发 hashchange，手动补一次
    if (location.hash === target) window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    if (location.hash === target) return; // 已在该路由
    location.hash = target;
  }
}

/**
 * 轻量路由控制器。
 * routes: [{ path: '/chat', title: '对话', load: () => import('../pages/chat.js') }, ...]
 * 匹配规则：精确优先；否则取最长前缀（支持 /ops/services/123 → /ops/services）。
 */
export class Router {
  constructor({ routes, outlet, defaultPath = '/chat', onNavigate, setHeader, titlePrefix = 'GA Admin' }) {
    this.routes = routes;
    this.outlet = outlet;
    this.defaultPath = defaultPath;
    this.onNavigate = onNavigate;
    this.setHeader = typeof setHeader === 'function' ? setHeader : () => {};
    this.titlePrefix = titlePrefix;
    this.current = null;
    this.cleanup = null;
    this._navSeq = 0; // 导航序号：每次 resolve()/stop() 递增，异步回调用它判断自己是否已过期（竞态保护）
    this._inAppNavCount = 0; // P0-2: 应用内导航深度（返回键据此判断 history.back() 是否安全）
    this._pathStack = [];    // P0-2: 已解析路径栈，用于识别 history.back() 回到上一路径
    this._onHash = () => this.resolve();
  }

  match(path) {
    const exact = this.routes.find((r) => r.path === path);
    if (exact) return exact;
    const prefix = this.routes
      .filter((r) => r.path !== '/' && path.startsWith(r.path + '/'))
      .sort((a, b) => b.path.length - a.path.length)[0];
    return prefix || null;
  }

  /** 是否存在可返回的应用内导航历史（P0-2：返回键决定走 history.back() 还是安全回退） */
  canGoBackInApp() {
    return this._inAppNavCount > 0;
  }

  async resolve() {
    /* R20-T1: 路由切换前同步关闭全部弹层（防旧页 sheet 残留在新页之上） */
    closeAllSheets({ immediate: true });
    const seq = ++this._navSeq; // 本次导航序号；异步回调据此判断是否已过期
    const route = parseRoute();

    // P0-2: 应用内导航深度跟踪——防止 PWA Standalone 冷启动深链时返回键退到 about:blank
    const isReplaceNav = _navReplacePending;
    _navReplacePending = false;
    if (this._pathStack.length === 0) {
      // 首次 resolve()（start() 首屏）不计为应用内导航
      this._pathStack.push(route.path);
    } else if (route.path === this._pathStack[this._pathStack.length - 1]) {
      // 同路径（refresh()/仅 query 变化）：深度与栈均不变
    } else if (isReplaceNav) {
      // replace 导航不产生新历史条目：替换栈顶，深度不变
      this._pathStack[this._pathStack.length - 1] = route.path;
    } else if (this._pathStack.length >= 2 && route.path === this._pathStack[this._pathStack.length - 2]) {
      // history.back() 回到上一路径 → 深度减一（不低于 0）
      this._pathStack.pop();
      this._inAppNavCount = Math.max(0, this._inAppNavCount - 1);
    } else {
      this._pathStack.push(route.path);
      this._inAppNavCount++;
    }

    const def = this.match(route.path) || { path: route.path, title: '未找到', load: null };
    this.current = { route, def };

    if (this.cleanup) {
      try { this.cleanup(); } catch (err) { console.error('[router] cleanup:', err); }
      this.cleanup = null;
    }
    if (this.onNavigate) this.onNavigate(route, def);
    document.title = def.title ? `${def.title} · ${this.titlePrefix}` : this.titlePrefix;

    const outlet = this.outlet;
    if (!outlet) return;
    // P1-1: 即时复位滚动位置（绕过 #app-main 的 scroll-behavior: smooth 动画延迟）
    try { outlet.scrollTo({ top: 0, left: 0, behavior: 'instant' }); } catch { outlet.scrollTop = 0; }
    outlet.innerHTML = loadingHtml();

    if (!def.load) {
      outlet.innerHTML = errorHtml(`路由不存在: ${route.path}`);
      return;
    }

    try {
      const mod = await def.load();
      // load 期间已发起更新的导航 → 放弃本次渲染结果
      if (seq !== this._navSeq) return;
      // 契约 ctx: { path, query, setHeader({title,subtitle,leftHtml,rightHtml}), navigate }
      const ctx = {
        path: route.path,
        query: route.query,
        // P0-1: 竞态保护——异步回调里用户已切走路由时，丢弃过期路由的顶栏更新
        setHeader: (opts) => {
          if (seq !== this._navSeq) return;
          this.setHeader(opts);
        },
        navigate,
        route,
        refresh: () => this.resolve(),
        router: this,
      };
      const maybeCleanup = typeof mod.render === 'function' ? mod.render(outlet, ctx) : undefined;
      // render 可能返回 Promise（异步渲染）：是 Promise 则等待其 settle 再取 cleanup
      const cleanup = (maybeCleanup && typeof maybeCleanup.then === 'function') ? await maybeCleanup : maybeCleanup;
      // 异步 render 期间用户已切走：必须立即调用 cleanup 销毁泄漏的定时器/监听器
      if (seq !== this._navSeq) {
        if (typeof cleanup === 'function') {
          try { cleanup(); } catch (err) { console.error('[router] cleanup(stale):', err); }
        }
        return;
      }
      if (typeof cleanup === 'function') this.cleanup = cleanup;
    } catch (err) {
      console.error('[router] 页面加载失败:', err);
      if (seq !== this._navSeq) return;
      outlet.innerHTML = errorHtml(err?.message || '页面加载失败', 'router-retry-btn');
      outlet.querySelector('#router-retry-btn')?.addEventListener('click', () => this.resolve());
    }
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    if (this.outlet) {
      // P1-1: 实际滚动容器是 #app-main，使用 behavior:'instant' 绕过 CSS scroll-behavior:smooth 防止动画残留
      try { this.outlet.scrollTo({ top: 0, left: 0, behavior: 'instant' }); } catch { this.outlet.scrollTop = 0; }
    }
  }

  start() {
    if (!location.hash || location.hash === '#') {
      const target = '#' + (this.defaultPath.startsWith('/') ? this.defaultPath : '/' + this.defaultPath);
      try {
        history.replaceState(null, '', target);
      } catch {
        navigate(this.defaultPath, { replace: true });
      }
    }
    window.addEventListener('hashchange', this._onHash);
    this.resolve();
  }

  stop() {
    this._navSeq++; // 作废所有在途的异步 render 回调，防止停止后状态被污染
    window.removeEventListener('hashchange', this._onHash);
    if (this.cleanup) {
      try { this.cleanup(); } catch { /* ignore */ }
      this.cleanup = null;
    }
  }
}

export default { parseRoute, navigate, Router };