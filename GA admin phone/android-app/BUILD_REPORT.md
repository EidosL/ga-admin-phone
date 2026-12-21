# GA Admin Android APK 构建报告
日期: 2026-12-17
产物: `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\deliverables\GA-Admin-debug.apk` (4,848,252 bytes)
SHA-256: 722423535890fd52a1338d025b73718720f46fa01f530a3b8ff30d28f098fd5f
包名/版本: com.gaagent.gadmin / versionCode 1 / versionName 1.0
SDK: compileSdk/targetSdk 37, minSdk 26, label "GA Admin", launchable activity com.gaagent.gadmin.MainActivity
签名: Android Debug 证书 (v2 签名, apksigner verify: Verifies; SHA-256 0e8d288b...5675)
权限: INTERNET (+DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION)

## 技术路线
Capacitor 9.2.0 远程加载壳：webDir=shell(占位), server.url=https://vorhandenheit.tail90036b.ts.net/, androidScheme=https, allowNavigation 同域。服务端/PWA/Tailscale 零改动。

## 步骤与结果
1. 环境探测：无 JDK/SDK，无代理；网络直连可用。
2. 下载 Temurin JDK 17.0.21.1+2 (github adoptium) + cmdline-tools latest，解压到 android-app\toolchain\。exit 0。
3. sdkmanager 装 platform-tools、platforms/android-37.0、build-tools/37.0.0。exit 0。
   - 注：sdkmanager 新版不支持 --no-metrics，去掉后成功。
4. npm 安装 @capacitor/cli @capacitor/core @capacitor/android (9.2.0)；写 capacitor.config.json；cap add android 生成 android/。exit 0。
5. 写 android\local.properties (sdk.dir)。
6. 生成启动图标（来自 PWA 图标），背景色 #0B0E14。
7. 构建 #1 (gradlew assembleDebug, JDK17)：FAILED — Gradle wrapper 下载 gradle-9.8.2-all.zip 10s 读超时 (github release 慢)。
   修复：从 mirrors.cloud.tencent.com/gradle/gradle-9.8.2-all.zip (264,652,692 bytes, zip 校验通过) 下到 temp\android-toolchain\gradle-9.8.2-all.zip；
   gradle-wrapper.properties: distributionUrl=file\:///E:/AI_Project/GenericAgent/temp/android-toolchain/gradle-9.8.2-all.zip, networkTimeout=60000。
8. 构建 #2 (JDK17)：FAILED — `:capacitor-android:compileDebugJavaWithJavac` 初始化错误「无效的源发行版：21」(Capacitor 9 要求 Java 21)。
   修复：下载 Temurin JDK 21.0.13.1+2 (206MB) 解压到 android-app\toolchain\jdk21\，build_apk.bat 的 JAVA_HOME 改为 JDK21。
9. 构建 #3 (JDK21)：BUILD SUCCESSFUL in 1m 13s, EXITCODE=0 (见 android-app\build.log)。
   注：Gradle 期间自动安装了 Android SDK Build-Tools 36.0.0。
10. 产物校验：aapt2 dump badging 确认包名/label/targetSdk/launchable activity；zip 内 assets/capacitor.config.json 与源配置一致；apksigner verify → Verifies (v2)。

## 复现
`android-app\build_apk.bat` (JAVA_HOME=JDK21, ANDROID_HOME=sdk) → 产出 `android\app\build\outputs\apk\debug\app-debug.apk`。

## 未验证/边界
- 未在真机/模拟器上安装启动（无设备）；APK 为 debug 签名，仅适合自用侧载，不可上架。
- 运行依赖电脑端 51775 服务 + Tailscale Funnel 在线。
- 未做 release 签名/混淆/图标自适应细调。


---

# v2 通用可配置版（2026-12-17）
产物: `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\deliverables\GA-Admin-debug.apk` (4,851,229 bytes)
SHA-256: fea7b7ab1326ac5303a832739c4288a0c84a787d4ef1e0e958682f5eec026762
时间: build.log 显示 `BUILD SUCCESSFUL in 11s` / `EXITCODE=0`（第三次构建，含 MainActivity 改动）；apksigner v2 Verifies；aapt2 badging 正常（com.gaagent.gadmin 1.0, minSdk26, targetSdk37, label GA Admin）。

## 改了什么
1. `android-app/capacitor.config.json`：移除 `server.url` 与旧 allowNavigation 固定域名；新配置 `webDir: "shell"`, `server: { androidScheme: "https" (local origin = https://localhost), cleartext: false, allowNavigation: ["*"] }`。
   - 依据：Capacitor 9 `HostMask.Simple` 把掩码按 `.` 切分，某段为 `*` 时 `Util.matches` 返回 true；`allowNavigation:["*"]` ⇒ `Bridge.isAllowedOrigin()` 对任意 host 为真 ⇒ `BridgeWebViewClient.shouldOverrideUrlLoading → Bridge.launchIntent()` 返回 false，导航留在 WebView 内（非外跳浏览器）。
2. `android-app/shell/index.html`（本地设置页，随 APK 打包进 assets/public）：
   - 输入服务器地址 → 校验必须以 `http://` 或 `https://` 开头且可被 `new URL()` 解析（报错文案分两类）→ 去掉尾部斜杠 → `localStorage["ga_admin_server_url"]` 保存 → `location.href` 立即跳转。
   - 启动时若 localStorage 有保存值且非「返回」场景 → 自动跳转，不显示设置页。
   - 修改入口：在远端页面按系统返回键退回到本地设置页（保存以历史栈中本地页为起点）。识别方式三重：sessionStorage 标记 `ga_admin_redirecting`、navigation type `back_forward`、`pageshow.persisted`；命中任一即显示设置页并预填当前地址、清标记。
   - 再次保存 = 重新设置标记并跳转新地址。
3. `android-app/android/app/src/main/java/com/gaagent/gadmin/MainActivity.java`：覆写 `onBackPressed()`：若 `bridge.getWebView().canGoBack()` 则 `goBack()`，否则 `super.onBackPressed()`（退出）。原因：通读 @capacitor/android 9.2.0 源码（BridgeActivity.java 等）无任何返回键处理、且未装 @capacitor/app 插件，默认返回会直接结束 Activity，无法退回设置页。
4. 执行 `npx cap copy android`（exit 0）：assets/public/{index.html,cordova.js,cordova_plugins.js} 更新，assets/capacitor.config.json 同步。
5. 重新构建：`build_apk.bat`（JDK21 + SDK37）成功，产物从 `android/app/build/outputs/apk/debug/app-debug.apk` 复制覆盖交付路径。
   注意：build_apk.bat 本身不复制 APK，必须手动覆盖根目录文件（第一次构建后已手工复制，这次同样）。

## 验证
- APK 内置 `assets/capacitor.config.json` = 上述配置（无 server.url，allowNavigation ["*"]）。
- APK 内 `assets/public/index.html` 含 `ga_admin_server_url` 逻辑，与 `android-app/shell/index.html` 内容一致（仅文本读取换行归一后相等）。
- classes.dex 含 `canGoBack`/`goBack`；`apksigner.jar`（`java -jar`，.bat 因路径含空格不可用）verify exit 0，v2 签名有效，证书 SHA-256 0e8d288b...5675。
- 壳页脚本用 Node 桩环境跑 8 项行为测试全部通过：空存储显示设置页；ftp 协议/空主机报错不保存；`  https://A.Example.com/  ` → 存为 `https://A.Example.com` 并跳转且设置标记；已保存 + 正常启动 → 直跳；已保存 + back_forward → 显示设置并预填；已保存 + 标记 → 显示设置并清标记；pageshow persisted → 显示设置。
- `node --check` 语法通过。

