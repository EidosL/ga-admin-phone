---
type: research
status: done
tags: [tunnel, cloudflare, tailscale, zerotier, ga-admin-phone]
description: "Cloudflare Tunnel vs Tailscale Funnel vs ZeroTier 实测（2026-12-17）：手机免客户端访问选 CF Tunnel（演示 Quick Tunnel，长期 Named Tunnel+自有域名）"
---
# GA Admin PWA 手机访问方案实测报告：Cloudflare Tunnel vs Tailscale Funnel vs ZeroTier

日期：2026-12-17 ｜ 环境：Windows 本机（系统代理 ProxyEnable=1 → Clash 127.0.0.1:7890），本地 GA Admin PWA 服务 http://127.0.0.1:51775（build r25b）

## 0. 结论先行

| 方案 | 手机端是否需装客户端 | 免费额度 | 本机实测 TTFB（/） | 适合本项目？ |
|---|---|---|---|---|
| **Cloudflare Quick Tunnel** | 否（纯浏览器 HTTPS） | 完全免费 | 直连 med 980ms / Clash med 760ms | ✅ 临时演示可用 |
| **Cloudflare Named Tunnel** | 否 | Zero Trust Free（50 用户）免费，需自有域名 | 同上（架构相同） | ✅✅ 长期首选 |
| **Tailscale Funnel** | 否（访问端纯浏览器） | Personal 免费（100 设备） | 直连 med 2110ms / Clash med 2770ms（波动大） | ⚠️ 已开通可用，但延迟高且抖动 |
| **ZeroTier** | **是**（手机需装 App 并加入网络） | Free：10 设备 / 1 网络 / 非商用 | 不适用（P2P L2 VPN，非公网 HTTPS） | ❌ 与 Clash 抢 Android VPN 槽位 |

**推荐**：手机浏览器直接访问 GA Admin PWA → 用 Cloudflare Tunnel。演示用 Quick Tunnel（零成本零账号）；长期用 Named Tunnel + 自有域名（免费，支持 WebSocket/SSE，域名固定）。ZeroTier 不适合此场景。

## 1. ZeroTier 调研（zerotier.com/pricing，本轮实抓）

- **免费版（Personal/Free）**：10 台设备、1 个网络、非商用。（注意：旧记忆写的"25 台"有误，以官网当前页面为准。）
- **架构**：P2P mesh L2 VPN。手机必须装 ZeroTier App 并加入网络才能访问节点——**占用 Android 系统 VPN 槽位（VpnService），与 Clash 冲突**，二者只能活一个。
- **官网可达性实测**（3 轮）：
  - 直连：TTFB avg 1420ms，Total avg 2190ms（经 CF 162.159.x，3/3 OK）
  - 走 Clash：TTFB avg 1127ms，Total avg 1633ms（3/3 OK）
- 结论：ZeroTier 解决的是"设备组网"，不是"公网发布 PWA"；对本项目（手机免客户端访问）不合适。

## 2. Cloudflare Tunnel 实测（本轮完整跑通）

### 2.1 Quick Tunnel 开通流程（已验证可复用）
1. `POST https://api.trycloudflare.com/tunnel`（**必须走 Clash 代理**，见 2.4 坑）→ 返回 `{id, account_tag, secret}`
2. 写凭据 JSON：`{"AccountTag":..., "TunnelSecret":..., "TunnelID":...}`
3. `cloudflared tunnel --no-autoupdate --protocol http2 --edge-ip-version 4 --credentials-file <json> --url http://127.0.0.1:51775 run <id>`
4. ~3.8s 注册成功，接入 LAX 边缘（lax12/lax13，198.41.192.27 / 198.41.200.73），拿到随机域名 `https://<随机词>.trycloudflare.com`

### 2.2 端到端测速（8 轮/组，cloudflared 客户端出口 → CF 边缘 → 隧道 → 本机 51775）
| 路径 | 端点 | TTFB avg | TTFB med | Total med | 成功率 |
|---|---|---|---|---|---|
| 直连（--noproxy，边缘 IP 104.16.230.132） | / | 1055ms | **980ms** | 987ms | 8/8 |
| 走 Clash | / | 1074ms | **760ms** | 760ms | 8/8 |
| 直连 | /healthz | 2351ms | 2209ms | 2209ms | 8/8 |
| 走 Clash | /healthz | 2777ms | 2702ms | 2702ms | 8/8 |

注：/healthz 慢是因为**源站自身 healthz 处理就要 ~1060ms**（内部 upstream 检查），不是隧道问题；测延迟请用 /（本机 / TTFB 仅 ~1.5ms）。

### 2.3 Quick vs Named Tunnel 限制（docs 核实）
- Quick Tunnel：随机域名重启即变、**200 并发 in-flight 上限**、**不支持 SSE**、无 SLA → 只适合临时演示。
- Named Tunnel：Zero Trust Free 计划免费（50 用户），需域名托管到 Cloudflare DNS；支持 WebSocket/SSE；域名固定 → 长期方案。

