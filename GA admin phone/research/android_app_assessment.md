---
type: research
status: done
tags: [android, capacitor, pwa, assessment, ga-admin-phone]
description: "PWA→完整 Android APP 路线与工作量评估（2026-12-17，只读）：首选 Capacitor 远程壳 1–3 人日，原生重写 25–50 人日不划算"
---
# 「PWA → 完整 Android APP」难度与工作量评估（只读评估，2026-12-17）

评估对象：`temp/projects/ga-admin-mobile-pwa`（R22 基线，只读检查，未改动任何代码/服务）。

---

## 0. 一句话结论

- 现在这个 PWA 已经是「可安装、standalone、全屏、带离线壳」的成熟形态，**缺的只是"一个 APK 文件"这种分发外形**；后端无论怎么打包都仍然必须在线（Python 反代跑在有 ga-admin 的那台电脑上）。
- 最划算：**继续用现有 PWA**（成本 0）。若一定要 APK：**Capacitor 远程加载壳（server.url 指向现有 Funnel 地址）**，约 **1–3 人日**（其中约一半是首次装 Android 构建工具链），**服务端零改动**。
- 不建议：把 web 资源打进 APK 本地加载（前端/后端同源设计会被破坏，要改服务端 CORS/Cookie/CSP）、原生重写（25–50 人日，维护 ×2）、Tauri mobile（同等前置条件但更不稳）。

---

## 1. 现状实测（均来自本次实际读文件）

### 1.1 前端技术栈与规模

| 项 | 实测 |
|---|---|
| 技术栈 | **零框架、零构建**：原生 ES Modules + 手写 CSS；`index.html` 直接 `<link rel="stylesheet" href="/styles/app.css">` + `<script src="/src/theme-boot.js">`，`app.js` 用 `import()` 按路由懒加载页面。无 `package.json`、无 `node_modules`、无 bundler。 |
| 构建方式 | **无构建步骤**。`server/app.py` 直接作为静态服务器托管 `web/`（`catch_all` → `_resolve_static`），改完文件刷新即生效。 |
| 文件数 | `web/` 下 30 个文件（JS 24 + CSS 1 + HTML 1 + manifest 1 + 3 个 PNG 图标）。 |
| 总行数 | **11,432 行** = JS 8,764（含 `sw.js` 133）+ CSS 2,544 + HTML 68 + manifest 56。 |
| 最大单文件 | `src/pages/chat.js` **2,781 行 / 120 KB**（聊天页自己实现流式渲染、附件预览、草稿、导出等）。其余页面 135–430 行；`core/ui.js` 613 行、`core/api.js` 445 行、`app.js` 289 行、`core/router.js` 190 行。 |
| 页面数 | 16 个页面模块：chat / overview / services / logs / goals / tasks / files / models / channels / keychain / usage / memory / settings / more / plugins / updates。 |
| 后端 | `server/app.py` **1,977 行** FastAPI 反代宿主：监听 `0.0.0.0:51775`，把 `/api/*` 反代到上游 `http://127.0.0.1:51772`（ga-admin.exe），同时托管 `web/` 静态资源。 |
| 测试 | `tests/e2e_mobile.py`（140 KB，Playwright 手机视口 17 项语义门禁）、`test_proxy.py`（71 KB）、`test_proxy_server.py`（12 KB）；README 记录共 104 项单测。 |

### 1.2 用到的浏览器能力（全量 grep 结果）