## 未验证 / 限制
- 未在真机/模拟器安装运行：返回键、localStorage 持久化、远端页面加载均为静态+桩测试结论，待真机确认。
- 校验允许 `http://`，但配置 `cleartext: false`（Android 默认禁明文），实际 http 地址会被 WebView 拦截，建议只用 https；如需支持局域网 http 需把 cleartext 改 true 再重新打包。
- 仍为 debug 签名；包名/versionName 未变（1.0）。


# v3 多电脑 profile hub（2026-12-17）

## 改了什么
1. `shell/index.html`（整页重写为本地 profile hub 首页，仍只通过 `webDir: shell` 打进 APK assets，不含任何写死服务器域名）：
   - 资料列表存 `localStorage["ga_profiles"]`（数组，id/name/url/token/isDefault），支持新增、编辑、删除（两步确认）、设为默认；首次启动会把 v2 遗留的 `ga_admin_server_url` 迁移为默认 profile。
   - 每项显示在线状态徽标：调用原生 `GAHealth.probeAsync(JSON.stringify(urls))`；原生用 4 线程池并发 `GET <url>/healthz`（连接/读取超时各 3 秒、不跟随重定向，要求 HTTP 200 且响应体去空白后含 `"ok":true` 才算 online），完成后经 `evaluateJavascript` 调用页面函数 `window.__gaHealthResult(JSON字符串)` 回传 `{"<url>":"online"|"offline"}`；JS 侧 13000ms 兜底超时（`PROBE_FALLBACK_MS`，大于原生 `CountDownLatch` 等待的 12 秒，避免慢网下先标 offline 又被原生回调改回 online 的闪烁）把仍为 checking 的项标 offline，页面只接受 https:// 地址；
   - 点卡片调用原生 `GAHub.open(url, token||"")`：token 非空时原生先 `CookieManager.setCookie` 写入 `ga_mobile_token`（`HttpOnly; Secure; Path=/; SameSite=Lax`）再 `loadUrl(url+"/")`；token 为空直接加载（依赖已有 Cookie 或服务端未开口令）。
   - `ensureDefault()` 保证至少有一个默认项；启动时列出所有 profile 并探测在线状态，不自动跳转（由用户点卡片进入），仍在远端页面时系统返回键可退回历史。
2. `MainActivity.java`：
   - 新增 `@JavascriptInterface GAHub.open(String url, String token)`：`normalizeHttpsUrl` 只接受 `https://` 且可被 `new URL` 解析的地址（去尾斜杠）；`isSafeToken` 拒绝控制字符/空白/分号（防 Cookie 注入）；用 `post` 切回主线程操作 WebView。
   - 新增 `@JavascriptInterface GAHealth.probeAsync(String urlsJson)`：解析 JSON 数组（最多 32 个、去重、仅 https），`probeControl` 单线程调度 + `probePool` 4 线程并发探测，`CountDownLatch.await(12s)` 后统一把结果 JSON 字符串经 `evaluateJavascript` 调 `window.__gaHealthResult(s)` 回传；`probeOne` 用 `HttpURLConnection` GET `<url>/healthz`，超时 3 秒、不跟随重定向、最多读 64KB，要求 code==200 且去空白后包含 `"ok":true`。
   - 新增悬浮按钮 `switchButton`（`Button`「⇄ 切换电脑」，蓝底白字圆角，加到 `android.R.id.content` 的 FrameLayout，Bottom|End 16dp + systemBars insets）：当 WebView 当前 URL 为 null/空或以 `https://localhost` 开头时 GONE，否则 VISIBLE；点击直接 `wv.loadUrl("https://localhost/index.html")` 回本地 hub 页；`onResume/onPause` 启停 700ms 的 `uiTicker` 轮询 URL 更新按钮可见性，`onDestroy` 移除回调并 shutdown 探测线程池。
   - 保留 v2 的 `onBackPressed` 逻辑（`canGoBack()` 则 `goBack()`，否则退出）。
3. `npx cap copy android` exit 0：`android/app/src/main/assets/public/index.html` 更新为 19349 字节（含 hub 标记）。
4. `build_apk.bat`：**第一次编译失败**（`MainActivity` 的 `onResume/onPause/onDestroy` 为 `protected`，`BridgeActivity` 中为 `public`，3 个编译错误）；将三个方法改为 `public` 后重跑，`BUILD SUCCESSFUL in 13s`，`EXITCODE=0`。
5. 复制 `android/app/build/outputs/apk/debug/app-debug.apk` 覆盖 `GA admin phone/deliverables/GA-Admin-debug.apk`。

## 验证（均本轮实测）
- 交付 APK（修正后重打包，2026-12-17 17:38）：4,864,121 字节，mtime 2026-12-17 17:38:47；SHA-256 `176cf622a4143288bd4a78e8f4cc723e8cd155a08543e5979573544810b3dd6e`，与 gradle 输出 APK 一致。（上一版 4,864,120 字节 / `2f55398a...fe81c` 已被覆盖。）
- 修正轮变更：`shell/index.html` 的 `PROBE_FALLBACK_MS` 8000→13000；`MainActivity.java` L334 注释笔误修正（仅注释，逻辑未动）；已 `npx cap copy android`（assets/public/index.html 19350 字节，与 shell 逐字节一致）并重新 `build_apk.bat`（BUILD SUCCESSFUL in 12s, EXITCODE=0）。
- 解包检查：`assets/public/index.html` 19350 字节（源 shell 文件，与源一致；修正 `PROBE_FALLBACK_MS` 前为 19349），含 `var PROBE_FALLBACK_MS = 13000;`（不含 8000 旧值），含 `ga_profiles`/`GAHub.open`/`GAHealth.probeAsync`/`__gaHealthResult`/`ga_admin_server_url`；assets 全部 7 个文件内 grep 真实域名（`vorhandenheit`/`tail90036b`）== 0 命中。
- multidex 中 `classes6.dex`（非 `classes.dex`）含字符串 `GAHub`、`GAHealth`、`probeAsync`、`__gaHealthResult`、`ga_mobile_token`。
- 签名：`apksigner.jar verify --print-certs` exit 0，V2 签名，证书 SHA-256 `0e8d288b...5675`。
- 修正轮复测：`node --check` 通过；本地 /healthz 200 与公网 Funnel /healthz 200（body 同为 build r25b），`tailscale funnel status` Funnel on → 127.0.0.1:51775，服务未重启。
- 脚本语法：`node --check` 提取内联 JS 通过；Java 花括号/圆括号配平（67/67，230/230）。
- 服务未重启：`http://127.0.0.1:51775/healthz` 200，`{"ok":true,"proxy":"ga-admin-mobile-pwa","version":"1.0.0","build":"r25b","auth_enabled":true,"upstream_ok":true}`；公网 `https://vorhandenheit.tail90036b.ts.net/healthz` 200 同 body；`tailscale funnel status` 显示 Funnel on 指向 127.0.0.1:51775。
- 未改动 `ga-admin-mobile-pwa` 源码、`.mobile_token`、Funnel。