### 2.4 踩坑记录
- **api.trycloudflare.com 对直连出口限流**：本机直连出口 163.125.210.60 返回 `429/1015`；改走 Clash（出口 211.20.157.163）即成功。开通 Quick Tunnel 必须 `-x http://127.0.0.1:7890`。
- 中断的 cloudflared 会残留孤儿进程并锁住临时凭据文件；重跑前先 `tasklist` 核查并按命令行确认 PID 后精确 kill。

## 3. Tailscale Funnel 实测（已开通：vorhandenheit.tail90036b.ts.net）

- DNS 解析：本机 MagicDNS 解析器返回 100.125.242.65；公共 DNS 返回 185.40.234.x；实测公网边缘 IP **185.40.234.37**（直连测试需 `--resolve` 固定）。
- 测速（8 轮，端点 /）：
  - 直连到 185.40.234.37：TCP avg 271ms，TLS(cum) avg 1718ms，**TTFB avg 2367ms / med 2110ms**
  - 走 Clash → 公网 IP：**TTFB avg 2930ms / med 2770ms**
  - 早前一轮 /healthz 走 Clash 曾测得 TTFB avg 455ms —— **Funnel 延迟抖动极大**（中继路径不稳定），不同时段差 5 倍。
- 访问端无需装客户端（浏览器打开即可），但本机到 Funnel 边缘的延迟整体高于 Cloudflare 边缘，且波动大。

## 4. 清理核验（本轮收尾）
- cloudflared：测试进程（PID 17000）已 terminate（exit 1 为正常退出码），`tasklist` 确认无残留；中断轮孤儿 PID 34188 已按命令行核实后 kill。
- 临时凭据文件 cf_qt_*.json 已全部删除（含中断轮遗留）。
- 本地 51775 /healthz 与 Funnel 公网 /healthz 均返回 `ok:true, build r25b`，服务未受影响。

## 5. 建议行动
1. **立即可用**：需要给手机演示时，跑 Quick Tunnel 脚本（走 Clash 开通），发随机域名链接。
2. **长期**：注册 Cloudflare Zero Trust Free + 自有域名，建 Named Tunnel，配固定子域名（如 admin.<域名>），PWA 直接安装到手机主屏。
3. ZeroTier 仅在未来需要"多设备内网组网"时再考虑，且要与 Clash 做 VPN 槽位互斥规划。

## 6. 补充实测（本轮收尾，2026-12-17）

### 6.1 PWA HTTPS 适配（经 Quick Tunnel 实证）✅
单条 Quick Tunnel 指向 GA :51775，客户端走 Clash（远程 DNS），全部 200：
- `GET /manifest.webmanifest` → **`application/manifest+json`** ✓（PWA 可安装性要求的 MIME）
- `GET /sw.js` → **`application/javascript`** ✓（Service Worker 注册要求的精确 MIME）
- `GET /api/mobile-auth/status` → 200 application/json
- `POST /api/mobile-auth/login`（空包）→ **401 `{"error":"mobile_auth_required"}`**（鉴权门经隧道正常）

结论：GA PWA 可经 Quick/Named Tunnel 的 HTTPS 正常加载与安装（manifest/SW 的 MIME 均正确，secure context 满足）。

### 6.2 SSE 经 Quick Tunnel
临时源站（python http.server，`text/event-stream`，1 event/s）经 Quick Tunnel：客户端 8s 窗口收到 **0 个 data 事件**（连接建立但无流式数据）——与 docs「Quick Tunnel 不支持 SSE」一致。Named Tunnel 支持 SSE（docs）。

### 6.3 吞吐 / WS（未干净测得，诚实说明）
- **吞吐**：临时源站经隧道返回 0 字节（疑为 python http.server 与 cloudflared 交互问题；指向 GA uvicorn 的隧道数据路径已验证正常，见 6.1）。非决策关键项，未纳入结论。
- **WS 握手**：经代理仅捕获到 CONNECT `200`，未拿到源站 101/401（GA `/api/ws-echo` 经鉴权门/上游代理，结果不确定）。docs 明确 Tunnel 支持 WebSocket。

### 6.4 网络路径要点（可复用）
- **开通** Quick Tunnel：`POST api.trycloudflare.com/tunnel` 必须走 Clash（直连出口被限流 429/1015）。
- **客户端访问**随机 `*.trycloudflare.com` 子域：本机 DNS 解析间歇性失败（`Could not resolve host`），客户端 curl 须走 Clash（`-x http://127.0.0.1:7890`，远程 DNS）；或 `--resolve <host>:443:104.16.230.132` 直连。
- cloudflared 注册很快（本轮 1.2–1.6s，接入 LAX 边缘）。

## 关联
- [[tunnel_alternatives_report|穿透替代方案调研]] — 全景对比与排序
- [[cloudflare_xinnet_domain_notes|新网域名×CF Named Tunnel]] — 自有域名落地路线
- [[zeronews_setup_notes|ZeroNews 免费版核查]] — 免费额度已被占满
