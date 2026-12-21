---
type: notes
status: observed-2026-12-17
tags: [zeronews, tunnel, ga-admin-phone, blocked-quota]
description: ZeroNews 免费版控制台实测（2026-12-17）：账号未实名、免费档唯一隧道/客户端已被 dsh-mobile-plugin 占用，无法直接为 51775 新建映射
---

# ZeroNews 免费版接入核查（2026-12-17，只读观察）

## 结论（先说答案）
- **免费档配额已满，无法为 `127.0.0.1:51775` 直接新建隧道**：免费版「可创建隧道数=1、认证客户端数=1、域名总数=1」，当前账号已有 1 条隧道（目标 `127.0.0.1:51887`，即 dsh-mobile-plugin 的 relay LAN 端口）+ 1 台客户端。**本轮没有创建映射、没有删除/修改任何现有资源。**
- 该唯一隧道还处于「设备离线」状态，公网入口目前实际不可用（访问日志/流量本月 0 B）。
- 本机未安装 ZeroNews 客户端（`where.exe zeronews` 无结果；Program Files/AppData/ProgramData 无 zeronews 目录；无 zeronews 服务/进程），且账号「账号类型=未认证」。

## 1. 控制台观察（tab 698801579，user.zeronews.cc，均已登录）

### 账户 / 套餐 / 认证
| 项 | 值 |
|---|---|
| 账号 | 手机号 189****8021（我的账号页明文为本人手机号，此处脱敏）；用户ID [REDACTED]… |
| 当前空间 | Root WorkSpace；角色「我的」 |
| 当前套餐 | 免费 |
| 账号类型 | **未认证**（提供「个人认证」「企业认证」入口） |
| 账号密码 | 未设置（"设置密码"按钮）；登录方式为手机号/验证码 |
| 概览（12-17 20:00 更新） | 客户端 1（0 在线）；自定义域名 0；隧道 1；本月流量 0 B／免费版额度 |

### 免费档订阅权益（订阅与计费页抄录）
- 节点线路：多线节点
- 总带宽 1Mbps；单隧道带宽 1Mbps
- 月流量 1GB
- 单隧道最高并发数 5
- 认证客户端数 1 个
- 可创建隧道数 1 个
- 域名总数（子域与自有共享）1 个
- 端口资源数 1 个
- 访问日志保留 3 天
- 支持隧道协议：HTTPS；支持隧道模式：标准隧道
- 概览本月流量 0 B（免费版额度）

### 隧道管理（1 条）
| 字段 | 值 |
|---|---|
| 公网地址 | `https://[REDACTED]` |
| 协议 / 模式 | HTTPS / 标准隧道 |
| 状态 | 正常（条目未标"已禁用"） |
| 空间 | Root WorkSpace |
| 特性 | Raw |
| 带宽 | 1 Mbps |
| 设备 | GDIT90001（离线） |
| 内网服务 | `127.0.0.1:51887` |
| 创建时间 | 2026-12-03 11:11:16 |
| 页面统计 | 全部 1、标准隧道 1、LFS 隧道 0 |

> 判断：`127.0.0.1:51887` 与 `E:\AI_Project\deepseek-harness\.dsh\relay.json` 的 `lanPort: 51887` 一致 → 这条唯一隧道就是 dsh-mobile-plugin（DSH 手机插件）的映射。其公网域名与 relay.json 里的 `zeroNewsUrl`（`44855ace…hn.takin.cc`，已过期/旧）不一致；relay.json 的 `zeroNewsClientId: 07c8dd3f…` 也与控制台客户端 ID `[REDACTED]` 不同 → 历史注册信息已变化，relay.json 字段疑似陈旧。**不要据此把 dsh 的映射当"空闲"。**

### 关联客户端（1 台）
| 字段 | 值 |
|---|---|
| 名称 | GDIT90001 |
| ID | [REDACTED] |
| 空间 | Root WorkSpace |
| 类型 / 系统 / 架构 | Windows / amd64 |
| 状态 | **离线** |
| IP | 222.185.57.194 |
| 边缘节点 | zns1013.fzv2.zeronews.cc |
| 版本 / 资源版本 | 4.1.1 / 4.1.1 |
| 创建时间 | 2026-12-03 10:43:37 |