## 未验证 / 限制
- 未在真机/模拟器安装运行：`@JavascriptInterface` 桥、悬浮按钮点击回首页、Cookie 写入后 WebView 是否被服务端放行、在线探测线程在低网速下的表现均为静态检查 + 编译期结论，待真机确认。
- 悬浮按钮完全由原生实现，不依赖远端页面 JS；但按钮叠在 WebView 之上，可能遮挡远端页面右下角内容。
- token 以明文存于 WebView localStorage（APK 私有数据目录），本轮未加密；如设备 root 或 WebView 调试开启存在泄漏面。
- 仍为 debug 签名，包名/versionName 未变。


## 关键代码位置
- `shell/index.html`（共 488 行）：数据键/迁移 load() 约 L210，normalizeUrl 约 L186，render 约 L254，openProfile→GAHub.open 约 L295，`window.__gaHealthResult` 约 L310，probeAll 约 L323，ensureDefault 约 L380。
- `MainActivity.java`：类声明 L41；`onCreate`（addJavascriptInterface + loadUrl(LOCAL_HUB_URL) + setupSwitchButton）L64-77；`onResume/onPause/onDestroy` L79-97；`onBackPressed` L99-107；`setupSwitchButton` L115-143；`updateSwitchButton`/insets L145-181；`GAHub.open` L185-229；`GAHealth.probeAsync` L233-292；`probeOne` L294-330；`normalizeHttpsUrl` L334-349；`isSafeToken` L351 起。

## 「只有 Cookie 没有 localStorage token 能否直接进入」依据
- 前端 `web/src/core/api.js` L2-3 注释：服务端鉴权接受 `X-Mobile-Token` 头或 `ga_mobile_token` Cookie；L12-14 `getMobileToken()` 只从 localStorage 读取，L240-241 有 token 才加 `X-Mobile-Token` 头，但**启动时并不检查 localStorage token、也不据此拦截/跳登录页**；登录 Sheet 只在 API 返回 401 `mobile_auth_required` 时由 `apiFetch` 内部弹出（L3、L28 起 ensureLoggedIn）。
- 因此原生在 `GAHub.open` 中通过 `CookieManager.setCookie(base + "/", "ga_mobile_token=...; Path=/; HttpOnly; Secure; SameSite=Lax")` 写入 Cookie 后加载 `<url>/`，同源请求自动携带该 Cookie，服务端校验通过直接返回数据 → 前端不会弹口令层，无需额外 evaluateJavascript 写 localStorage。
- 该结论基于源码静态分析，真机 WebView 的 Cookie 落盘与携带行为待真机确认。

## v4 树状电脑/工作区首页

## 改动的文件与关键位置

### 1. `android-app/android/app/src/main/java/com/gaagent/gadmin/MainActivity.java`（570 行）
- 新增常量：`PROJ_TIMEOUT_MS=5000`、`PROJ_WAIT_SECONDS=12`、`PROJ_MAX_PROFILES=32`、`PROJ_MAX_BODY=2097152`（L53-56）；新增线程池 `projControl`（单线程调度）+ `projPool`（4 线程，L62-63），`onDestroy` 中一并 `shutdownNow()`（L106-107）。
- 注册 JS 桥：`webView.addJavascriptInterface(new GAProjects(), "GAProjects");`（L82，紧随 GAHub / GAHealth 之后）。
- 新增内部类 `GAProjects`（L308 起）：
  - `@JavascriptInterface public void fetchAsync(String profilesJson)`（L316）：入参 `[{"url":"https://host","token":"..."}]`，逐个 `normalizeHttpsUrl()`（同 GAHub 的 https-only 校验，拒绝非 https），去重、最多 32 台，token 不安全字符丢弃；空的直接返回。
  - 用 `CountDownLatch` 等所有行；`projPool` 并发执行 `fetchProjectsOne(base, tok)`（L389）；`latch.await(12, SECONDS)` 超时后未返回的电脑填 `{"ok":false,"error":"timeout"}`。
  - 回调用 `org.json` 构造整份结果后 `JSONObject.quote()` 转义，`webView.post(... evaluateJavascript("window.__gaProjectsResult && window.__gaProjectsResult(" + quoted + ")", null))`。线程调度用 `projControl` 串行化（L337），避免多批并发写乱序。
- 新增 `fetchProjectsOne(String base, String token)`（L389）：
  - `GET <base>/api/chat/sessions`，connect/read 超时各 5000ms，`setInstanceFollowRedirects(false)`，`Accept: application/json`；token 非空才加 `X-Mobile-Token` 头。
  - 非 200 返回 `{"ok":false,"error":"http_<code>"}`（如 401 → `http_401`）；任何异常/解析失败返回 `{"ok":false,"error":"exception"}`。
  - 解析：`project_items`（缺失时回退 `projects`；元素可为字符串或 `{id,name}` 对象）→ `[{id,name}]`（按 id 去重，name 为空用 id 兜底）；若存在 `project_order`（元素可为 id 或 name，大小写不敏感匹配）则按它排序，不在列表中的保持原顺序排在后面；遍历 `sessions`，存在 `project_mode` 为空串/缺失的会话则 `ungrouped:true`。
  - body 读取上限 2 MiB（防异常大响应）。
- 新增辅助 `normalizeHttpsUrl` / `isSafeToken` 复用既有实现；`orderIndex()`（L498）做排序索引。

### 2. `android-app/shell/index.html`（612 行，约 24,167 字节，整文件重写）
- 头部标题「我的电脑」，右上「刷新」+「+ 添加电脑」按钮（`.topbar` L121-129）；空列表提示引导添加。
- 一级节点 = 电脑（`render()` L285）：整行 `.node-row` 带 ▶/▼ 箭头，点击整行展开/收起（`expanded` 仅内存 map，初始为空，全部收起）；显示 ★ 默认标记/「默认」徽标、名称、URL、在线状态徽标（`GAHealth.probeAsync` 自动探测，`checking/online/offline/unknown`）、行内「进入」按钮；行下固定操作条：「设为默认」「编辑」「删除」。
- 展开后子项区 `.children`（`projectsHtml()` L266）：
  - 状态未拉取时显示「加载中…」，调用 `window.GAProjects.fetchAsync(JSON.stringify([{url,token}, ...所有 profile]))`（`fetchAllProjects()` L421，去重）；
  - 回调 `window.__gaProjectsResult`（L389）接受 JSON 对象或字符串，按 URL 写入 `{status,projects,ungrouped}`；超时/未返回标 `err`；渲染为项目子节点（📁 项目名，缩进 34px，点击任意项目行 `openProfile(p)` → `GAHub.open(url, token)`，只打开电脑根页）；`ungrouped:true` 时追加 «📄 未分组» 节点（同样打开电脑根页）；失败显示「无法获取工作区（口令错误或离线）」。
  - 展开时为缓存命中则直接渲染，失败后再次点击展开会重试拉取；收起再展开保留缓存；重试/增删改后清空缓存重拉。
- 保留原有：添加/编辑/删除（二次点击确认）/设为默认表单（`openForm` L473、`armDelete` L466、`pform` submit L507）、`normalizeUrl` https-only 校验（L198）、`ga_profiles` 结构、旧键 `ga_admin_server_url` 首次自动迁移并删除（`load()` L222）。
- 保留 `window.__gaHealthResult`（L346）、`probeAll()`（L359）、`GAHub.open` 调用（`openProfile` L330）；原生悬浮按钮「⇄ 切换电脑」逻辑未改（回 `https://localhost/index.html`）。
- 列表事件委托（L567）：整行点击切换展开/收起；`data-act` 为 `open/proj/ungrouped` 时 `openProfile`，`default/edit/delete` 走原操作。