| 能力 | 是否使用 | 证据 |
|---|---|---|
| Service Worker | **是** | `web/sw.js` 133 行：`/api/`、`/auth/`、`/healthz` 强制 Network-Only；导航 Network-First 回退缓存 `index.html`；静态后缀 Cache-First；版本化缓存 + `SKIP_WAITING`。`app.js` 注册并监听 `controllerchange` 自动刷新。 |
| SSE 流式 | **是（核心）** | `core/api.js` 的 `openSSE()`：优先 `fetch` + `response.body.getReader()`（可带 `X-Mobile-Token` 头），失败回退 `EventSource`。用于：① 聊天流 `GET /api/chat/stream/{sessionId}`；② 实时日志 `GET /api/logs/{service}/stream`。 |
| WebSocket | **前端零使用**（grep 无 `WebSocket`）。服务端 `app.py` 有 `/api/{path:path}` WS 代理（带 Origin/Host 校验、8 MB 帧上限），目前是备用通道。 |
| 推送/通知 | **无**（无 `Notification` / `PushManager` / `serviceWorker.pushManager`）。 |
| 文件上传 | **是，但是「假上传」**：`chat.js` 两个 `<input type="file">`（一个通用、一个 `accept="image/*" multiple`），用 `FileReader.readAsDataURL()` 读成 dataURL，**随聊天消息 JSON 的 `files` 字段发送**（非 multipart）。受 `MAX_ATTACHMENTS` / `MAX_ATTACH_BYTES` 常量限制。 |
| 文件下载/导出 | **是**：`<a href="/api/files/download?path=...">` 做文件下载/图片预览；聊天导出用 `Blob` + `URL.createObjectURL` + `a.download`。 |
| 相机/麦克风 | **无** `getUserMedia` / `MediaRecorder` / `<audio>` / `<video>` / `AudioContext`。取图只走系统文件选择器（`accept="image/*"`）。 |
| 本地存储 | `localStorage`：移动端 token（`ga_mobile_token`）、主题（`ga-mobile-theme`）、聊天草稿（`ga_chat_draft_*` 等）、隐藏项目列表；`caches` 仅用于 SW 静态缓存。无 IndexedDB。 |
| 剪贴板 | **是**：`navigator.clipboard`（`ui.js` / `chat.js` / `keychain.js`，要求安全上下文，当前 HTTPS 满足）。 |
| 其他 | 无 `navigator.share`、无 `vibrate`、无页面内 `camera`。 |

### 1.3 manifest / PWA 安装配置（`web/manifest.webmanifest` + `index.html`）

- `name: "GA Admin Mobile"`、`short_name: "GA Admin"`、`start_url: "/#/chat"`、`scope: "/"`、`id: "/"`、`display: "standalone"`、`orientation: "portrait"`、`theme_color/background_color: #0b0e14`、`lang: zh-CN`。
- 图标：192（any）、512（any）、512（maskable）三个 PNG，齐全。
- **shortcuts** 已配置（Logs / Goals 等快捷方式）。
- `index.html`：`viewport-fit=cover` + `interactive-widget=resizes-content`、`apple-mobile-web-app-*` 标签、`mobile-web-app-capable`、`theme-color`。
- `app.js` 监听 `beforeinstallprompt`，`more.js` 有「安装到主屏幕 (PWA)」卡片（浏览器触发过安装提示后出现）。
- 结论：**PWA 安装条件完全达标**，Chrome「添加到主屏幕」即得到无地址栏的独立窗口 App。

### 1.4 后端接口形态与鉴权（`server/app.py`）

- **纯 REST + SSE**（60+ 个 `/api/*` 路径，从前端 `apiFetch` / `openSSE` 实扫得出），经 `app.py` 统一透明反代到 `127.0.0.1:51772`；另有 `GET/POST /api/mobile-fs/read|write` 本地文件接口、`/healthz`、`/manifest.webmanifest`、`/sw.js` 和 catch-all 静态兜底。
- **两层鉴权**：
  1. 移动端口令门（`GA_MOBILE_TOKEN`，读自 `server/.mobile_token`，19 字节）：中间件 `auth_gate` 对 `/api/*` 校验 **`X-Mobile-Token` 头 / `ga_mobile_token` Cookie / `?mobile_token=` 查询参数** 三选一；`POST /api/mobile-auth/login` 成功下发 `HttpOnly; SameSite=Lax; Secure(https 时)` Cookie（`max_age=7 天`）；前端同时把 token 存 `localStorage` 并在 `apiFetch` 里加头。
  2. 上游 ga-admin 自身的密码保护（如果开了）：`POST /api/auth/login` 拿会话 Cookie，前端 `apiFetch` 用 `credentials: 'same-origin'` 自动携带。