> 当前主机名是 `Vorhandenheit`，与客户端名 `GDIT90001` 不一致 → 这台客户端不是当前机器名的注册；另 `netstat` 证实本机 51775 在听（PID 34356）、51887 未在听。该客户端登记的是旧机器/旧安装，离线且在本机不存在。

### 自定义域名：0 个（「添加域名」为空态）
> 隧道用的 `*.hn.takin.cc` 是隧道默认子域，不计入「自定义域名」页；但套餐权益写明「域名总数（子域与自有共享）1 个」，隧道已占用 1 个子域 → 配额层面亦已占满。

### UI 操作记录（全部为只读/查看，无提交）
1. 在已登录 tab `698801579`（user.zeronews.cc）读取概览/订阅页。
2. 点击侧栏「隧道管理」→ 读列表（1 条）。
3. 点击侧栏「关联客户端」→ 读列表（1 台）。
4. 点击右上角账号下拉 → 「我的账号」→ 读账号信息（未认证）。
5. 点击侧栏「自定义域名」→ 读空列表。
6. 在隧道管理点开「添加隧道」抽屉查看表单字段后关闭（**未填写、未提交**）。
7. 在关联客户端打开「添加/认证设备」弹窗查看认证方式后关闭（**未点"重新生成AuthToken"**；AuthToken 值未抄录/未写入本文件）。
8. 点侧栏「快速开始」→ 切到 Windows 卡片查看官方安装指引。
9. 未关闭任何用户 tab、未删除/修改任何现有隧道/客户端/账号设置。

## 2. 本机客户端安装核查（实测）
- `where.exe zeronews` / `zeronews.exe` / `zn.exe` → 均无结果。
- 遍历 `C:\Program Files`、`C:\Program Files (x86)`、`%LOCALAPPDATA%`、`%APPDATA%`、`C:\ProgramData`（深度 4）找 `zeronews` 相关目录/文件 → 0 命中。
- `C:\Users\LEE\.zeronews`、`C:\Users\LEE\zeronews`、`C:\Users\Public\zeronews`、`C:\zeronews` 均不存在。
- Windows 服务/进程过滤 `zero|zn` → 无；注册表卸载项 → 无；计划任务 → 无。
- 端口：`0.0.0.0:51775` LISTENING（GA Admin PWA，PID 34356）；`51887` 未监听。
- **结论：本机当前没有 ZeroNews 客户端。**

### 官方安装方式（控制台「快速开始 → Windows」原文要点，未执行）
- 入口：控制台 https://user.zeronews.cc/setup → Windows 卡片；官方下载页 https://zeronews.cc/download
- 推荐「安装器安装」：下载 **Windows 安装器（x64）**（`zeronews-install.exe`，Windows 10+）→ 右键「以管理员身份运行」→ 在弹出授权页授权认证，无需 Token。安装目录默认当前用户下 `zeronews` 文件夹；安装器会自动下载客户端、完成授权并注册 Windows 服务。
- 备选「客户端安装包」/ 认证设备命令：控制台 关联客户端 → 添加/认证设备 显示 `zeronews authtoken <AuthToken>`（**AuthToken 属敏感凭据，本文不抄录**；官方 llms.txt 也建议绑定优先用 `zeronews login` 浏览器授权）。
- 添加隧道命令示例（快速开始页给出）：`zeronews.exe add https --local_ip=127.0.0.1 --port=<端口>`（在控制面创建一条隧道映射）。
- 官方 AI 安装规程：https://docs.zeronews.cc/raw/ai/zeronews-skills-setup.md （`npx skills add` → `zeronews-install-client` → `zeronews login` → `zeronews add`）。

## 3. 配额判断与可选方案（需用户决定）
**判断：当前免费档没有空位再建第 2 条隧道**（可创建隧道数=1，已被 dsh 的 51887 映射占用；认证客户端数=1 也已被 GDIT90001 占用）。另外账号「未认证」，正式启用/新建可能需先完成个人实名认证。