### 3. `android-app/BUILD_REPORT.md`：追加本 v4 章节。

## 桥接口与回调格式（v4）
- JS 调用：`window.GAProjects.fetchAsync('[{"url":"https://host","token":"..."}]')`（token 可为空串）。
- 原生回调：`window.__gaProjectsResult(jsonString)`（也接受对象），形状：
  `{"https://host":{"ok":true,"projects":[{"id":"...","name":"..."}],"ungrouped":true},"https://host2":{"ok":false,"error":"http_401"}}`
- 失败 error 取值：`http_<status>`（如 `http_401`）、`timeout`（12s 未完成）、`exception`（网络/解析异常）。最多 32 台电脑（超出丢弃，JS 侧仍显示加载中→15s 兜底转失败提示）。

## 新 APK 与验证（均本轮实测）
- 同步：`npx cap copy android` exit 0 → `android/app/src/main/assets/public/index.html` 24,167 字节（与 `shell/index.html` 逐字节一致），含 `GAProjects`(4)、`__gaProjectsResult`(2)、`GAHub.open`(2)、`我的电脑`(2)、`加载中`(2)、`未分组`(1)。
- 构建：`build_apk.bat`（WMI Win32_Process 启动）→ `BUILD SUCCESSFUL in 15s`，62 actionable tasks（6 executed, 56 up-to-date）；日志无 `error:`/`FAILED`/`Exception`。注：日志末尾在 BUILD SUCCESSFUL 后出现两行「拒绝访问」且 `EXITCODE=1`（原因未查明，preBUILD 前非关键；APK 已确认刷新且通过后续全部校验）。
- 产物：`android/app/build/outputs/apk/debug/app-debug.apk` = 4,869,530 字节，mtime 2026-12-17 17:49:49；已覆盖复制到 `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\deliverables\GA-Admin-debug.apk`（大小一致）。
- SHA-256（两者一致）：`bfd3686aa53fae2c1025af6ece0c8f8b0987265547a62273cd04af05014cbe03`
- 解包 dex：`classes6.dex`（24,296 字节）含字符串 `GAProjects`(10 次)、`__gaProjectsResult`(2 次)。
- 签名：`apksigner verify --print-certs` exit 0，V2 签名，证书 SHA-256 `0e8d288b...5675`（Android Debug）。
- 语法：`node --check` 提取的 shell 内联 JS exit 0。
- 真实域名泄漏检查：`android/app/src/main/assets/` 递归扫描 `vorhandenheit`/`tail90036b` 命中 0。
- 服务与 Funnel：`http://127.0.0.1:51775/healthz` → 200 `{"ok":true,"proxy":"ga-admin-mobile-pwa","version":"1.0.0","build":"r25b","auth_enabled":true,"upstream_ok":true}`；公网 `https://vorhandenheit.tail90036b.ts.net/healthz` → 200 同 body；`tailscale.exe funnel status` → Funnel on → 127.0.0.1:51775；服务未重启（build 指纹仍 `r25b`）。
- 未改动 `ga-admin-mobile-pwa` 源码、`.mobile_token`、Funnel。

## chat.js 调研结论（只读）
- `web/src/pages/chat.js`：会话列表取自 `r.sessions || r.items`，项目列表取自 `r.project_items || r.projects`（字符串项归一化为 `{id,name}`）；会话对象含 `project_mode`（还有 `project_id`），`project_items` 无 `project_order` 的使用。
- 入口只读取 query 的 `session_id` / `sid` 预选会话（L2756 一带），**没有按项目筛选/定位的 hash 或 query 路由参数**。
- 因此 v4 中点击项目子节点/未分组节点统一调用 `GAHub.open(url, token)` 打开该电脑根页面，未携带项目参数；项目名仅作为展示标签。

## 未验证 / 限制
- 无真机/模拟器：`GAProjects` 桥、点项目打开电脑、展开加载态、悬浮按钮等均为静态检查 + 编译期结论，未实机运行。
- `project_order` 的排序匹配同时尝试 id 与 name（大小写不敏感）；实际后端若返回其它形态（未查证）则退化为原始顺序。
- `ungrouped` 判定为「sessions 中存在 project_mode 空/缺失」的近似语义（任务要求口径），未在真实多项目数据上核对 UI 期待。
- 展开时一次性拉取所有 profile 的工作区数据；如某台电脑离线/口令错误会在 5s 超时后返回 `http_*`/`timeout`，不会阻塞其他电脑（各自并发）。
- 仍为 debug 签名；token 明文存于 WebView localStorage（APK 私有目录）。


## v5：双地址/备用地址自动择优（2026-12-17）

### 改动文件（仅 `android-app\`）
- `android\app\src\main\java\com\gaagent\gadmin\MainActivity.java`
  - `probeOne(String)` 由返回 boolean 改为返回 int：在线返回 `(nanoTime 差值)/1e6` 毫秒（`ok:true` 且 HTTP 200），否则 -1；`probeAsync` 输出 `{"<url>":{"status":"online|offline","ms":<int>}}`（离线 ms=-1），同时兼容旧版 `{"<url>":"online"}`。一次调用可传多条 URL，内部线程池并发、`CountDownLatch` 等待合并为**一次** `__gaHealthResult` 回调，结果按 URL 为键，所以不同 profile 或同一 profile 的两条地址互不覆盖。
- `shell\index.html`（并由 `npx cap copy android` 同步到 `android\app\src\main\assets\public\index.html`）
  - 数据模型：profile 增加可选 `url2`（`urlsOf(p)` = `[url, url2]` 去空去重）；`normalizeUrl` 兼容 `url2` 字段名并去尾斜杠；只有 `url` 的旧 profile 行为不变（表单 `url2` 留空存 `""`）。
  - 表单：新增「备用地址（可选）」输入框（`f-url2`），校验同主地址（必须 https://），并拒绝备用地址等于主地址、或与其他电脑任一地址重复（提示「这个备用地址已经存在了」）。
  - 界面：每个电脑条目下的两条地址分两行显示各自状态与延迟（如 `主 在线 120ms` / `备 在线 80ms`），并用「较快」标签标出当前选用的线路；探测中显示「检测中…」。
  - 择优：`pickUrl(p)` 在所有 status=online 的地址里取 `ms` 最小者（持平按主→备）；只有一个在线即用它；全离线 `GAHub.open` 被拦截并 toast 提示「离线」。`openProfile` 与展开工作区（`fetchAllProjects` 按各 profile 的 `pickUrl` 传入 `GAProjects.fetchAsync`）均使用同一 `pickUrl`。工作区结果按 url 存（`projData[url]`，`projKey[id]=url`），`__gaHealthResult` 后若已展开的栏目的 key 不再是新选中的 url 则自动按新地址重新拉取；`__gaProjectsResult` 按 url 回填，按 id 渲染，不会串电脑。
  - 未做：点进后若最快地址加载失败「回退到另一条」——按需求允许的最低要求，仅保证进入时用最快地址；可作为后续增强。
- `BUILD_REPORT.md`：本节。
- 测试脚本（在项目外）：`temp\_verify_hub\test_hub.js`（Node + 最小 DOM 桩，加载 shell 内联脚本）。