- **强同源设计**：`app.py` **没有任何 CORS 头**（全文件 `access-control` 命中 0 次）；响应带严格安全头 `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'`、`X-Frame-Options: DENY`、`Referrer-Policy: same-origin`。
- 安全基线：请求体上限 32 MB、WS 帧上限 8 MB、登录失败限流、受信代理校验、`_resolve_static` 拒绝任何以 `.` 开头的路径段（**注意：这会影响 TWA 的 `/.well-known/assetlinks.json`，见 §2-C2**）。
- 当前链路：本机 `51775` → Tailscale Funnel 固定域名 `https://vorhandenheit.tail90036b.ts.net/`（HTTPS 源，PWA 可安装、可下 Secure Cookie）。

---

## 2. 路线对比

> 人日按「熟悉 Web/Android 的一名开发者」估；如果全程由本机 AI 代理干活，实际耗时还取决于工具链下载与真机测试次数。
> **共同事实：所有路线都离不开「电脑端 51775 服务在线 + ga-admin 在跑」。APP 化只换外壳，不带来离线可用或脱离电脑。**

### 路线 A：WebView 套壳（复用全部 PWA 代码）

#### A1. Capacitor + 远程加载（`server.url` 指向现有 Funnel 地址）— 推荐中的 APK 方案

做法：新建 Capacitor 壳工程 → `npx cap add android` → `capacitor.config` 里配 `server.url: "https://vorhandenheit.tail90036b.ts.net/"`（`cleartext: false`）→ 配图标/应用名/包名 → 打包 APK。WebView 直接打开现有远程源，**与 Chrome 里打开完全同源**。

| 维度 | 评估 |
|---|---|
| 前端代码改动 | **≈0**（可能加 5–15 行处理 Android 返回键：hash 路由下 `@capacitor/app` 的 `backButton` 监听 `history.back()`）。CSS 已有 `viewport-fit=cover` 安全区适配。 |
| 服务端改动 | **0**。源、Cookie、CSP、Token 头全部原样工作；Cookie 存在 WebView 自己的 CookieManager 里，登录后 7 天有效。 |
| 登录/网络链路变化 | **完全不变**：同一 HTTPS origin、同一个 `.mobile_token`、同一个 Funnel；只是把「Chrome 容器」换成「自己 APK 的 WebView 容器」。WebView 版随手机 Android System WebView 走（Chromium 内核，SSE 的 fetch 流 + ReadableStream、localStorage、clipboard、Service Worker 都支持——**需真机实测确认**）。 |
| 需要验证的风险点（未实证） | ① `<input type="file">` 文件选择（Capacitor 的 `BridgeWebChromeClient` 实现了 `onShowFileChooser`，预期可用）；② 下载链接 `href="/api/files/download"` 在 `target="_blank"` 下可能被 Capacitor 交给系统浏览器打开——需实测，若不行改成 JS fetch + blob 下载（小改）；③ 硬件返回键行为。 |
| 工作量 | **1.5–3 人日**：首次装工具链（JDK 17 + Android cmdline-tools/SDK/platform/build-tools，约 2 GB，0.5–1 天）→ 建工程出 debug APK（0.2–0.5 天）→ 真机全链路测试（登录、聊天 SSE 流、日志流、发图片/附件、预览、下载、复制、返回键、软键盘、横竖屏，0.5–1 天）→ 签名 release + 复测（0.3–0.5 天）。有经验/环境已就绪的人 **1 天**可装到手机。 |
| 后续维护 | **近乎 0**：远程 URL 模式，服务器更新前端即时生效，不用重打包；只有改壳（图标/权限）才重新构建。 |
| 优点 | 代码复用 100%；服务端零改动；可逆（删掉壳工程无损失）；日后需要原生能力（推送、文件系统、生物识别）可加 Capacitor 插件。 |
| 缺点 | 仍然依赖网络与电脑在线；本质是「带图标和 WebView 的浏览器窗口」；首次要有 Android 构建环境。 |

#### A2. Capacitor + 把 `web/` 打进 APK 本地加载（`https://localhost` / `capacitor://localhost`）