可选路径（本轮均未执行，等用户拍板）：
1. **复用/改造现有唯一隧道（不动配额、但要停用 dsh 映射）**：把现有隧道 `7fd9669f…hn.takin.cc` 的内网端口从 51887 改为 51775（控制台"编辑"）——等于牺牲 dsh 的 ZeroNews 映射；且客户端设备 GDIT90001 是离线旧机，需要在本机重新安装客户端并让它以同一客户端身份上线（不过免费档只允许 1 台认证客户端，新认证可能需先删旧设备——删除动作需用户同意）。
2. **升级 ZeroNews 付费套餐**（更多隧道/客户端数；早前调研 Pro 约 ¥22/月），保留 dsh 映射同时新建 `ga-admin-phone` → 127.0.0.1:51775。
3. **不动 ZeroNews**：继续用现有 Tailscale Funnel（`https://vorhandenheit.tail90036b.ts.net/`）或 Cloudflare Tunnel 方案（见 [[tunnel_alternatives_report]]、[[cf_tunnel_vs_zerotier_report]]）。
4. 若用户确认 dsh 不再需要 ZeroNews：停用 dsh 侧 `zeroNewsEnabled` 后，在控制台删除 dsh 隧道/客户端，再给 51775 新建 `ga-admin-phone`（本地 127.0.0.1:51775，HTTPS/标准隧道，随机 takin.cc 子域）→ 安装 Windows 安装器 → 授权登录 → 客户端上线。**本轮绝不自行删除 dsh 资源。**

## 4. 后续步骤（若用户选 1/2/4）
1. 先完成个人实名认证（账号类型 未认证）。
2. 本机安装 ZeroNews 客户端（控制台 快速开始 → Windows 安装器，管理员运行并授权）。
3. 确认客户端在线（控制台 关联客户端状态 = 在线）。
4. 在隧道管理创建/编辑隧道：协议 HTTPS、标准隧道、设备=在线客户端、内网 IP `127.0.0.1`、内网端口 `51775`、公网域名随机 takin.cc（或自定义前缀）。
5. 浏览器访问分配的 `https://<子域>.hn.takin.cc/healthz` 验 200，再验 `/manifest.webmanifest`、`/sw.js` 的 MIME 与 `/api/mobile-auth/login` 鉴权门。


## 5. 2026-12-17 20:15 执行结果（用户授权后，已落地并端到端验证）
- 控制台删除：旧隧道 `https://[REDACTED] -> 127.0.0.1:51887`（dsh）；旧客户端 `GDIT90001`（id [REDACTED]）。删除后账户 0 隧道/0 客户端。
- 本机安装：`C:\Users\LEE\zeronews\zeronews.exe` v4.1.3（下载自官方 Windows 包）；workdir `C:\Users\LEE\zeronews`（config.yml 等在此）。
- 登录：`zeronews login` 需 TTY（无 TTY 退出）；用 pywinpty（系统 Python 3.12 装有 winpty）在伪终端跑 login 生成 URL，浏览器点「确认授权」→ logged in，client_id `[REDACTED]`，设备名 `Vorhandenheit`。
- 启动：无管理员权限（`service install` Access denied）；用 WMI Win32_Process.Create 启动 `zeronews.exe start --workdir C:\Users\LEE\zeronews`，PID 18772，本地 API 127.0.0.1:37271；status: login true, connected true, endpoint_count 1。注意：未装 Windows 服务，重启后需手动/管理员安装服务来持久化。
- 新建隧道（CLI）：`zeronews add https --port=51775 --local_ip 127.0.0.1 --json`
  - tunnel_id `[REDACTED]`；endpoint_id `[REDACTED]`；type HTTPS / standard / raw；bw 1Mbps
  - 公网地址 `https://[REDACTED]`（根域 mn.takin.cc）-> 127.0.0.1:51775，status active
