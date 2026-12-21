# GA Admin Mobile PWA

为本机桌面端 `ga-admin` (`http://127.0.0.1:51772`) 打造的 **1:1 全功能 Android 手机版 PWA + 独立反代宿主 + Tailscale 安全外网访问方案**。

全程不修改、不重启原桌面端 `ga-admin.exe`，通过独立端口 **`51775`** 提供移动优先的暗色精密 UI 与完整的 HTTP / SSE / WebSocket 透明代理。

## 快速启动

1. **一键启动独立反代宿主（默认监听 `0.0.0.0:51775` → 上游 `http://127.0.0.1:51772`）**：
   双击或命令行运行根目录 `start-pwa.bat`（用法 `start-pwa.bat [端口] [token]`）。它是**推荐入口**；`server/start_mobile.bat` 是其内部调用的底层脚本（前台运行 `python server/app.py`），日常无需直接调用。
2. **停止服务**：运行 `server\stop_mobile.bat`。它按命令行特征精确匹配反代宿主进程（`python.exe` + `ga-admin-mobile-pwa\server\app.py`）后定向结束，**绝不触碰上游 `ga-admin.exe`（端口 51772）**。
3. **本机验证**：
   - 健康检查：`http://127.0.0.1:51775/healthz`（返回含 `"build": "r22"` 构建标记）
   - 手机版界面：`http://127.0.0.1:51775/`
4. **Android 手机安装 PWA 与 Tailscale 外网访问**：
   完整步骤（含 Tailscale HTTPS Serve、访问令牌 `GA_MOBILE_TOKEN` 配置、Chrome 添加到主屏幕）请参阅根目录 `TAILSCALE_ANDROID_SETUP.md`（权威主文档；`docs/ANDROID_TAILSCALE_GUIDE.md` 为指向它的索引页）。

> **端口说明**：实测本机 `ga-admin.exe` 自身已占用 `127.0.0.1:51772/51773/51774`，因此手机版反代默认使用空闲端口 **`51775`**，可通过环境变量 `GA_MOBILE_PORT` 覆盖。

## 环境变量与安全加固

反代宿主 `server/app.py` 读取以下环境变量（均可选，有合理默认值；完整部署与故障排查见 `TAILSCALE_ANDROID_SETUP.md`）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `GA_MOBILE_PORT` | `51775` | 移动端反代监听端口 |
| `GA_MOBILE_HOST` | `0.0.0.0` | 监听网卡；仅本机调试可设为 `127.0.0.1` |
| `GA_UPSTREAM_URL` | `http://127.0.0.1:51772` | 上游 ga-admin 服务地址 |
| `GA_MOBILE_TOKEN` | *(空，不开启门禁)* | 访问门禁令牌；**外网/Tailscale 访问强烈建议设置** |
| `GA_TRUSTED_PROXIES` | *(空)* | 受信任反代 IP 逗号清单；**回环恒受信**，仅受信对端的 `X-Forwarded-*` 头会被采信；多跳 `X-Forwarded-For` 自右向左扫描、跳过受信 hop，取第一个不受信 hop 为真实客户端（R19/R20），最左侧伪造值不再能触达限流器 |
| `GA_ALLOWED_ORIGINS` | *(空)* | WebSocket 握手额外放行的 Origin 逗号清单 |
| `GA_MAX_REQUEST_BODY_BYTES` | `33554432`（32 MiB） | 请求体超过该值以 413 拒绝 |

> **信任模型**（R14 引入，R19/R20 强化多跳 XFF 右起扫描）：回环对端（含本机 `tailscale serve`）自动受信，其 `X-Forwarded-Proto` / `X-Forwarded-Host` 会被采信——标准 `tailscale serve --bg 51775` 部署无需额外配置。仅当前面另有以非回环地址接入的反代时才需配置 `GA_TRUSTED_PROXIES`；远程客户端无法伪造这些头绕过 CSWSH / scheme 校验。

## 目录结构

