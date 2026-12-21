# GA Admin Phone — 手机版 PWA + Android APK

把本地 **ga-admin** Web 服务（默认 `http://127.0.0.1:51772`）反向代理到手机端：

- **PWA**：`server/app.py`（FastAPI + uvicorn）监听 `0.0.0.0:51775`，托管 `web/` 前端并转发上游 API / WebSocket / SSE。
- **Android APK**：Capacitor 9 远程壳，打开后是「我的电脑」服务器配置中心（在 App 内填服务器地址与口令），WebView 加载对应服务器的 PWA。

> 本仓库只含代码与文档，不含任何真实 token、口令、域名或本机路径。
>
> **衍生项目声明**：本项目是上游项目 [GenericAgent-Admin](https://github.com/Fwind43/GenericAgent-Admin)（作者 Fwind43）的衍生 / 配套项目——它只提供手机端的反代服务、Web 前端与 Android 壳，上游 Web 服务（ga-admin）本身由上游项目提供。详见文末「致谢 / 上游项目」。

## 界面预览

以下截图使用本地 Mock 数据（演示会话 / 演示模型），不含真实服务器信息。

| 对话 | 登录 |
|---|---|
| ![对话页](docs/screenshots/chat.png) | ![登录](docs/screenshots/login.png) |

| 更多 | 我的电脑（APK 壳） |
|---|---|
| ![更多页](docs/screenshots/more.png) | ![我的电脑](docs/screenshots/hub.png) |

## 快速开始

### 1. PWA（推荐）

需要 Python 3.11+，并安装依赖（`server/app.py` 仅依赖以下 4 个包，仓库不附带 `requirements.txt`）：

```bash
pip install fastapi uvicorn httpx websockets
```

克隆后在 `server/` 目录启动：

```bat
cd server
start_mobile.bat            :: 默认 0.0.0.0:51775，无口令
start_mobile.bat 51776      :: 换端口
start_mobile.bat 51776 <口令> :: 端口 + 口令
```

或直接运行：

```bat
python server\app.py
```

可选环境变量（命令行参数优先于环境变量）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `GA_MOBILE_HOST` | `0.0.0.0` | 监听地址 |
| `GA_MOBILE_PORT` | `51775` | 监听端口 |
| `GA_MOBILE_TOKEN` | 空 | 设置后开启口令鉴权（见下） |
| `GA_UPSTREAM_URL` | `http://127.0.0.1:51772` | 上游 ga-admin 地址；**显式设置则关闭自动发现** |
| `GA_RUNTIME_JSON` | （空） | 运行时发现文件路径；未设置时自动发现关闭，退回默认上游 |
| `WEB_DIR` | `../web`（相对 `server/`） | 前端目录 |
| `PYTHON_EXE` | `python` | `restart_mobile.bat` 使用的解释器 |

**上游自动发现**：当未显式设置 `GA_UPSTREAM_URL` 时，服务会按文件 mtime 热重载 `GA_RUNTIME_JSON` 指向的 `runtime.local.json`，读取其中的 `url`（如 `http://127.0.0.1:<port>`）或 `port` 字段；文件缺失或无效时退回 `http://127.0.0.1:51772`。

### 2. 口令鉴权

设置 `GA_MOBILE_TOKEN`（或用 `start_mobile.bat <端口> <口令>`）后，除登录页、`/healthz`、`/manifest.webmanifest`、`/sw.js` 等豁免路径外，所有请求需带口令：

- 请求头 `X-Mobile-Token: <口令>`；
- 或登录接口 `POST /api/mobile-auth/login` 换取 `ga_mobile_token` Cookie；
- 或查询参数 `mobile_token`。

配套脚本：

| 脚本 | 作用 |
|---|---|
| `server/start_mobile.bat` | 启动（支持端口/口令参数） |
| `server/stop_mobile.bat [端口]` | 按监听端口精确杀掉该 PID |
| `server/restart_mobile.bat` | 读取 `.mobile_token`（首行）后重启 |
| `server/run_mobile_token.bat` | 读取 `.mobile_token` 后前台运行 |

`.mobile_token` 不入库（已在 `.gitignore` 中）。

### 3. Android APK

前提：JDK 21 + Android SDK。`android-app/build_apk.bat` 按以下顺序解析工具链：

1. 已设置的 `JAVA_HOME` / `ANDROID_HOME`；
2. 脚本同级的便携工具链：`toolchain\jdk21\jdk-*`、`toolchain\android-sdk`。

```bat
cd android-app
build_apk.bat
```

构建日志写入 `build.log`，成功后生成 `build.done`；产物为标准 Gradle Debug APK：`android\app\build\outputs\apk\debug\app-debug.apk`。

App 首次打开是服务器配置中心：填入服务器地址（如 `http://<你的电脑局域网 IP>:51775`）与口令后保存，App 会探测服务器并加载其 PWA。

## 目录结构

```
README.md                 本文件
.gitignore
LICENSE
server/                   反向代理 / PWA 宿主（FastAPI）
  app.py                  代理、鉴权、静态托管、SSE/WebSocket 转发
  start_mobile.bat / stop_mobile.bat / restart_mobile.bat / run_mobile_token.bat
web/                      PWA 前端（原生 JS，无构建步骤）
  index.html              入口（#/chat、#/overview、#/ops、#/files、#/more）
  src/                    core/（api、theme、路由）+ views/（聊天/总览/运维/文件/更多）
  manifest.webmanifest    PWA 清单；sw.js 为 Service Worker
  icons/                  PWA 图标
android-app/              Capacitor 9 远程壳
  capacitor.config.json   appId: com.gaagent.gadmin，webDir: shell
  shell/index.html        「我的电脑」服务器配置中心（localStorage 保存配置）
  android/                Gradle 工程（MainActivity：探测、Cookie 注入、WebView）
  build_apk.bat           Debug APK 构建脚本
tutorial/                 安装配置教程（脱敏）
  index.html              人类阅读版；AGENT_QUICKSTART.md 为命令优先版
  tutorial.json           结构化步骤（与前两者同构）
theme_concepts.html       亮/暗 × 色板（parchment/sage/oatmeal/sandstone）概念对比页
```

## 功能一览

- **聊天**：与上游 Agent 对话，SSE 流式输出；**总览**：状态与指标；**运维**：服务控制；**文件**：文件浏览；**更多**：设置入口。
- **主题**：亮/暗双轴 × 四种低饱和色板（parchment / sage / oatmeal / sandstone），前端本地持久化。
- **安全**：口令鉴权（Header / Cookie / 查询参数，constant-time 比较）、仅允许转发到本地上游、受信任代理校验。

## 常见问题

- **端口被占用**：换端口启动，例如 `start_mobile.bat 51776`，或先用 `stop_mobile.bat [端口]` 停掉旧进程。
- **手机打不开 / 连接超时**：确认手机与电脑在同一局域网、电脑防火墙放行监听端口，并使用电脑的局域网 IP（不要用 `127.0.0.1`）。
- **页面提示需要访问令牌**：服务端设置了 `GA_MOBILE_TOKEN` 时，首次访问会弹出登录框；输入口令后以 Cookie + 本地存储保存。忘记口令时，用 `server/run_mobile_token.bat` 读取 `.mobile_token` 首行。
- **上游数据不更新**：未设置 `GA_UPSTREAM_URL` 时服务依赖 `runtime.local.json` 自动发现；确认该文件存在且 `url`/`port` 正确，或显式设置 `GA_UPSTREAM_URL`（显式设置会关闭自动发现）。
- **APK 构建失败**：检查 JDK 21 与 `ANDROID_HOME`（或 `android-app/toolchain/` 便携工具链）是否就绪；构建日志见 `build.log`。
- **改了前端不生效**：前端无构建步骤，刷新浏览器即可；APK 壳加载的是远程 PWA，重新构建 APK 只在壳代码变化时才需要。

## 贡献

欢迎提 Issue 与 Pull Request。提交前请确保：

- 不提交任何真实 token、口令、域名、局域网地址或本机路径；
- 修改 `server/app.py` 后本地启动验证一次（`python server\app.py`）；
- 截图或文档示例只用演示数据。

## 致谢 / 上游项目

本项目是**衍生 / 配套项目**，建立在上游项目之上：

| 项目 | 作者 | 链接 | 备注 |
|---|---|---|---|
| [GenericAgent-Admin](https://github.com/Fwind43/GenericAgent-Admin) | Fwind43 | https://github.com/Fwind43/GenericAgent-Admin | 上游 ga-admin Web 服务本体；本项目在其上层做反代、手机前端与 APK 壳。核实于 2026-12-21：最新 tag `v0.4.11`，仓库未设置独立站点（homepage 为空），亦未附 LICENSE 文件。 |
| [GenericAgent](https://github.com/Lsdefine/GenericAgent) | Lsdefine | https://github.com/Lsdefine/GenericAgent | 上游的上游：GA Agent 本体，GA Admin 是其管理界面。 |

- 本仓库的代码（`server/`、`web/`、`android-app/`）为原创，未复制上游源码；上游的许可状态请以其仓库为准，本仓库的 MIT 许可（见 `LICENSE`）仅覆盖本仓库内容。
- 上游更新时，本项目可能需要跟随其 API 变化调整反代 / 前端；遇到上游接口问题请先到上游仓库反馈。

## 教程

- 人类版：`tutorial/index.html`
- Agent 命令优先版：`tutorial/AGENT_QUICKSTART.md`
- 结构化步骤：`tutorial/tutorial.json`
