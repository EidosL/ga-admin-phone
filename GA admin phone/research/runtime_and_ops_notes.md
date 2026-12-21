---
type: note
status: active
tags: [ga-admin-phone, ops, pwa, apk, autostart]
description: GA Admin 手机端运行态、51775 自启与端口、PWA/APK 演进及跨会话避坑速查
---
# GA Admin 手机端运行态与运维速查

## 1. 51775 服务、鉴权与登录自启（2026-12-21 最新）

- 启动入口：`E:\AI_Project\GenericAgent\temp\projects\ga-admin-mobile-pwa\server\run_mobile_token.bat`（读同目录 `.mobile_token`，勿用无鉴权的 `start-pwa.bat`）；静默包装：`server\start_mobile_hidden.vbs`（窗口样式 0、无明文）。
- 自启计划任务：`GA-Admin-Mobile-PWA`（`VORHANDENHEIT\LEE` 登录延迟 `PT15S`、`wscript.exe` 调用上述 VBS、允许电池/不限时、`MultipleInstances=Parallel`）；`ga-admin` 自带自启未改动。
- 端口排除坑：Windows 动态 TCP 端口起始已改为 `52000`（`num=13535`），避免 `51775` 落入动态排除段报 `WinError 10013`。
- 动态上游与环境坑：`app.py` 按 `runtime.local.json` 的 mtime 热重载上游，51775 可先于 `ga-admin` 启动；agent shell PATH 首位 GA `.venv` 缺 `uvicorn`，干净登录会话走系统 Python 3.12（含 `uvicorn 0.48.0`）。
- 验收口径：`/healthz` 的 `build` 字段硬编码 `r26`，判新代码须看静态文件指纹（如 `/sw.js` 当前 `CACHE_VERSION = 'ga-mobile-pwa-r40'`）；延迟基线别用 `/healthz`（上游探测 ~1.1s），用 `/`；局域网有线 IP `192.168.1.4/24`（监听 `0.0.0.0:51775`）。

## 2. 隧道与网络避坑速查

- Quick Tunnel：`api.trycloudflare.com` 直连限流 429 须走 Clash 代理；本机 DNS 间歇失败须代理或 `--resolve`；不支持 SSE、无 SLA、换址，仅适合临时演示；中断易留孤儿进程锁凭据文件。详见 [[cf_tunnel_vs_zerotier_report]] 与 [[tunnel_alternatives_report]]。
- ZeroTier：免费版实为 10 设备 / 1 网络；手机端抢 VPN 槽与 Clash 互斥。详见 [[cf_tunnel_vs_zerotier_report]]。
- ZeroNews：守护任务 `ZeroNewsClient` + `zn_guard.ps1`；具体配置与免费档限制见 [[zeronews_setup_notes]]。
- Cloudflare Named Tunnel / 自有域名路线与新网 NS 切换见 [[cloudflare_xinnet_domain_notes]]；Tailcat 与多隧道架构调查见 [[tailcat_and_tunnels_investigation]]。

## 3. Android APK 与 PWA 演进要点

- APK 壳：Capacitor 9.2.0 远程壳 + JDK21/SDK37；v2 去写死 URL 改 localStorage；v3 多电脑 profile hub；v4 树状工作区首页；v8 移除原生「⇄ 切换」悬浮钮并在 `GAHub` 新增 `openHub()` / `switchHost()`。路线评估见 [[android_app_assessment]]。改壳页须先 `npx cap copy android` 再跑 `build_apk.bat`，打完手动覆盖 `deliverables/GA-Admin-debug.apk`。
- PWA：真实会话端点 `/api/chat/sessions`（`/api/chats` 返回 404）；4 套温润双模色板（parchment / sage / oatmeal / sandstone，截图见 `deliverables/palette_verify/`）；r30 单连接直达 POST + 超时 GET 对账；当前 `sw.js` 为 `ga-mobile-pwa-r40`。
- 教程三件套位于 `deliverables/tutorial/`（对齐 v4 shell，含 8 步 `tutorial.json` 与 4 个 SVG）。

## 4. ICM 工作区避坑

- `android-app/build_apk.bat` 与 `android-app/android/local.properties` 写死自身绝对路径，移动 `android-app/` 必须同步改这两处。
- `project_memory.md` 为 GA 固定路径，勿移动。
- 2026-12-21 整理前全文快照：`_archive/project_memory_pre_consolidate_20261221.md`。

## 关联

- [[cf_tunnel_vs_zerotier_report]]
- [[tunnel_alternatives_report]]
- [[cloudflare_xinnet_domain_notes]]
- [[zeronews_setup_notes]]
- [[tailcat_and_tunnels_investigation]]
- [[android_app_assessment]]