- `server/app.py`：FastAPI 独立反代宿主（`/api/*`、`/ws/*` 透传，SSE 流式转发，可选 Bearer/Cookie 访问令牌闸门，PWA 静态资源托管）
- `start-pwa.bat`：根目录一键启动入口（默认 `51775`）；底层服务脚本为 `server/start_mobile.bat`
- `web/`：无构建依赖原生 ES Module PWA 前端
  - `manifest.webmanifest`、`sw.js`、`icons/`：可安装 Android PWA 资产
  - `src/core/`：`api.js`、`router.js`、`ui.js`、`icons.js`、`sse.js`
  - `src/pages/`：全部 16 个移动端功能页面
    - `chat.js`（对话/流式回复）、`overview.js`（总览）、`services.js`（服务管理）、`logs.js`（实时日志）
    - `files.js`（文件浏览与编辑）、`goals.js`（目标管理）、`tasks.js`（任务列表）、`usage.js`（用量统计）
    - `models.js`（模型与供应商）、`keychain.js`（密钥管理，脱敏展示）、`channels.js`（通道配置）、`memory.js`（记忆库）
    - `plugins.js`（插件与模块自检）、`updates.js`（版本与更新状态）、`settings.js`（系统与自启设置）、`more.js`（更多功能入口）
- `tests/`：
  - `test_proxy.py`：后端代理与鉴权单测（72 项；含流式透传、登录限流容量上限 `MAX_RATE_LIMIT_ENTRIES=2048` 与安全头加固用例）
  - `test_proxy_server.py`：反代安全单测（32 项；受信任反代判定、`X-Forwarded-*` 采信与多跳 XFF 右起扫描、WebSocket Origin/Host 端口规则与超大帧 1009 拒绝、请求体上限）
  - `e2e_mobile.py`：Playwright 412×915 手机视口全路由 E2E 验收脚本（17 项严格语义门禁，最新 `r22_head_login413_clean_and_abort`）
  - `e2e_report.json` & `screenshots/`：最新严格模式验收报告与 8 张核心页面截图 + 12 张门禁证据截图
- `docs/ANDROID_TAILSCALE_GUIDE.md`：指向根目录 `TAILSCALE_ANDROID_SETUP.md` 的索引页（历史路径兼容）
- `TAILSCALE_ANDROID_SETUP.md`：Android PWA 安装与 Tailscale 外网访问**权威主文档**（反代环境变量、信任模型、故障排查）
- `ARCHITECTURE.md` / `FEATURE_MATRIX.md` / `PROGRESS.md`：架构设计、功能矩阵与进度追踪

## 验收基线（R22）

- **后端单元测试**：`pytest tests/ -q`（共 104 项 = `test_proxy.py` 72 + `test_proxy_server.py` 32）覆盖反代、鉴权、SSE、GZip、安全头、流式透传、登录限流容量上限与多跳 XFF 采信规则。
- **Playwright 移动端严格 E2E (412×915)**：`python tests/e2e_mobile.py --strict` 运行 17 项语义门禁：总览语义、主题持久化、日志 SSE 自动流、44px 触控目标、离线壳、亮色主题横幅、上游 401 登录、聊天布局 UX、窄视口与安全头、R8 安全计时器/SW、R10 竞态/PWA/UX、R12 深度 PWA 安全、R14 横屏/复制/WS、R16 WCAG AA 无障碍与安全、R18 弹层焦点与 /healthz、R20 Sheet/导航 inert 与 HEAD-SSE 协议、R22 HEAD 探测/登录 413 防 DoS/仓库清理/AbortController 切页。
- **安全加固**：`x-frame-options: DENY`；`/healthz` 构建标记 `r22`；登录失败限流表容量上限 `MAX_RATE_LIMIT_ENTRIES=2048`（旧名 `MAX_TRACKED_LOGIN_IPS` 保留为别名），过期空键自动清理；多跳 `X-Forwarded-For` 右起扫描，仅受信对端的头部被采信。
- **R20 协议加固**：`HEAD` 请求不再进入 SSE 透传路径；上游多值响应头（如 `Set-Cookie`）完整保留；WebSocket 超大帧显式以 1009 拒绝关闭、绝不转发。
- **移动端 R20 交互**：路由切换自动关闭残留弹层；嵌套弹层 `inert` 隔离（背景不可点按）；`prefers-reduced-motion: reduce` 下零延迟关闭。
- **流式透传**：非 SSE 响应超过 `PROXY_BUFFER_LIMIT_BYTES`（2 MiB）、附件下载或二进制流时按块透传，不再全量缓冲入内存；小响应保留缓冲快速路径。
