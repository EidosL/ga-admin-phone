# GA Admin 手机版 · Agent 快速执行手册

> 面向自动化 Agent 的命令优先版本。人类阅读版见 `index.html`，结构化步骤见 `tutorial.json`（三者同构）。
> 本手册已脱敏，所有域名、设备名、路径、客户端 ID 与令牌均使用通用占位符。

## 关键事实速查

| 项 | 值 |
|---|---|
| 移动反代服务目录 | `<YOUR_GA_DIR>\ga-admin-mobile-pwa\server\`（Python `app.py`） |
| 服务监听 | `127.0.0.1:51775`，上游 `127.0.0.1:51772`（ga-admin） |
| 启动 | `server\run_mobile_token.bat`（读 `.mobile_token` 第一行为口令，日志 `mobile_run.log`） |
| 停止 | `server\stop_mobile.bat`（精确杀 51775 端口进程） |
| 口令文件 | `server\.mobile_token`（第一行=访问口令；缺失则新建） |
| 健康检查 | `http://127.0.0.1:51775/healthz` → `ok/auth_enabled/upstream_ok` 均应为 true |
| APK | `GA-Admin-debug.apk`，包名 `com.gaagent.gadmin`，minSdk 26（Android 8.0+），debug v2 签名，界面为树状「我的电脑」列表（展开行可查看工作区/项目） |
| 明文流量 | APP WebView cleartext=false，服务器地址必须 `https://` |

## 公网接入方案对比（三选一）

| 方案 | 架构性质 | 公网地址示例 | 成本/配额 | 手机侧要求 |
|---|---|---|---|---|
| **方案 A：Tailscale Funnel** | Tailscale 官方边缘代理 | `https://your-device.your-tailnet.ts.net` | 免费（Personal 计划） | 无需装 App（直接 HTTPS） |
| **方案 B：ZeroNews（托管穿透）** | **官方托管边缘节点**（非自建云端服务器）+ 本机 local 客户端 | `https://your-tunnel.zeronews.cc` | 免费档：1 隧道/1 客户端/1 域名/1Mbps/1GB 月流量/并发 5；Pro 约 ¥22/月 | 无需装 App（直接 HTTPS） |
| **方案 C：自建云端服务器（FRP + VPS + Caddy）** | **独立自建公网中转**（数据不经第三方托管穿透） | `https://ga.example.com` | 轻量 VPS 约 ¥60–200/年 + 自有域名 | 无需装 App（直接 HTTPS） |

## 通用步骤（步骤 3：Windows 启动 51775 移动服务）

```powershell
# 1. 口令：确保 server\.mobile_token 存在且第一行非空（Agent 勿回显口令内容）
Test-Path "<YOUR_GA_DIR>\ga-admin-mobile-pwa\server\.mobile_token"
# 缺失时生成（24位随机）：
-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 24 | ForEach-Object {[char]$_}) | Set-Content "<YOUR_GA_DIR>\ga-admin-mobile-pwa\server\.mobile_token"

# 2. 启动服务（前台窗口保持；或双击 run_mobile_token.bat）
Start-Process "<YOUR_GA_DIR>\ga-admin-mobile-pwa\server\run_mobile_token.bat"

# 3. 本机健康检查（三项必须全 true）
curl http://127.0.0.1:51775/healthz
# 期望: {"ok":true,...,"auth_enabled":true,...,"upstream_ok":true}
```

## 方案 A：Tailscale Funnel（步骤 4A）

```powershell
# 前置：Tailscale 已登录 + Admin Console → DNS 已开 MagicDNS 与 HTTPS Certificates
# Tailscale CLI 默认路径：C:\Program Files\Tailscale\tailscale.exe
& "C:\Program Files\Tailscale\tailscale.exe" funnel --bg 51775
& "C:\Program Files\Tailscale\tailscale.exe" funnel status
# 期望: 输出 https://your-device.your-tailnet.ts.net，proxy → http://127.0.0.1:51775

# 公网验证（含 TLS 握手数秒属正常）
curl https://your-device.your-tailnet.ts.net/healthz
# 期望: HTTP 200 且 body 含 "ok":true

# 取消映射：
# & "C:\Program Files\Tailscale\tailscale.exe" funnel reset
```