- 因为 `app.py` **没有 CORS 头**、CSP `connect-src 'self'`、Cookie `SameSite=Lax`，本地 origin 去调远程 `/api` 会**全线被浏览器拦**。要改：加 CORS 白名单与 `Access-Control-Allow-Credentials/Headers`、CSP `connect-src` 放开远程 origin、cookie `SameSite=None; Secure`、WS origin 白名单、`_resolve_static` 与静态域规则微调，并回归 104 项单测。
- 收益几乎为零：离线只能打开空壳（数据全在后端）。
- 工作量 **2–4 人日** 且要动已稳定且高测试覆盖的服务端。**不推荐。**

#### A3. Tauri v2 mobile

- 本机有 `rustc/cargo`（`C:\Users\LEE\.cargo\bin`），但 Tauri Android 同样要装 JDK + Android SDK + NDK，且其移动端 WebView 资产加载同样碰上 A2 的 CORS/CSP 问题（或走远程 URL）。
- 工作量 **2–5 人日**，工具链与插件生态比 Capacitor 更容易踩坑。**不推荐**（除非已有的 Rust/Tauri 长期规划要一并走，见记忆中的 Rust/Tauri 主题）。

### 路线 B：原生重写（Kotlin / Flutter）

要重做：16 个页面、8,764 行 JS 的交互（含 2,781 行聊天页的流式渲染/markdown/附件/草稿/导出）、60+ 个 API 端点对接、2 条 SSE 流、文件浏览/预览/下载、60+ 图标、两套主题与 44px 触控规范、以及等价于 104 项单测 + 17 项 E2E 门禁的验证。

| 方案 | 估算 | 备注 |
|---|---|---|
| Flutter | **25–40 人日** 到功能对齐 | 单一代码库；SSE/markdown/文件预览都要找或写包；仍需处理登录 Cookie/Token 两套。 |
| Kotlin + Compose | **30–50 人日** 到功能对齐 | 最"原生"，但工作量最大。 |
| 长期成本 | 桌面 ga-admin 每加一个接口/页面，**要改两处前端** | 现有的「独立反代 + 一个 Web 前端」正是因为上游接口在演进。 |
| 收益 | 能在无后端时展示空状态；可拿到真正的后台推送等原生能力 | 对一个只有自己在用的本机管理后台，收益极低。 |

**不建议**（除非未来要做多用户正式产品）。

### 路线 C：保持 PWA / 轻量增强

#### C1. 现状 PWA（0 人日）

- manifest、图标、shortcuts、SW 离线壳、安装卡片、44px 触控、安全区适配、17 项 E2E 都已做好；README 与 `TAILSCALE_ANDROID_SETUP.md` 的第 4 节已写了从 Chrome「安装应用」的完整步骤。
- 用户能得到的已经是：桌面独立图标、无地址栏、全屏、独立任务栈、离线壳。
- 局限：不是 `.apk` 文件（不能发给别人装）；依赖 Chrome 的安装流程；启动器/应用列表里显示为 Chrome 托管的 WebAPK 而非独立包；需要手机上有 Chrome（国产 ROM 上部分系统会接管浏览器）。
- **唯一前置**：一个**固定的 HTTPS origin**。当前用 Tailscale Funnel 固定域名可满足；注意 Quick Tunnel 每次换域名会让已安装 PWA 的 origin 失效（`project_memory.md` 已记录）。

#### C2. TWA（Trusted Web Activity，Bubblewrap / PWABuilder）— 「要一个真 APK」的轻量方案

- 原理：APK 只是壳，用手机上的 Chrome 引擎渲染现有站点，全屏无地址栏，更像"真 App"；体积小。
- 额外前置：① 源站必须能返回 **`https://<origin>/.well-known/assetlinks.json`**（含签名证书 SHA-256 指纹）——**当前 `app.py` 的 `_resolve_static` 明确拒绝任何以 `.` 开头的路径段，必须新增一个路由/静态豁免（约 10 行）**，并且要重新跑单测确认没破坏路径穿越防护；② 同样要 JDK + Android SDK 来跑 Bubblewrap；③ 依赖手机 Chrome 的版本与存在性（TWA 要求 Chrome 72+，国产 ROM 没有 Chrome 时不可用）；④ 签名指纹变更要同步更新 assetlinks.json。
- 工作量 **1–2 人日**（含环境）。
- 与 A1 对比：TWA 更"轻"，但**要动服务端**、依赖 Chrome；A1 完全不碰服务端、可控性更强、以后能上插件。**二选一选 A1。**

