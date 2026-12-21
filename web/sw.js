/* GA Admin Mobile — Service Worker
 * 策略：
 *  - App Shell 预缓存（ga-mobile-pwa-r33）
 *  - /api/*、/auth/* 与 /healthz：强制 Network-Only，直接 return，绝不拦截（SSE 流安全）
 *  - 导航请求：Network-First，离线回退缓存的 index.html
 *  - 其他同源 GET 静态资源：白名单后缀 Cache-First + 后台补缓存（no-store/private 不写入）
 * 更新流程：新 SW installed 后保持 waiting（不自动接管）；页面检测到
 *   waiting worker 后展示"发现新版本"横幅，用户点击刷新 →
 *   postMessage({type:'SKIP_WAITING'}) → 激活并 claim → controllerchange → 页面 reload。
 */
'use strict';

const CACHE_VERSION = 'ga-mobile-pwa-r40'; // R40: 修复切换会话/看 Conductor subagent 时无流式输出——selectSession/onResumeSync 以 /api/chat/state running（+会话列表）判定运行中并 openStream，重放本轮已产出后继续实时流；R39: ... // R39: 修复发送消息消失——client_user_id 固定 'mobile-pwa' 导致上游按 id 覆盖旧 user 消息，改为每条消息唯一 clientId；R38: 修复聊天模型切换——loadState/refreshState 按会话请求 /api/chat/state/{sid}，selectSession 同步 state，按 l.index 匹配 active，切换模型保留 reasoning_effort；R37: 下载按钮优先走 APK v9 原生保存桥

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/styles/app.css',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/src/app.js',
  '/src/theme-boot.js',
  '/src/core/api.js',
  '/src/core/icons.js',
  '/src/core/router.js',
  '/src/core/theme.js',
  '/src/core/ui.js',
  '/src/pages/channels.js',
  '/src/pages/chat.js',
  '/src/pages/files.js',
  '/src/pages/goals.js',
  '/src/pages/keychain.js',
  '/src/pages/logs.js',
  '/src/pages/memory.js',
  '/src/pages/models.js',
  '/src/pages/more.js',
  '/src/pages/overview.js',
  '/src/pages/plugins.js',
  '/src/pages/services.js',
  '/src/pages/settings.js',
  '/src/pages/tasks.js',
  '/src/pages/updates.js',
  '/src/pages/usage.js'
];

self.addEventListener('install', (event) => {
  // 不再自动 skipWaiting：新 worker 保持 waiting，
  // 等页面用户点击"发现新版本"横幅后通过 SKIP_WAITING 消息主动接管。
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
  );
});

// 页面主动触发：用户点击更新横幅 → 立即激活新 worker
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;

  // 仅处理同源 GET；其余（POST/PUT/DELETE 等写操作）一律放行
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  const path = url.pathname;

  // ===== 硬性要求：/api/、/auth/ 与 /healthz 直接 return（Network-Only）=====
  // 绝不 respondWith，绝不缓存 —— 保证 SSE 流式响应与实时接口零干扰
  if (path.startsWith('/api/') || path.startsWith('/auth/') || path === '/healthz' || path.startsWith('/healthz')) {
    return;
  }

  // 导航请求：Network-First，失败回退缓存的 index.html（支持 #/ 路由离线打开）
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          // 仅当响应可缓存时写入：ok + basic + Cache-Control 不含 no-store
          const cc = (resp && resp.headers.get('Cache-Control')) || '';
          if (resp && resp.ok && resp.type === 'basic' && !/no-store/i.test(cc)) {
            const copy = resp.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match('/index.html').then((r) => r || caches.match('/')))
    );
    return;
  }

  // 静态资源：仅拦截白名单后缀（或根路径），其余一律不拦截不缓存
  const STATIC_EXT = ['.html', '.js', '.mjs', '.css', '.png', '.svg', '.ico', '.webmanifest', '.json', '.woff2', '.woff'];
  const isStatic = path === '/' || STATIC_EXT.some((ext) => path.toLowerCase().endsWith(ext));
  if (!isStatic) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((resp) => {
        // 仅当响应可缓存时写入：ok + basic + Cache-Control 不含 no-store/private
        const cc = (resp && resp.headers.get('Cache-Control')) || '';
        if (resp && resp.ok && resp.type === 'basic' && !/no-store|private/i.test(cc)) {
          const copy = resp.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return resp;
      });
    })
  );
});