## 方案 B：ZeroNews 托管穿透 + 本机 local 客户端与守护（步骤 4B）

> 说明：ZeroNews 走的是**官方托管边缘节点**（非自建云端服务器），本地只运行 `zeronews.exe` 客户端。免费档限制：1 条隧道、1 台认证客户端、1 个域名（子域与自有共享）、1Mbps 带宽、月流量 1GB、单隧道最高并发 5、访问日志保留 3 天；正式/长期使用可能需个人实名认证。

```powershell
# 1. 下载安装官方 Windows 客户端到 %USERPROFILE%\zeronews\zeronews.exe
#    或运行官方安装器（需管理员权限以自动注册 Windows 服务）

# 2. 登录绑定（会打开浏览器授权页面；无 TTY 环境需在伪终端中运行）
"%USERPROFILE%\zeronews\zeronews.exe" login
# 绑定成功后记录生成的 client_id：<YOUR_CLIENT_ID>

# 3. 创建 HTTPS 隧道映射到本机 127.0.0.1:51775
"%USERPROFILE%\zeronews\zeronews.exe" add https --local_ip=127.0.0.1 --port=51775 --json
# 期望输出公网地址，如：https://your-tunnel.zeronews.cc

# 4. 启动客户端（前台/测试）并查看状态（本地管理端口为 127.0.0.1:37271）
"%USERPROFILE%\zeronews\zeronews.exe" start --workdir "%USERPROFILE%\zeronews"
"%USERPROFILE%\zeronews\zeronews.exe" status --json
# 期望：login:true, connected:true, endpoint_count:1

# 5. 验证公网可达
curl https://your-tunnel.zeronews.cc/healthz
# 期望: HTTP 200 且 body 含 "ok":true
```

### 无管理员权限下的守护脚本与计划任务（`\ZeroNewsClient`）

1. 在 `%USERPROFILE%\zeronews\zn_guard.ps1` 创建守护脚本：
   ```powershell
   $listening = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 37271 -State Listen -ErrorAction SilentlyContinue
   if ($listening) { exit 0 }
   & "$env:USERPROFILE\zeronews\zeronews.exe" start --workdir "$env:USERPROFILE\zeronews"
   ```
2. 注册当前用户计划任务 `\ZeroNewsClient`（`InteractiveToken`、`LeastPrivilege`，无需密码/无需管理员）：
   - 触发器：`LogonTrigger`（当前用户登录桌面时）+ `TimeTrigger`（每 5 分钟重复 `PT5M`，无限）。
   - 动作：`powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%USERPROFILE%\zeronews\zn_guard.ps1"`
   - 设置：`MultipleInstancesPolicy=IgnoreNew`、`ExecutionTimeLimit=PT0S`、`StartWhenAvailable=true`。
   - 注册命令示例：`schtasks /create /tn ZeroNewsClient /xml "%USERPROFILE%\zeronews\ZeroNewsClient.xml" /f`
3. 边界提示：
   - 计划任务为 `InteractiveToken`，**需登录桌面会话后触发**（非开机即跑服务）；如需开机即跑，须以管理员身份执行 `zeronews service install`。
   - 守护仅检测 `127.0.0.1:37271` 端口未监听才拉起；若进程在但云端连接假死（端口仍在听），可执行 `zeronews reload` 或手动结束进程后等待 ≤5 分钟自动恢复。

## 方案 C：自建云端服务器（FRP + 轻量 VPS + Caddy 自动 HTTPS）（步骤 4C）