- 端到端实测：本地 `http://127.0.0.1:51775/healthz` 200；公网 `https://[REDACTED]/healthz` 200，body {"ok":true,"proxy":"ga-admin-mobile-pwa","version":"1.0.0","build":"r25b","auth_enabled":true,"security_warning":false,"security_message":"","upstream_ok":false}（upstream_ok=false 为服务自身字段，原样）。
- 控制台页面刷新后：概览 客户端 1（1 在线）/ 隧道 1；关联客户端 Vorhandenheit 在线；隧道管理 1 条正常；审计有 删除隧道/删除客户端/cli.login.confirm/客户端上线 记录。
- 实名认证：本轮未执行实名操作；此前账号页显示「未认证」。隧道创建与上线未被实名阻断（免费档权益正常）。


## 6. 2026-12-17 20:20 无管理员开机自启/守护（计划任务）已落地并实测
### 方案
- 守护脚本：`C:\Users\LEE\zeronews\zn_guard.ps1`（先探测 `127.0.0.1:37271` 是否监听；已监听→静默 exit 0；否则前台 `zeronews.exe start --workdir C:\Users\LEE\zeronews`，让任务生命周期=客户端进程生命周期；5 分钟周期触发在客户端退出后重新拉起）。
- 计划任务：`\ZeroNewsClient`（当前用户 LEE；LogonType=InteractiveToken、LeastPrivilege，无需密码/无需管理员；XML 存于 `C:\Users\LEE\zeronews\ZeroNewsClient.xml`，用 `schtasks /create /tn ZeroNewsClient /xml ... /f` 注册成功）。
  - 触发器：LogonTrigger（VORHANDENHEIT\LEE，登录时）+ TimeTrigger（StartBoundary 2026-12-17T00:00，Repetition PT5M，无限）。
  - 动作：`powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\Users\LEE\zeronews\zn_guard.ps1"`。
  - 设置：MultipleInstancesPolicy=IgnoreNew、ExecutionTimeLimit=PT0S、StartWhenAvailable=true、电池不限制。
- 启动文件夹未改动（未用快捷方式）；未安装 Windows 服务（仍需管理员）。
### 实测证据（时间均为本机）
1. 单实例行为：现有工具运行中再执行 `zeronews start` → 第二个进程先尝试连云 `dial tcp ...:60001` 随后 `Error: listen tcp 127.0.0.1:37271: bind: Only one usage...` rc=1 退出；原 PID 18772 的 connected 状态与端口不受影响。→ zeronews 本身不是干净的单实例锁，靠端口占用兜底；guard 用端口探测避免重复拨号。
2. 杀旧进程：确认 PID 18772（命令行含 `start --workdir`）精确 Stop-Process；之后无 zeronews 进程、37271 无监听。`schtasks /run /tn ZeroNewsClient` → ~1s 拉起 `zeronews.exe` PID 9572（父进程为 guard powershell），`status --json`: login:true, connected:true, endpoint_count:1；本地 healthz 200；公网 https://[REDACTED]/healthz 200 与本地同 JSON。任务状态 Running、LastTaskResult 267009（SCHED_S_TASK_RUNNING）、NextRunTime 20:20:00。
3. 单实例重复触发：任务运行中再次 `schtasks /run` → 提示 currently running，仍仅 1 个 zeronews（PID 9572）。
4. 模拟崩溃自动恢复：精确杀 PID 9572（20:18:22），任务状态变 Ready、无客户端；**未手动执行任何启动命令**，等到周期触发 20:20:01（LastRunTime），20:20:03 自动拉起新进程 PID 8628（父进程=计划任务启动的 powershell 35852），37271 监听；`status --json` connected:true / login:true / last_pong 20:20:03；本地 healthz 200；公网 200 与本地一致。NextRunTime 20:25:00。
### 边界/需注意
- 计划任务为 InteractiveToken：需用户 LEE 登录桌面会话才随登录触发（不登录不跑；非开机服务）。若需开机即跑，仍需管理员 `zeronews service install`。
- 守护只有"端口未监听才拉起"逻辑；若进程在但云端连接假死（端口仍在听），5 分钟触发不会重启它（zeronews 自身有重连逻辑；如遇假死可 `zeronews reload` 或手动杀进程等 ≤5 分钟）。
