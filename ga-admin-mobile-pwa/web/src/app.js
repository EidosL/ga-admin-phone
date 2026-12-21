/* ===================================================================
 * app.js — 应用入口
 * 主题切换 / SW 注册 / 离线横幅 / 底部导航 / 顶栏 setHeader / 路由表。
 * 页面模块位于 ../pages/*.js，尚未实现的页面由 router 的
 * errorHtml 占位（动态 import 失败 → 友好错误 + 重试按钮）。
 * =================================================================== */
import { icon } from './core/icons.js';
import { navigate, parseRoute, Router } from './core/router.js';
import { escapeHtml } from './core/ui.js';
import { getTheme, applyTheme, toggleTheme } from './core/theme.js';

const ROOT_TABS = new Set(['/chat', '/overview', '/files', '/more']);

/* P0-2: 当前 Router 实例的模块级引用（defaultHeader 的返回键需查询应用内导航深度） */
let activeRouter = null;

/* ---------------- 主题（统一经 core/theme.js，键名 THEME_KEY 唯一来源） ---------------- */
function renderThemeBtn() {
  const slot = document.getElementById('header-right');
  if (!slot) return;
  slot.innerHTML =
    '<button type="button" class="icon-btn" id="theme-toggle" aria-label="切换主题">' +
    icon(getTheme() === 'dark' ? 'sun' : 'moon', 20) + '</button>';
  const btn = slot.querySelector('#theme-toggle');
  if (btn) btn.addEventListener('click', () => { toggleTheme(); renderThemeBtn(); });
}
// theme.js 应用主题后（含 settings/more 页的切换）同步顶栏按钮图标
window.addEventListener('ga-theme-change', () => renderThemeBtn());

/* ---------------- 顶栏 setHeader（契约：页面 ctx.setHeader） ---------------- */
function setHeader({ title, subtitle = '', leftHtml = null, rightHtml = null } = {}) {
  const t = document.getElementById('header-title');
  const s = document.getElementById('header-subtitle');
  const l = document.getElementById('header-left');
  const r = document.getElementById('header-right');
  if (t && title != null) t.textContent = title;
  if (s) s.textContent = subtitle || '';
  if (leftHtml !== null && l) l.innerHTML = leftHtml;
  if (rightHtml !== null && r) r.innerHTML = rightHtml;
  else renderThemeBtn(); // 默认右槽 = 主题切换按钮
}

/* 路由默认顶栏：根 Tab 无返回键，子页面显示返回键 */
function defaultHeader(route, def) {
  const isRoot = ROOT_TABS.has(route.path);
  setHeader({
    title: def.title || 'GA Admin',
    subtitle: '',
    leftHtml: isRoot
      ? ''
      : '<button type="button" class="icon-btn" id="hdr-back" aria-label="返回">' +
        icon('chevron-left', 22) + '</button>',
    rightHtml: null,
  });
  const back = document.getElementById('hdr-back');
  if (back) back.addEventListener('click', () => {
    // P0-2: PWA Standalone 冷启动深链没有应用内历史，history.back() 会退到 about:blank。
    // 无应用内导航深度时改走应用内安全回退跳转。
    if (activeRouter && activeRouter.canGoBackInApp()) {
      history.back();
      return;
    }
    const p = parseRoute().path;
    const fallback =
      p.startsWith('/ops/') ? '/ops' : // /ops/* → /ops
      p === '/ops' ? '/more' :         // /ops → /more
      p === '/more' ? '/chat' :        // 最终兜底
      '/more';                         // 其余子页 → /more
    navigate(fallback, { replace: true });
  });
}

/* ---------------- 离线横幅 ---------------- */
function initOffline() {
  const banner = document.getElementById('offline-banner');
  if (!banner) return;
  const update = () => banner.classList.toggle('show', !navigator.onLine);
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

/* ---------------- 底部导航 ---------------- */
function initNav() {
  document.querySelectorAll('#bottom-nav .nav-ic[data-icon]').forEach((el) => {
    el.innerHTML = icon(el.dataset.icon, 22);
  });
  document.querySelectorAll('#bottom-nav .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });
}
function setActiveTab(path) {
  const tab =
    path === '/chat' ? '/chat' :
    path === '/overview' ? '/overview' :
    path === '/files' ? '/files' :
    (path === '/ops' || path.startsWith('/ops/')) ? '/ops' :
    '/more';
  document.querySelectorAll('#bottom-nav .nav-item').forEach((b) => {
    const on = b.dataset.route === tab;
    b.classList.toggle('active', on);
    // R16-B P1-3: 底部导航当前页语义（aria-current="page"，读屏播报）
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}

/* ---------------- 路由表（16 个完整功能页 + /ops 别名） ----------------
 * load 返回的模块须导出 render(container, ctx)。 */
const routes = [
  { path: '/chat', title: '对话', load: () => import('./pages/chat.js') },
  { path: '/overview', title: '总览', load: () => import('./pages/overview.js') },
  { path: '/ops', title: '服务', load: () => import('./pages/services.js') },
  { path: '/ops/services', title: '服务', load: () => import('./pages/services.js') },
  { path: '/ops/logs', title: '日志', load: () => import('./pages/logs.js') },
  { path: '/ops/goals', title: '目标', load: () => import('./pages/goals.js') },
  { path: '/ops/tasks', title: '任务', load: () => import('./pages/tasks.js') },
  { path: '/usage', title: '用量', load: () => import('./pages/usage.js') },
  { path: '/files', title: '文件', load: () => import('./pages/files.js') },
  { path: '/models', title: '模型', load: () => import('./pages/models.js') },
  { path: '/keychain', title: '密钥库', load: () => import('./pages/keychain.js') },
  { path: '/channels', title: '通道', load: () => import('./pages/channels.js') },
  { path: '/memory', title: '记忆', load: () => import('./pages/memory.js') },
  { path: '/more', title: '更多', load: () => import('./pages/more.js') },
  { path: '/plugins', title: '插件', load: () => import('./pages/plugins.js') },
  { path: '/updates', title: '更新', load: () => import('./pages/updates.js') },
  { path: '/settings', title: '设置', load: () => import('./pages/settings.js') },
];

/* ---------------- Service Worker 注册 + 更新提示 ---------------- */
function initSW() {
  if (!('serviceWorker' in navigator)) return;

  // 新 worker 激活并接管 → 刷新页面加载新版本（首次安装 clients.claim() 不触发刷新）
  let hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  // "发现新版本"横幅：固定在底部导航上方，点"刷新"→ SKIP_WAITING
  const showUpdateBanner = (worker) => {
    if (!worker || document.querySelector('.sw-update-banner')) return;
    const banner = document.createElement('div');
    // R16-B P2-1: 样式全部移入 app.css .sw-update-banner（主题变量，暗/亮双主题均可读）
    banner.className = 'sw-update-banner';
    const text = document.createElement('span');
    text.textContent = '发现新版本，点击刷新';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.textContent = '刷新';
    btn.addEventListener('click', () => {
      try { worker.postMessage({ type: 'SKIP_WAITING' }); } catch (e) { /* ignore */ }
    });
    banner.appendChild(text);
    banner.appendChild(btn);
    document.body.appendChild(banner);
  };

  const register = () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then((reg) => {
        console.info('[sw] 已注册 scope:', reg.scope);
        // 注册时已存在 waiting worker（且当前页有 controller）→ 直接提示
        if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner(reg.waiting);
        // 发现新 worker → 进入 installed 且已有 controller 时提示更新
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              showUpdateBanner(nw);
            }
          });
        });
      })
      .catch((err) => console.warn('[sw] 注册失败:', err));
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
}