> 说明：这是**独立自建公网中转方案**，数据不经第三方托管穿透。轻量 VPS 新客促销约 60–200 元/年（带宽通常 3–6Mbps，以实际价格为准）。国内 VPS 以自有域名提供 80/443 web 服务原则上需 ICP 备案；域名未备案可选香港/新加坡区域 VPS（免备案、延迟略高）。

架构：`手机 APP/浏览器` --HTTPS--> `ga.example.com (Caddy 自动 TLS)` --> `VPS frps (127.0.0.1:8080)` <--加密隧道-- `本机 frpc` --> `127.0.0.1:51775` --> `127.0.0.1:51772`。

### 1. VPS 端配置（Linux，systemd 保活）

- DNS：将 `ga.example.com` 的 A 记录指向 `<VPS_PUBLIC_IP>`。
- 防火墙放行：`443/tcp`（HTTPS）、`80/tcp`（ACME 证书签发与 HTTP 跳转）、`7000/tcp`（frps 控制端口）。`vhostHTTPPort` 仅绑 `127.0.0.1`，不对外开放。
- `frps.toml` 示例：
  ```toml
  bindPort = 7000
  vhostHTTPPort = 8080
  vhostHTTPAddr = "127.0.0.1"
  auth.method = "token"
  auth.token = "<YOUR_FRP_TOKEN>"
  ```
- `Caddyfile` 示例（自动申请并续期 Let's Encrypt TLS 证书）：
  ```caddyfile
  ga.example.com {
      reverse_proxy 127.0.0.1:8080
  }
  ```
- 用 `systemd` 托管 `frps` 与 `caddy` 并设开机自启。

### 2. 本机 Windows 端配置（`frpc.toml`）

```toml
serverAddr = "<VPS_PUBLIC_IP>"
serverPort = 7000
auth.method = "token"
auth.token = "<YOUR_FRP_TOKEN>"

[[proxies]]
name = "ga-admin-pwa"
type = "http"
localIP = "127.0.0.1"
localPort = 51775
customDomains = ["ga.example.com"]
```

- 前台测试：`frpc.exe -c frpc.toml`；长期运行建议用 Windows 服务（如 NSSM）或计划任务保活。
- 安全提醒：保留本机 `server\.mobile_token` 口令门禁；`auth.token` 使用强随机字符串且不提交到公开仓库。

### 3. 验证公网可达

```powershell
curl https://ga.example.com/healthz
# 期望: HTTP 200 且 body 含 "ok":true（确认 TLS 证书有效，无警告）
```

## 手机端（人工或 ADB）

1. 传 `GA-Admin-debug.apk` 到 Android 8.0+ 手机，允许未知来源安装。
2. 当前 APK（树状「我的电脑」版）：首启即「我的电脑」列表页 → 点右上角「+ 添加电脑」→ 填名称 / 所选方案的 `https://` 地址（Tailscale Funnel、ZeroNews 或 `https://ga.example.com`） / `.mobile_token` 口令（可留空）/ 设为默认 → 「保存」；列表自动探测在线状态（在线/离线/检测中…/未检测），点电脑行展开可查看该电脑的工作区/项目（失败提示「无法获取工作区（口令错误或离线）」），点「进入」或项目/「未分组」自动登录打开该电脑。
3. 从旧版（单地址设置页）升级：旧地址首次启动自动迁移为默认 profile（★，口令为空需补填）；远端页面右下角有「⇄ 切换电脑」悬浮按钮回列表，系统返回键按历史回退。

## Agent 红线

- 不修改服务源码、APK、Tailscale 账号设置；只执行启动/停止、隧道配置与验证。
- `.mobile_token`、`auth.token`、ZeroNews `AuthToken` 内容不回显到日志、不上传、不写入任何产出文件。
- `tailscale` 命令找不到时立即改用全路径 `C:\Program Files\Tailscale\tailscale.exe`，不要反复重试裸命令。
- 验证以 `verify` 字段为准（见 `tutorial.json`），端口 LISTENING ≠ 服务健康，必须过 healthz 三字段。