### 验证测速择优逻辑
- `node test_hub.js shell\index.html` → **20/20 PASS**，覆盖：探测请求一次包含 url+url2、初始「检测中」渲染、备用更快→active=备用且「较快」标签只在备用行、`GAHub.open` 用最快地址+同一 token、展开用最快地址、项目回调按 url 回填到对应 id、重新探测翻转胜者后已展开项目自动改用新最快地址、`open` 跟随新胜者、一在线一离线用在线者、双离线 toast 且不调用 `GAHub.open`、旧格式字符串回调兼容、旧 profile（仅 url + 尾斜杠）归一化且只探测 1 条、旧 profile 单地址可打开、表单拒绝非 https 备用地址、表单拒绝备用=主、表单保存归一化 `url` + `url2` + 共享 token、备用留空存 `""`、编辑已有 profile 时备用地址回填、拒绝与其他电脑重复的备用地址、保存后重新发起探测且包含全部地址。
- 沙箱注意：vm 沙箱需注入 `URL` 全局，否则 `normalizeUrl` 永远返回格式错误。

### 构建与 APK 核验（本轮实测）
- 同步：`npx cap copy android` exit 0；`android\app\src\main\assets\public\index.html` 与 `shell\index.html` 逐字节一致（30,972 字节，sha256 `58d4ef2d8b5f7ac1139dc26620d89ab0a905a9ef87662cfc0a306daaaa6e17f2`）。
- 构建：`build_apk.bat`（WMI `Win32_Process.Create` PID 22840）→ `BUILD SUCCESSFUL in 14s`，62 actionable tasks（6 executed, 56 up-to-date）；`:app:compileDebugJavaWithJavac` 实际执行（MainActivity 仅有既有的「已过时的 API」注记，无 error/FAILED）。日志末尾仍有旧的「拒绝访问」两行与 `EXITCODE=1`（preBUILD 前非关键，APK 已确认刷新）。
- 产物：`GA admin phone\deliverables\GA-Admin-debug.apk` = **4,872,058 字节**，mtime 2026-12-17 20:21:54；与 `android\app\build\outputs\apk\debug\app-debug.apk` 哈希一致。
- SHA-256：`52ad23a495a3adbf52799a532c211d86b0412d9bf56cc387c8f0ea149c3e2850`
- `aapt2 dump badging`：package `com.gaagent.gadmin` v1.0，minSdk 26，targetSdk 37，application-label `GA Admin`，launchable-activity `com.gaagent.gadmin.MainActivity`。
- `apksigner verify --print-certs`：exit 0，V2 签名，证书 SHA-256 `0e8d288b4f204bc400ee7a66a99bc4b715004dfc2a5f3852b085804baefc5675`（Android Debug）。
- 解包：`assets/public/index.html` 与 `shell/index.html` 逐字节一致；grep 命中 `url2`(33)、`备用地址`(4)、`较快`(2)、`__gaHealthResult`(2)、`"ms"`(2)、`pickUrl`(3)、`profileStatus`(2)。`classes6.dex`（24,960 字节）含 `GAHealth`(10)、`probeOne`(2)、`ms`(8)。
- 提取内联 JS `node --check`：exit 0。
- `shell/` 与 `assets/` 扫描真实域名关键词（vorhandenheit / tail90036b）：命中 0。
- 未改 `tutorial\`、`project_memory.md`、`ga-admin-mobile-pwa`，未重启 51775 服务；工程目录非 git 仓库。

### 未验证 / 限制与风险
- 无真机/模拟器：测速毫秒显示、双行布局、「较快」标签、点进与展开走最快地址均为 DOM 桩测试 + 静态/编译结论，未实机运行。
- 一次同时探测两条地址的真实耗时与超时行为未实测（依 Java 侧原有 probe 超时与 `CountDownLatch` 上限）。
- 进入后最快地址失败不回退（仅按最低要求保证使用最快地址）。

---

## v6 — 真机反馈三项 UI/交互修复（状态栏重叠 / 悬浮按钮遮挡底部导航 / 手动选择线路）

时间：2026-12-17。范围仅 `android-app\`、测试脚本与输出 APK；未动 `tutorial\`、`ga-admin-mobile-pwa`，未重启 51775 服务；工程目录非 git 仓库。

### 改动
1. **问题 1：顶部文字与状态栏重叠（targetSdk 37 强制 edge-to-edge）** — `android\app\src\main\java\com\gaagent\gadmin\MainActivity.java`
   - 新增 `setupSystemBars()`，在 `onCreate` 的 `super.onCreate / EdgeToEdge.enable(this)` 之后调用：
     - 取根容器 `findViewById(android.R.id.content)`（容纳 WebView，同时覆盖本地壳页和远程 PWA），`root.setBackgroundColor(#0F172A)`；
     - `ViewCompat.setOnApplyWindowInsetsListener(root, ...)`：`windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout())` → `v.setPadding(insets.left, insets.top, insets.right, insets.bottom)`（只处理 systemBars+cutout，不处理 IME，不额外叠加键盘 padding）；
     - `ViewCompat.requestApplyInsets(root)` 首次立即生效；
     - `WindowInsetsControllerCompat(getWindow(), getWindow().getDecorView())` → `setAppearanceLightStatusBars(false)` + `setAppearanceLightNavigationBars(false)`。
   - 同步移除旧的底部 `applyInsetMargins()`（原为右下角按钮做 right/bottom margin 补偿）。
2. **问题 2：「⇄ 切换电脑」悬浮按钮遮挡 PWA 底部导航** — 同文件
   - 默认位置改为 `Gravity.TOP | Gravity.START`，`topMargin = 8dp`、`leftMargin = 10dp`（挂在与上述 insets padding 相同的 `android.R.id.content` 上，因此自然位于状态栏下方；不在未设 padding 的 DecorView 上，所以无需再累加 insets.top）。
   - 样式：文字 `⇄ 切换`，12sp，`padding 10dp×4dp`，`minWidth/minHeight=0`，圆角 `dp(16)`，背景 `#D92563EB`（半透明深蓝），文字白色、保留 elevation。
   - 拖动：`OnTouchListener` + `ViewConfiguration.get(this).getScaledTouchSlop()`：DOWN 记录 rawX/rawY 与 leftMargin/topMargin；MOVE 超过 slop 后实时 `setSwitchButtonPos()`（`clampPos()` 按根容器扣除 padding 后的可用区域夹紧，防止拖进状态栏或屏幕外）；UP 时未拖动 → `v.performClick()`（沿用原有 `openHub()` 切回本地 hub 逻辑），拖动过 → `saveSwitchButtonPos()`；CANCEL 同样保存。
   - 持久化：`SharedPreferences("ga_hub_switch_btn")` 保存 `switch_btn_x/switch_btn_y`（像素 margin）；`setupSwitchButton()` 建按钮后读取并恢复；根容器 layout 变化与 insets 变化时 `clampSwitchButton()` 保证可见。
3. **问题 3：手动选择主/备用地址进入** — `shell\index.html`
   - 保留原「进入」按钮与自动择优（`pickUrl`）。
   - 每条 `.addr-line`（双地址 profile 的主/备行）右侧新增独立小按钮 `<button type="button" class="btn-enter-line" data-act="enter-line" data-url="...">进此线</button>`（新 CSS 类 `.addr-line .btn-enter-line`）。
   - 列表点击委托新增 `act === 'enter-line'` 分支：先 `ev.stopPropagation()`（不触发展开/收起），调用 `openSpecific(p, url)` → 只要地址非空即 `GAHub.open(specificUrl, p.token || '')`；不因 `checking` 或 `offline` 拦截；若该地址当前 `offline`，先 `showToast('正在尝试连接该通道…')` 再照常打开；空地址才 toast 并返回。
   - 顶部 `.hint` 文案更新为：「点电脑行展开查看工作区/项目；点『进入』自动走较快线路；点主/备地址旁的『进此线』可手动指定通道。主/备两条地址会并发测速，自动走延迟更低的那条（标『较快』）。进入后点左上角『⇄ 切换』回到这里。」
   - 单地址（未配 `url2`）profile 仍渲染原有 `<div class="url">` 结构不变（旧测试明确约束）。

### 测试（`temp\_verify_hub\test_hub.js`，Node + DOM 桩）
- `node test_hub.js shell\index.html` → **27/27 PASS**（原 20 个 + 新增 7 个）：
  - 双地址渲染出 2 个 `data-act="enter-line"` 按钮，`data-url` 分别为主/备地址；
  - 点主地址「进此线」→ `GAHub.open(https://b.ts.net, 'tokB')`，折叠态不触发 projects 拉取/「加载中」，展开态 projects 计数不变，`stopPropagation` 被调用；
  - 备用地址处于 `checking` 时点备份「进此线」→ 仍 `GAHub.open(url2)`，不展开/收起；
  - 备用地址 `offline` 时点「进此线」→ toast「正在尝试连接该通道」+ 仍 `GAHub.open(url2)`；
  - 备用更快时点主「进此线」→ 手动走主地址；随后点「进入」→ 仍自动走较快的备用；
  - token 为空时传空串；hint 文案与 `.btn-enter-line` CSS 存在。
- 修正：`showToast` 为页面既有提示函数（非 `toast`）；「不触发展开」用折叠态/展开态双重断言（展开后页面本身会显示「加载中」，原断言不成立）。
- 提取 `shell\index.html` 内联 JS：`node --check` exit 0。

### 构建与 APK 核验（本轮实测）
- 同步：`npx cap copy android` exit 0；`android\app\src\main\assets\public\index.html` 与 `shell\index.html` 逐字节一致：**31,968 字节**，SHA-256 `0f2893fb423a1eebed726c3210b18084f9e0489bb6a593cffd8cd882dc820859`。
- 构建：`build_apk.bat`（WMI `Win32_Process.Create` PID 23708）→ `BUILD SUCCESSFUL in 16s`；`:app:compileDebugJavaWithJavac` 实际执行（MainActivity.class 20,005 字节，mtime 先于 APK），62 tasks（6 executed, 56 up-to-date），无 error/FAILED。日志末尾仍有既往的「拒绝访问」×2 + `EXITCODE=1`（非本轮引入，BUILD SUCCESSFUL 之后出现，APK 已刷新）。
- 产物：`GA admin phone\deliverables\GA-Admin-debug.apk` = **4,875,007 字节**，mtime 2026-12-17 20:22 左右，与 `android\app\build\outputs\apk\debug\app-debug.apk` 哈希一致。
- SHA-256：`4dcfe51baeddd1968d55da531768e01e88121efcdce4bd51b1d4c30bd7ed6caa`
- `aapt2 dump badging`：package `com.gaagent.gadmin` v1.0、minSdk 26、targetSdk 37、label `GA Admin`、compileSdk 37。
- `java -jar apksigner.jar verify --verbose --print-certs`：**exit 0 / Verifies**，V2 签名 true，V2 Signer CN=Android Debug，证书 SHA-256 `0e8d288b4f204bc400ee7a66a99bc4b715004dfc2a5f3852b085804baefc5675`。
- 解包 APK：`assets/public/index.html` SHA-256 `0f2893fb...0859` 与 `shell/index.html` 逐字节一致，含 UTF-8 字符串 `进此线`（2 处）。
- dex 指纹（7 个 dex 合并扫描）：`setOnApplyWindowInsetsListener`、`WindowInsetsCompat`、`WindowInsetsControllerCompat`、`SharedPreferences`、`OnTouchListener`、`setOnTouchListener`、`ga_hub_switch_btn`、`switch_btn_x`、`#D92563EB`、`#0F172A`、`setupSystemBars`、`clampSwitchButton`、`requestApplyInsets` 全部命中。

### 未验证 / 限制与风险
- 无真机/模拟器：状态栏 padding 实际像素、深色状态栏图标观感、左上角按钮与 PWA 顶栏是否视觉冲突、手指拖动手感与 SharedPreferences 恢复，仅在代码 / 编译 / dex 符号 / DOM 桩层验证，未实机操作。
- 截图可见 PWA 顶栏「对话」位于左上区域；按钮按需求放于 `TOP|START`（10dp/8dp），可能与该处内容相邻，可拖动避让。
- 键盘弹出（IME）时未额外加 padding（沿用 WebView 默认 resize 行为），真机键盘交互未实测。
- 「进此线」按钮仅存在于双地址 profile 的地址行；单地址 profile 仍为原 `.url` 单行显示（由既有测试约束，未改其交互）。

---

## v7 — 私有局域网 HTTP 直连（方案 A：公网仍强制 HTTPS）

### 背景与目标
Android 版此前在表单、`MainActivity` 校验、Cookie 三处都硬性要求 `https://`。手机与电脑在同一局域网（或通过 Tailscale/zeronews 内网地址）直连时，`http://192.168.x.x:51775` 这类地址无法填写与打开。v7 目标：**放行私有局域网 HTTP 直连，公网地址仍必须 HTTPS**，同时保证 WebView 本身允许明文流量。

### 改动内容
1. **`capacitor.config.json`**：`server.cleartext` 由 `false` 改为 `true`（`androidScheme` 仍为 `https`，`allowNavigation` 仍为 `["*"]`）。该字段由 Capacitor CLI 在 `cap sync` 时消费，用于生成 Android 侧明文配置。
2. **AndroidManifest / 网络安全配置**：`cap sync android`（exit 0）后：
   - `android/app/src/main/AndroidManifest.xml` 的 `<application>` 上同时保留 `android:usesCleartextTraffic="true"` 与 `android:networkSecurityConfig="@xml/network_security_config"`；
   - 自动生成 `android/app/src/main/res/xml/network_security_config.xml`：`<base-config cleartextTrafficPermitted="true" />`。
3. **`MainActivity.java`**（698 → 751 行）：
   - `normalizeHttpsUrl` 改名为 `normalizeBaseUrl`：任意合法 `https://` 放行；`http://` 仅当主机通过 `isPrivateLanHost` 才放行；继续拒绝 query / fragment / userInfo，去掉尾部斜杠；
   - 新增 `isPrivateLanHost(host)`：严格 4 段十进制 IPv4（每段 0..255、无前导零）且落在 RFC1918 网段（`10/8`、`172.16/12`、`192.168/16`），或合法的 `*.local` 主机名（标签 1..63 位、字母数字连字符、首尾非连字符）；
   - `GAHub.open`、`probeAsync`（`PROBE_MAX_URLS` 目标收集）、`fetchAsync`（URL 收集）统一改用 `normalizeBaseUrl`；
   - Cookie 只在 `https://` 基址追加 `; Secure`，`http://` 局域网地址不加 `Secure`；
   - 拒绝日志改为 `GAHub.open rejected: url must be https:// or private LAN http://`。
4. **`shell/index.html`**（785 → 817 行）：
   - 新增与 Java 同规则的 `isPrivateLanHost(host)`；
   - `normalizeUrl(raw, label)`：放行 `https://`（任意合法主机）与私有局域网 `http://`（RFC1918 / `*.local`），其余 `http://` 返回中文提示「`<label>：公网地址必须以 https:// 开头；仅局域网 IP（如 192.168.x.x）允许 http://`」；非 http(s) 提示「必须以 https:// 开头（局域网可用 http://）」；规范化结果保留 `u.protocol + '//' + u.host + path`；
   - 表单文案：主地址 label 改为「服务器地址（公网必须 https://，局域网可用 http://）」，placeholder 改为「http://192.168.1.50:51775 或 https://your-name.ts.net」；备用地址保持 https 示例占位/标签语义。
5. **`temp/_verify_hub/test_hub.js`**（269 → 371 行）：原「rejects non-https backup url」改为「rejects public http backup url」并更新中文提示断言；新增 6 个 v7 用例（共 34 个）。
6. 备份：改动前的 5 个文件保存在 `temp/_verify_hub/backup_v6/*.v6.bak`。

### 测试（`temp\_verify_hub\test_hub.js`，Node + DOM 桩）
- `node test_hub.js shell\index.html` → **ALL PASSED: 34**（exit 0）。
- v7 新增/更新用例：
  - `PASS v7: form allows 5 private LAN http:// URL cases and normalizes them`（`192.168.5.50:51775`、`10.0.0.2:51775/`、`172.16.0.1:51775/prefix`、`172.31.255.1:51775`、`MYPC.LOCAL:51775/` 小写化与去尾斜杠）；
  - `PASS v7: form rejects 11 public/invalid http:// URL cases with Chinese hint`（公网域名、8.8.8.8、172.15/172.32/192.169 边界、999/256 越界等）；
  - `PASS v7: form saves LAN http primary + public https backup and probes both`；
  - `PASS v7: form rejects LAN http equal to primary and duplicate LAN url`；
  - `PASS v7: form rejects public http primary with clear hint`；
  - `PASS v7: form placeholders/labels tell user LAN http primary and public https backup`；
  - `PASS v7: 进此线 on LAN http url passes http url to GAHub.open`。

### 构建与 APK 核验（本轮实测）
- 同步：`npx cap sync android` exit 0（复制 web assets、写 `assets/capacitor.config.json`、生成 `network_security_config.xml`）。
- 构建：WMI `Win32_Process.Create` 启动 `build_apk.bat`（PID 13964）→ `BUILD SUCCESSFUL in 16s`，62 tasks（17 executed, 45 up-to-date），`:app:processDebugManifestForPackage`、`:app:processDebugResources`、`:app:dexBuilderDebug`、`:app:packageDebug`、`:app:assembleDebug` 均执行。日志末尾仍有既往的「拒绝访问」×2 + `EXITCODE=1`（BUILD SUCCESSFUL 之后由 bat 的 echo 写入触发，非本轮引入，APK 已刷新）。
- 产物：`GA admin phone\deliverables\GA-Admin-debug.apk` = **5,138,057 字节**（v6 为 4,875,007），mtime 2026-12-17 22:29:56，与 `android\app\build\outputs\apk\debug\app-debug.apk` 一致。
- SHA-256：`3c6d7ae1460530dc94fdd90240a1f875c48bd79784ab7448d4aa2cf2107e4af7`
- 解包 APK：`assets/public/index.html` 与 `shell/index.html` 逐字节一致：**33,563 字节**，SHA-256 `ee9acf641c5e81fa27c1c44684c7d5751778b19ab7946f00d7d0839b3c1bece3`；含 `function isPrivateLanHost`、`局域网可用 http://`、`http://192.168.1.50:51775`、`备用地址（可选，公网 https://）`。
- APK 内 `assets/capacitor.config.json`：`server.cleartext` 为 `true`、`androidScheme` 为 `https`、`allowNavigation` 为 `["*"]`。
- `aapt2 dump xmltree`：`E: application` 下 `android:usesCleartextTraffic=true`、`android:networkSecurityConfig=@0x7f100002`；`aapt2 dump resources`：`resource 0x7f100002 xml/network_security_config` → `res/xml/network_security_config.xml`。
- `aapt2 dump badging`：package `com.gaagent.gadmin` versionCode 1 / versionName 1.0，minSdk 26，targetSdk 37，compileSdk 37。
- `java -jar apksigner.jar verify --verbose --print-certs`：**exit 0 / Verifies**，V2 签名 true，Signer CN=Android Debug，证书 SHA-256 `0e8d288b4f204bc400ee7a66a99bc4b715004dfc2a5f3852b085804baefc5675`（与 v6 相同）。
- dex 指纹（全部 classes*.dex 合并扫描）：`isPrivateLanHost`、`normalizeBaseUrl`、`GAHub.open rejected: url must be https:// or private LAN` 命中。

### 未验证 / 限制与风险
- 无真机/模拟器：未实际在手机上向局域网 `http://192.168.x.x:51775` 发起连接，WebView 加载、Cookie 写入、`fetch`/`probe` 请求与 HTTPS 公网备用切换的成功率仅由编译、dex 指纹与 DOM 桩测试验证。
- `normalizeBaseUrl` / `isPrivateLanHost` 的 Java 实现没有独立 JVM 单测，其行为依赖与 JS 版逐条同规则及 dex 字符串存在性；真机联调时需实测边界（如 `172.16`/`172.31`、前导零、`.local`）。
- 明文放行是应用级全局开关：`usesCleartextTraffic=true` 且 `network_security_config` 为 `base-config cleartextTrafficPermitted="true"`，OS 层允许整个 App 的明文连接；「仅允许私网 http」由 Java 校验与页面表单 JS 白名单约束，若绕过页面直接调用 WebView 导航或后续新增未走 `normalizeBaseUrl` 的入口，则可能访问任意 http 地址。`allowNavigation=["*"]` 也意味着 WebView 内任意链接可信加载。
- `*.local` 主机名在局域网内通常为 mDNS `.local` 解析，若网络不支持 mDNS 解析会失败；未在真机验证。
- 未验证 `http://` 下 Service Worker / 其它 PWA 特性是否受限（本 App 走 Capacitor WebView 加载本地 shell，主要请求经原生 `fetchAsync`/`probeAsync` 与 WebView 页面请求）。
---

## v8 (2026-12-18)：原生壳修复 — 移除悬浮「切换电脑」钮 + GAHub 桥新增 openHub()/switchHost()

### 改动（本轮实测；补丁脚本 `temp/patch_mainactivity.py`：锚点定位 + 事后断言，27 个禁用词零残留）
1. **`android/app/src/main/java/com/gaagent/gadmin/MainActivity.java`**（751 → 588 行）：
   - **移除悬浮「⇋ 切换」按钮全部机器**（问题 1）：`setupSwitchButton()`/`updateSwitchButton()`/`clampSwitchButton()`/`setSwitchButtonPos()`/`saveSwitchButtonPos()`/`switchPrefs()` 及关联字段（`switchButton`、触摸状态、`uiHandler`、`uiTicker`、`LOCAL_PREFIX`、按钮偏好常量）、`onResume`/`onPause` 生命周期钩子、`setupSystemBars()` 内的 `addOnLayoutChangeListener` 回调与 `clampSwitchButton()` 调用、`dp()` 辅助方法，以及 11 个仅按钮使用的 import（`SharedPreferences`、`GradientDrawable`、`Handler`、`Looper`、`TypedValue`、`Gravity`、`MotionEvent`、`ViewConfiguration`、`ViewGroup`、`Button`、`FrameLayout`）。insets padding 逻辑本身保留。
   - **外层 `openHub()` 重写**（L117-130，签名 L121）：空指针保护 + `WebView.post` 保证 `loadUrl(LOCAL_HUB_URL)` 在 UI 线程执行，可在任意线程调用。
   - **GAHub 桥新增**（问题 2）：`openHub()`（注解 L185、方法 L186-193；`@JavascriptInterface` 方法默认在 JavaBridge 后台线程被调用，故 `runOnUiThread` 切回 UI 线程后调外层 `openHub()`）与 `switchHost()`（注解 L196、方法 L197-199；`openHub()` 别名，兼容不同前端调用约定）。`GAHub.open(url, token)`（L139-178）的 Cookie 写入 / `normalizeBaseUrl` / 安全校验语义**未改动**。
   - web 端（`shell/index.html`）本轮未动；远程 PWA 页面可经 `GAHub.openHub()` / `GAHub.switchHost()` 切回本地 hub 首页（替代原悬浮钮功能）。
2. **构建**：`build_apk.bat`（JDK21 + SDK37，`gradlew --no-daemon assembleDebug`）→ `BUILD SUCCESSFUL in 13s` / `EXITCODE=0`（62 tasks：4 executed、58 up-to-date，`:app:compileDebugJavaWithJavac` 实际执行）。
3. **产物**：`GA admin phone\deliverables\GA-Admin-debug.apk` = **5,138,057 字节**，mtime 2026-12-18 17:38:59，SHA-256 `8fa02ba6a0eb98feb42ed1bd9a3108b7beb1e688257dc474c1fe7bfeffe9f808`（v7 为 `3c6d7ae1…`），与 `android\app\build\outputs\apk\debug\app-debug.apk` 一致。
4. **校验**：
   - `aapt2 dump badging`：包 `com.gaagent.gadmin` v1.0、minSdk 26、targetSdk 37、compileSdk 37、label `GA Admin`、launchable `MainActivity`。
   - `apksigner verify --print-certs`：exit 0 / Verifies，V2 签名，CN=Android Debug，证书 SHA-256 `0e8d288b…5675`（与 v6/v7 相同调试证书）。
   - dex 指纹（全部 classes*.dex 合并扫描）：`openHub` ×2、`switchHost` ×1、`GAHub` ×13；`切换电脑`、`setupSwitchButton`、`Switch PC` 均为 0（悬浮钮字符串彻底移除）。
   - APK 内 `assets/public/index.html` 与 `shell/index.html` 逐字节一致（33,563 字节，SHA-256 前缀 `ee9acf641c5e81fa`，同 v7，web 端未变）。

### 未验证 / 限制与风险
- 无真机/模拟器：`GAHub.openHub()`/`switchHost()` 从远程 PWA 页面实际调用的效果（JS 桥注入时序、`runOnUiThread`/`WebView.post` 行为）未在真机验证，仅经编译 + dex 字符串存在性校验。
- web 端入口未接线：`shell/index.html` 尚无「切回」按钮；原生接口已就绪，前端可随时调用。
- 移除悬浮钮后，旧版已安装设备上残留的按钮位置持久化数据（`SharedPreferences("ga_hub_switch_btn")`）不再被任何代码读取，无害。

## v9 (2026-12-19)：新增 GADownload.saveTextFile 原生文本保存桥

### 改动（仅 `MainActivity.java`，588 → 730 行；`shell/index.html`、`build.gradle`、web 目录均未动，无新增依赖）
- 新增 6 个 import：`android.content.ContentValues`（L3）、`android.os.Environment`（L8）、`android.provider.MediaStore`（L9）、`java.io.File`（L29）、`java.io.FileOutputStream`（L30）、`java.io.OutputStream`（L32）；其余复用已有 import。
- `onCreate` 在 `GAProjects` 注册后新增第 4 个 JS 桥：`webView.addJavascriptInterface(new GADownload(), "GADownload")`（L76）。
- 新增私有内部类 `GADownload`（约 L596-729），入口 `@JavascriptInterface public String saveTextFile(String filename, String mimeType, String content)`，同步返回 JSON 字符串：
  - **文件名净化**：按 `/` 与 `\` 切分取 basename；剔除控制字符（<0x20、0x7f）与非法字符 `<>:"/\|?*`；trim 后 `..` / `.` / 空串回退 `download.txt`；限长 120 字符（保留 ≤12 字符的扩展名）。
  - **MIME**：null/blank 回退 `text/plain`；含 `;`（如 `text/markdown;charset=utf-8`）只取 `;` 前主类型并 `trim()`。
  - **内容**：`content == null` 当作 `""`；UTF-8 字节数 > 8 MiB 返回 `{"ok":false,"error":"file_too_large"}`。
  - **Android 10+（Q）**：`getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, …)`（`DISPLAY_NAME`/`MIME_TYPE`/`RELATIVE_PATH=Downloads`）+ `openOutputStream(uri)` 写 UTF-8 字节；失败若已插入 uri 则 `delete(uri, null, null)` 清理；成功返回 `{"ok":true,"name":safeName,"location":"Downloads/"+safeName}`。
  - **Android 8/9（API 26-28）**：回退 `getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)`（null 则 `getFilesDir()`），同名直接覆盖；返回 `{"ok":true,"name":实际文件名,"location":绝对路径}`。
  - 所有返回用 `JSONObject` 序列化；最外层捕获 `Throwable` 返回 `{"ok":false,"error":…}`，绝不抛未捕获异常到 JS。
- `GAHub` / `GAHealth` / `GAProjects` 逻辑零改动。

### 构建与 APK 核验（本轮实测）
- 先删旧 `build.done` 再跑 `build_apk.bat`（JDK21 + SDK37，`gradlew --no-daemon assembleDebug`）→ `BUILD SUCCESSFUL in 13s`，`EXITCODE=0`，`build.done` 已生成（62 tasks：4 executed、58 up-to-date，`:app:mergeProjectDexDebug`/`:app:packageDebug`/`:app:assembleDebug` 实际执行）。
- 产物：`GA admin phone\deliverables\GA-Admin-debug.apk` = **5,138,057 字节**，mtime 2026-12-19 13:20:47，SHA-256 `d81b1987613c69bc1b4d45c316e32238112d208ca863848b50b2472ef8f3bfb9`（v8 为 `8fa02ba6…`；字节数与 v8 恰好相同但内容哈希不同），与 `android\app\build\outputs\apk\debug\app-debug.apk` 逐字节一致。
- dex 指纹（全部 classes*.dex 合并扫描）：`GADownload` ×3、`saveTextFile` ×2、`file_too_large` / `insert_failed` / `open_output_failed` / `download.txt` 各 ×1、`text/plain` ×3、`MediaStore` ×10 —— 新桥确认入包。

### 未验证 / 限制与风险
- 无真机/模拟器：JS 实际调用 `GADownload.saveTextFile()` 的效果（桥注入时序、Q+ MediaStore 写入是否出现在系统「下载」、API 26-28 回退路径）未在真机验证，仅编译 + dex 字符串存在性校验。
- web 端入口未接线：`shell/index.html` 本轮禁改，尚无调用该桥的「保存/下载」按钮；原生接口已就绪，前端可随时调用。
- Q+ 下 MediaStore 对同名文件会自动加序号（如 `name (1).txt`），返回的 `name` 是请求的 safeName，不保证是系统最终落盘名；legacy 路径同名直接覆盖。