---

## 3. 推荐

| 你的真实诉求 | 选哪条 | 工作量 |
|---|---|---|
| 手机上有个独立图标、全屏用起来像 App | **C1 现状 PWA**（Chrome 菜单 →「安装应用」，或 App 内「更多」页安装卡片） | **0** |
| 必须要一个 `.apk` 文件（能传给别人装 / 不想让 Chrome 托管 / 想要包名与版本号） | **A1 Capacitor 远程加载壳** | **1–3 人日**，服务端零改动 |
| 想以后加原生后台推送/生物识别等 | A1 起步，按需加 Capacitor 插件 | 按插件另算 |
| 想摆脱对电脑在线的依赖 | 没有任何路线能做到——必须先改架构（后端上云/本地推理），成本另论 | — |

---

## 4. 做 APK 的前置条件（本机实测状态）

| 前置 | 当前状态（本次实测） | 怎么补 |
|---|---|---|
| Node / npm | ✅ 已装：`C:\Program Files\nodejs\node.EXE`、`npm.CMD`、`npx.CMD` | 直接可用（Capacitor CLI 走 npx） |
| JDK 17（Capacitor / Gradle 要求） | ❌ `java` / `javac` 不在 PATH，`keytool` 也没有 | 装 Temurin JDK 17（或 Android Studio 自带 JBR），设 `JAVA_HOME` |
| Android SDK | ❌ `ANDROID_HOME/ANDROID_SDK_ROOT` 未设；`C:\Users\LEE\AppData\Local\Android\Sdk`、`C:\Android` 不存在；`adb/sdkmanager/gradle` 均不在 PATH；无 Android Studio | 装 Command-line Tools，`sdkmanager "platform-tools" "platforms;android-3x" "build-tools;3x.x"`，接受 licenses；约 2 GB（国内下载可能需镜像） |
| Rust | ✅ `rustc/cargo` 在 `C:\Users\LEE\.cargo\bin`（Tauri 用；Capacitor 不需要） | — |
| 签名 | 未有 keystore | `keytool -genkeypair -keystore ga-admin.keystore -alias ga-admin ...`；自用侧载 **debug 签名也能装**；要长期升级同一 App 需固定 release keystore 并妥善保存密码。注意：密钥文件只引用不读/不移（遵循项目规则）。 |
| 手机端 | 安装 APK 需开启「允许安装未知应用」；用 `adb install` 还需开发者模式 + USB 调试（一次性）。 | 或用 PWA 安装路径则不需要任何开发者设置 |
| 分发 | 只自用：直接拷 APK / adb 侧载；要给少数人：同一签名的 APK 发文件；上架 Google Play 需 $25 开发者账号 + 审核 + 发布 AAB（对本项目过重，不推荐）。 | — |
| 服务端 | 已就绪：51775 + Tailscale Funnel HTTPS 固定域名 + `.mobile_token` 口令门；做 A1 不需要改 | — |

---

## 5. 未查证/不确定处（诚实标注）

1. Capacitor 当前主版本（7.x）与 Android/Gradle 对 JDK 版本的具体要求未在本次离线核查（按 JDK 17 准备最稳；7.x 亦支持 21）。
2. Capacitor 远程 URL 模式下：`<input type="file">` 的 WebView 选择器、`target="_blank"` 的 `/api/files/download` 下载跳转、硬件返回键，三项**均未在真机上实证**，已列入 A1 的测试清单（预计各是 10–30 分钟的小修）。
3. 手机端 Android System WebView 版本对 fetch-stream SSE 的支持——现代 Chromium 内核支持，但低版本/老旧 ROM 未实测。
4. TWA 能否用 Tailscale Funnel 域名通过 Digital Asset Links 校验未实证（原理上可行：只要 `/.well-known/assetlinks.json` 在该 origin 可达；当前已被服务端路径规则挡住，需要改）。
5. 各人日估算为经验值，不是承诺；首次工具链下载速度与真机调试轮次影响最大。

## 关联
- [[cf_tunnel_vs_zerotier_report|CF Tunnel 实测对比]] — 手机访问通道
- [[tunnel_alternatives_report|穿透替代方案调研]]