/* ---------------- PWA 安装提示拦截 ----------------
 * more.js 的"安装应用"卡片消费 window.__gaDeferredInstallPrompt */
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__gaDeferredInstallPrompt = e;
  try { window.dispatchEvent(new CustomEvent('ga-install-available')); } catch (err) { /* ignore */ }
});

/* ---------------- 软键盘视口适配（R3-P1-4 / R12-P1-3 重构） ----------------
 * R12-P1-3：Android Chrome interactive-widget=resizes-content 下，旧逻辑用
 * window.innerHeight 做基准会被地址栏收起/横竖屏旋转污染，导致键盘检测失效。
 * 现维护初始基准高度 baseHeight + 宽度守卫 lastWidth，仅在"聚焦可编辑元素且
 * 可视高度 < 基准 78%"时判定键盘开启，并同步 dataset.kbOpen = '1'/'0'。 */
function setupKeyboardViewport() {
  let baseHeight = Math.max(window.innerHeight, window.visualViewport ? window.visualViewport.height : 0);
  let lastWidth = window.innerWidth;

  const isEditableActive = () => {
    const active = document.activeElement;
    return !!(active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable));
  };

  const detectKb = () => {
    const v = window.visualViewport;
    const curH = v ? v.height : window.innerHeight;
    // 屏幕宽度变化（横竖屏旋转等）→ 重置基准高度与宽度守卫
    if (Math.abs(window.innerWidth - lastWidth) > 40) {
      lastWidth = window.innerWidth;
      baseHeight = Math.max(window.innerHeight, v ? v.height : 0);
    }
    // 未聚焦输入框且当前可视高度大于基准（如地址栏收起）→ 同步抬升基准
    if (!isEditableActive() && curH > baseHeight) {
      baseHeight = curH;
    }
    const kbOpen = isEditableActive() && baseHeight > 0 && curH < baseHeight * 0.78;
    document.documentElement.dataset.kbOpen = kbOpen ? '1' : '0';
  };

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', detectKb);
  }
  window.addEventListener('resize', detectKb);
  window.addEventListener('orientationchange', () => {
    // 旋转完成后重置基准再检测，避免过渡期误判
    setTimeout(() => {
      lastWidth = window.innerWidth;
      const v = window.visualViewport;
      baseHeight = Math.max(window.innerHeight, v ? v.height : 0);
      detectKb();
    }, 150);
  });

  // focusin → 延时滚动输入框到视口中央，避免被键盘遮挡；并触发键盘检测
  document.addEventListener('focusin', (e) => {
    if (e.target && e.target.matches && e.target.matches('input, textarea, select')) {
      setTimeout(() => {
        try {
          e.target.scrollIntoView({ block: 'center', behavior: 'smooth' });
        } catch (_) { /* 静默 */ }
      }, 120);
    }
    setTimeout(detectKb, 0);
    setTimeout(detectKb, 350); // 键盘动画结束后复检
  });
  // focusout → 收起键盘后及时恢复底部导航栏
  document.addEventListener('focusout', () => {
    setTimeout(detectKb, 0);
    setTimeout(detectKb, 350);
  });

  detectKb();
}

/* ---------------- 启动 ---------------- */
function boot() {
  initNav();
  initOffline();
  renderThemeBtn();
  setupKeyboardViewport();

  const outlet = document.getElementById('app-main');
  activeRouter = new Router({
    routes,
    outlet,
    defaultPath: '/chat',
    setHeader,
    onNavigate: (route, def) => {
      setActiveTab(route.path);
      defaultHeader(route, def);
    },
  });

  initSW();
  activeRouter.start();

  // 调试/联调入口：控制台可直接 gaAdmin.navigate('/ops/logs')
  window.gaAdmin = { navigate, parseRoute, router: activeRouter, setHeader };
}

boot();