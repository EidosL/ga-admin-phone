/* theme-boot.js — 主题引导：首帧前应用 localStorage 主题，避免闪烁
 * 从 index.html 内联脚本外置，以支持严格 CSP（script-src 'self'）。
 * 注意：必须保持为同步经典脚本（无 ESM/import），保证在首帧渲染前执行。 */
(function () {
  try {
    var t = localStorage.getItem('ga-mobile-theme');
    if (t === 'light' || t === 'dark') {
      document.documentElement.setAttribute('data-theme', t);
      // R12-P2-2: 首帧同步状态栏 theme-color，消除亮色模式启动时闪现深色
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', t === 'light' ? '#f5f7fb' : '#0b0e14');
    }
  } catch (e) { /* private mode */ }
})();