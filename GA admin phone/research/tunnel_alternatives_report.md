---
type: research
status: done
tags: [tunnel, research, pricing, ga-admin-phone]
description: "除 Tailscale/ZeroNews 外的内网穿透替代方案全景、定价与排序（2026-12-17），含 dsh 截图 6 种连接方式归属"
---
# 穿透替代方案调研报告：让国内手机稳定访问 GA Admin 手机 PWA（127.0.0.1:51775）

- 日期：2026-12-17
- 任务：① 调研「除 Tailscale Funnel / ZeroNews 之外，还有什么能让国内手机稳定访问本机 51775 的 GA Admin 手机 PWA 的公网 HTTPS 内网穿透方案」；② 核实参考项目截图里几种连接方式是什么、能否用于我们的 PWA。
- 用户硬约束（来自 project_memory.md 与历史会话）：手机 Android + Clash 常驻（VPN 槽被占，**不能装任何 VPN 类客户端**：Tailscale/ZeroTier/tailcat 类 App 都不行）；已有域名（网站/邮箱在用，可加子域）；已决定采用 Cloudflare Tunnel；PWA 已打包 APK v3（Capacitor 远程壳，profile hub），浏览器与 APK 都要求**固定地址的公网 HTTPS**。

## 0. 结论速览

| 排序 | 方案 | 成本 | 地址固定 | 手机侧要求 | SSE/WS | 关键前提 |
|---|---|---|---|---|---|---|
| 1 | Cloudflare Named Tunnel + 自有域名子域 | $0（Zero Trust Free） | ✅ | 无（浏览器/APK 直连，Clash 保可达） | ✅（实测） | 域名 zone 托管到 CF |
| 2 | FRP 自建 + 国内轻量 VPS + Caddy | ~60–200 元/年（VPS 新客价，需实测） | ✅ | 无 | ✅ | VPS 运维；域名 web 服务涉备案（见 2.2） |
| 3 | cpolar 基础版 / natapp VIP_1 | 99 元/年 / 9 元/月 | ✅（保留/固定子域） | 无 | ✅（HTTP 隧道） | 实名注册；免费版换址不可长期用 |
| 4 | ZeroNews 个人 Pro | 22 元/月连续包月 | ✅（自定义子域） | 无 | ✅ | 实名；免费 1 映射已被 DSH 占用 |
| 5 | IPv6 直连 | $0 | ✅（DDNS） | 无 | ✅ | 家庭 IPv6 + 防火墙 + 证书，需实测；作补充 |
| ❌ | tailcat / P2P / 设备连接（截图项目通道） | — | — | **需手机装客户端 App** | — | 对「普通浏览器访问 PWA」不适用 |
| ❌ | 花生壳 | 1299 元/年起（企业向） | ✅ | 无 | ✅ | 性价比低 |
| 基线 | Tailscale Funnel（现状） | $0 | ✅ | 无 | ✅ | 用户实测不稳定，留作备用 |

一句话结论：**首选仍是已决策的 Cloudflare Named Tunnel + 自有域名子域（免费、固定地址、支持 SSE、手机零客户端）；想要完全自主可控就 FRP + 国内 VPS；不想碰域名 DNS 就买 cpolar/natapp 的付费固定域名档。截图项目（dsh-mobile-plugin）的 tailcat/P2P/设备连接通道都要求手机端装 App，对「浏览器直接打开 PWA」这个需求不适用。**

## 1. 截图项目核查：dsh-mobile-plugin（DeepSeek Harness 手机插件）

截图来源判定：不是 GA Admin 本体（ga-admin exe 二进制中无「设备连接/没会合/对称 NAT」等 UI 字符串），而是 DeepSeek Harness 的 **dsh-mobile-plugin**（GitHub: WNLUO/dsh-mobile-plugin，MIT，~989 stars）的「连接状态」页。用户机器 `E:\AI_Project\deepseek-harness\.dsh\` 已装该插件，relay.json 显示 `zeroNewsEnabled=true` 且已绑定一条 ZeroNews 隧道（`https://[REDACTED]`），另有 tailcatState 字段——截图里的「ZeroNews / Tailcat 隧道 / P2P 隧道 / IPv6 直连 / 内网」与该项目 README 的连接方式清单逐一对应。

源码核实（本地留档：`temp/projects/GA admin phone/_archive/scratch/dsh-plugin/`，2026-12-17 抓取）：

| 截图连接方式 | 是什么（源码依据） | 能否给我们的 PWA 提供公网 HTTPS（普通浏览器/APK WebView）？ |
|---|---|---|
| 设备连接（relay v2） | 项目运营的默认中转；deviceKey 派生会话密钥逐请求加密，中转只转发密文（README「安全与隐私」节） | ❌ DSH App ↔ 插件的 app-to-app 加密通道，普通浏览器无法接入 |
| 内网（LAN） | 同网段直连插件端口 51887 | ⚠️ 仅家庭 WiFi 场景；PWA 要求 HTTPS，需给手机装本地证书，且离开家即失效 |
| IPv6 直连 | 手机经公网 IPv6 直连电脑（mobile-api-contract.md 有 IPv6 契约） | ⚠️ 浏览器可直接用、无需客户端，但要求家庭 IPv6 + 防火墙放行 + DDNS + 证书；Clash 常驻可能干扰；需实测 |
| P2P 隧道 | 打洞直连（`p2p/mode.go`：dial/accept 双模式；`tailcat-host/p2p/portmap.go`：UPnP 端口映射） | ❌ 手机侧需要 tailcat 客户端（DSH App 内置），是点对点 WireGuard 隧道，不是公网 HTTPS |
| Tailcat 隧道 | `tailcat-host` 二进制 + 内置 DERP 区域（`derp-region.go`：HK derp20b/c/d.tailscale.com + 东京/旧金山/纽约，magicsock 按实测延迟挑最低节点；仅对首次启动节点生效） | ❌ 同上。TailcatDialog.tsx 注释明确「隧道那一层只认 WireGuard 公钥，和移动端凭据是两套」 |
| ZeroNews | 插件内置 ZeroNews 集成，自动维护隧道（zeroNewsAutoMaintain 默认开） | ✅ 截图里唯一能给普通浏览器提供公网 HTTPS 的方式；但用户免费档 1 条映射已被 DSH 占用，PWA 再加一条需个人 Pro（22 元/月，4 隧道） |

### 1.1 Tailcat 本体（tailscale/tailcat）是什么、对我们有什么用

官方仓库（github.com/tailscale/tailcat，BSD-3-Clause，12,538 stars，README 抓取 2026-12-17）自我定位：**"Tailscale without Tailscale, by Tailscale"**——像 netcat，但跑在 Tailscale 的数据平面（magicsock）上，不用 Tailscale 的控制平面。要点：

- 一端跑 listener 得到一个短的 tailcat 地址，另一端拿地址来拨；全程端到端 WireGuard 加密；初始连接经 DERP 中继，能打洞时升级为 P2P UDP 直连。
- **不需要 Tailscale 账号、不需要管理员权限、纯用户态**（不改路由表/DNS）——因此**不占 Android 唯一 VPN 槽**，这正是 ZeroTier/Tailscale 客户端方案在本项目被 Clash 排除的原因。
- 默认用官方免费限速 DERP 中继（tailcat.dev/derpmap.json），也可自建 DERP。dsh-mobile-plugin 的 derp-region.go 内置了 HK 三节点（103.6.84.152 / 205.147.105.30 / 205.147.105.78，443 端口）+ 海外三节点，证明国内可达 tailcat DERP 这条路是通的。
- 对「浏览器打开公网 HTTPS PWA」：**不适用**——tailcat 提供的是点对点隧道 + 本地端口映射，不是公网入口；手机侧必须有 tailcat 客户端程序（没有现成通用 Android App，DSH App 内置的只服务它自己的协议）。
- 价值定位：如果将来想做「手机 App ↔ 电脑」的直连通道（彻底绕开第三方中转与公网暴露），tailcat 是比 Tailscale/ZeroTier 更轻的组件，且天然避开 VPN 槽冲突。可作为后续演进参考，不进本次方案排序。

## 2. 替代方案总调研（官方来源，2026-12-17 抓取）

### 2.1 Cloudflare Named Tunnel + 自有域名（用户已决策，复核仍为首选）
- 免费（Zero Trust Free，≤50 用户）；固定子域（如 `ga.yourdomain.com`）；自动 HTTPS；**支持 SSE/WebSocket**（project_memory.md 2026-12-17 实测 + 官方文档）。
- Quick Tunnel 只适合演示（官方文档已核，见 project_memory.md 第 10 行）：「for testing and development」「no uptime guarantee」、每条上限 200 in-flight 请求、**不支持 SSE**、每次重启换随机域名——已安装 PWA/APK 的 origin 会失效。
- 对域名既有用途的影响：把隧道子域 CNAME 到 `cf-tunnel.net`，同域其他子域与邮件（MX 记录可完整托管在 CF DNS）不受影响——上一轮已核查（历史会话 + `cf_tunnel_vs_zerotier_report.md`）。
- 手机侧：Clash 常驻保 CF 边缘可达（本机实测 trycloudflare/ts.net 直连 DNS 间歇性失败，须走 Clash 代理）。
- 前置：① 域名 zone 托管到 Cloudflare（NS 迁移）；② `cloudflared tunnel login` 浏览器授权（cloudflared.exe 本机已有，v2026.8.2，位于 `C:\Users\LEE\.unsloth\studio\bin\`）。

### 2.2 FRP 自建 + 国内轻量 VPS + Caddy 自动 HTTPS（自主可控路线）
- frp（github.com/fatedier/frp，开源免费）：VPS 跑 frps，本机 frpc 把 `127.0.0.1:51775` 映射出去；HTTP/HTTPS 隧道支持 WS/SSE。
- Caddy 反代 + 自有子域 → Let's Encrypt 自动签发续期 HTTPS。
- 成本：轻量 VPS 新客促销约 60–200 元/年（腾讯/阿里，**价格随活动波动，需实测**）；域名已有。
- 优点：完全自主可控、数据不经第三方；国内 VPS → 手机直连延迟低，**不依赖 Clash 或任何海外节点**。
- 缺点/注意：要运维（frps systemd 保活、Caddy 配置、防火墙）；VPS 带宽是瓶颈（轻量通常 3–6Mbps，PWA 轻量负载够用）；**备案问题**——国内 VPS 上以自有域名提供 80/443 web 服务原则上需 ICP 备案；若域名未备案，可选港/新 VPS（免备案、延迟略高）或 VPS IP + 非标端口直访（不经域名）。
- 长期稳定性取决于 VPS 质量与 frps 保活，是「最可控」的长期方案。

### 2.3 cpolar 极点云（北京，cpolar.com）——官方定价页 2026-12-17 抓取
- 免费版：1Mbps、随机 URL 二级域名、随机 TCP 端口、HTTP/TCP 隧道、**不限制流量**（官方称所有套餐不限流量，含 21 天退款保证）、4 隧道/进程、1 在线进程。
- 基础版 **¥99/年**：2Mbps、**保留 3 个子域名**（地址固定）、8 隧道/进程。
- 专业版 ¥149/年：3Mbps、可自定义域名、保留 5 域名、2 个保留 TCP 地址、端到端 HTTPS 隧道。
- 商业版 ¥204/年：IP 白名单、泛域名。
- 限制：对「连接数」限速（超限 HTTP 返回 429，keep-alive 客户端一般碰不到）；**免费版随机域名重启即变 → 长期用必须付费保留子域**。有 Windows 客户端。国内厂商（北京）。

### 2.4 natapp（natapp.cn，基于 ngrok 改造，国内阿里云 BGP 多线）——官方首页 2026-12-17 抓取
- 免费隧道：永久免费、1M 带宽、流量 2G/月、http/tcp/udp 全隧道、随机域名/随机端口，**「不定时强制更换域名/端口」→ 明确不适合长期稳定使用**。
- VIP_1 **¥9/月**：固定域名（可绑定二级域名）、HTTPS 全支持、可绑定自主域名。
- VIP_2 ¥10/月：100M 带宽、流量计费 1.1 元/G。VIP_3 ¥12/月：TCP 高防不限流量。HK_1 ¥15/月：港服务器免备案、100M、2 元/G。
- 付费 Web 隧道均须绑定域名（其二级域名 9–20 元/年）；VIP 隧道 SLA 99.9%；全程 TLS v1.3。
- 注意：所有数据经其中转服务器，速度取决于其机房带宽（国内阿里云 BGP，对国内手机友好）。

### 2.5 ZeroNews（zeronews.cc，国内合规：粤 ICP 备案 + 增值电信业务 B1 证）——官方定价页 2026-12-17 抓取
- 免费版：1Mbps 总带宽/单隧道、1GB/月流量、**1 条在线隧道、1 个域名名额、1 个端口名额**、单隧道并发 5、HTTPS 协议、多线节点；浏览器注册 + **实名认证**；连续 90 天未使用自动释放（FAQ）。
- 个人 Pro **¥22/月连续包月**：5Mbps、不限流量、4 条隧道、4 域名/端口名额、自定义子域名、BasicAuth、IP 黑白名单、自有域名、访问日志、地理围栏等。
- Pro+ 更高档：10Mbps、8 条隧道。
- **用户现状关键点**：DSH 插件已占用免费档唯一一条映射（relay.json `zeroNewsEnabled=true`，zeroNewsUrl 已绑定 `*.takin.cc`）→ 给 PWA 再加隧道**必须升个人 Pro**。客户端本机已装（DSH 插件安装），控制台可直接加 51775 映射；插件只自动维护它自己的隧道 id，手动新建隧道不冲突。

### 2.6 花生壳（贝锐 Oray，hsk.oray.com）——官网 2026-12-17 抓取
- 当前官网以企业版为主：标准版 ¥1299/年（10Mbps/映射、3 条映射）、优选 ¥1899、豪华 ¥2699、臻享 ¥3699；个人版入口为「立刻免费体验/申请试用」，**个人免费档具体配额官网未明示，需实测**（历史印象：1 条映射、1Mbps、限流量）。
- 深耕内网穿透 20 年、300 万+ 用户，有壳域名/DDNS/HTTPS 映射等能力，但定价远高于本报告其他选项 → 对本项目**性价比不足**，不入推荐排序。

### 2.7 Tailscale Funnel（现状基线，对照用）
- 现状：51775 口令模式 + Funnel 公网 `https://vorhandenheit.tail90036b.ts.net/`。用户实测反馈「基本用不了、太不稳定」。
- 手机不能装 Tailscale 客户端（Clash 占 Android 唯一 VPN 槽）→ 只能走 Funnel 公网入口，无法用 tailnet 直连兜底。
- 本机实测 ts.net 域名 DNS 间歇性解析失败（须走 Clash 或 --resolve）。
- 处置建议：保留为零成本备用通道，不作主力。

### 2.8 IPv6 直连（零成本补充，非主力）
- 条件：家庭宽带公网 IPv6 + 手机蜂窝网 IPv6（国内三大运营商 4G/5G 普遍支持）。满足时手机浏览器可直连电脑 AAAA 记录，**无需任何第三方**。
- 前置：路由器/防火墙放行入站、DDNS 动态更新 AAAA、HTTPS 证书（LE DNS-01 或 CF Origin Cert）、Clash 规则不拦 IPv6。
- 定位：作为隧道方案的**双栈补充**（IPv6 可达时直连低延迟，不可达回落隧道）。家庭 IPv6 现状需实测（`ipconfig` 看是否有公网 v6 + 手机蜂窝访问测试）。

## 3. 对比结论（针对本项目具体约束）

用户约束回顾：① 手机 Android + Clash 常驻，不能装 VPN 类客户端；② 已有域名（网站/邮箱在用）；③ 已决定采用 CF Tunnel；④ PWA 轻量（HTML/JSON + SSE），家庭宽带上行 30–50Mbps 足够；⑤ 长期稳定 + 固定地址（PWA/APK 的 origin 不能变）。

1. **首选：Cloudflare Named Tunnel + 自有域名子域**。免费、固定地址、支持 SSE/WS、手机零客户端；Clash 常驻反而保证 CF 边缘可达。唯一门槛是把域名 zone 托管到 CF（NS 迁移，现有记录可完整保留，邮件不受影响）。用户已决策，本报告复核后维持。
2. **次选（自主可控）：FRP + 国内轻量 VPS + Caddy**。约百元/年，完全自主、国内直连低延迟、不依赖 Clash；代价是要运维 VPS，且自有域名走国内 VPS 443 涉备案（未备案则用港/新 VPS 或 IP+端口方案）。适合「不想把入口交给任何第三方」的长期主义。
3. **托管零运维：cpolar 基础版 ¥99/年 或 natapp VIP_1 ¥9/月**。都提供固定子域 + HTTPS，国内节点对手机可达性好；cpolar 不限流量但 2Mbps 起，natapp VIP 有 SLA 99.9%。两者免费版都换址（cpolar 随机域名重启即变、natapp 不定时强制换），**长期用必须付费档**；均需实名注册 + Windows 客户端保活。
4. **合规向备选：ZeroNews 个人 Pro ¥22/月**。国内合规厂商、多线节点、客户端本机已装、自定义子域；但连续包月 + 实名，且免费档已被 DSH 占用。适合「愿意为省事付费」的场景。
5. **不适用本需求**：截图项目的 tailcat 隧道 / P2P 隧道 / 设备连接（relay v2）——全部要求手机端装客户端 App（DSH App），普通浏览器与 APK WebView 无法接入；内网（LAN）仅限家庭 WiFi；花生壳定价过高。IPv6 直连实测满足条件后可作零成本补充。
6. **为什么不再押 Funnel**：用户实测不稳定 + ts.net 国内 DNS 风险 + 手机无法装 Tailscale 客户端走直连兜底，三条都指向「不可长期依赖」。

## 4. 各方案验证步骤（可执行清单）

### 4.1 Cloudflare Named Tunnel（首选）
1. CF 控制台 → Add a site 添加现有域名 → 按提示把域名注册商 NS 改为 CF 分配的两个 nameserver（CF 会自动导入现有 A/MX/TXT 记录，邮件与其他子域不受影响；NS 生效通常几分钟到几小时）。
2. 本机执行 `"C:\Users\LEE\.unsloth\studio\bin\cloudflared.EXE" tunnel login`（浏览器授权）→ `tunnel create ga-admin` → `tunnel route dns ga-admin ga.yourdomain.com`。
3. 写 `%USERPROFILE%\.cloudflared\config.yml`：ingress `hostname: ga.yourdomain.com` → `service: http://127.0.0.1:51775`；用 WMI Win32_Process.Create 起 `cloudflared tunnel run ga-admin` 保活（勿靠会话子进程）。
4. 手机（Clash 开）验证：`https://ga.yourdomain.com/healthz` 应 200 且含 `"ok":true`（注意首请求冷启动 ~3.8s 属正常，勿误判超时；测延迟别用 /healthz 当基准，源站自身处理 ~1060ms）；口令登录 → 安装 PWA → SSE/流式功能测试。
5. 稳定后停 Funnel 避免双暴露（`tailscale funnel --bg 51775` 对应 stop）；连续 7 天每日 healthz 观察。

### 4.2 FRP + VPS + Caddy
1. 购国内轻量 VPS（未备案域名 → 选港/新区域，或域名+443 走备案流程；**备案状态需用户确认**）。
2. VPS：安装 frps（systemd 保活）+ Caddy；防火墙放行 frp 端口与 443。
3. 本机 frpc.toml：`serverAddr=<VPS IP>`，proxy 类型 http、`localPort: 51775`（frp HTTP 隧道支持 SSE/WS）；frpc 用 Windows 服务或计划任务保活。
4. Caddyfile：`ga.yourdomain.com { reverse_proxy 127.0.0.1:51775 }`（LE 自动证书，DNS 需指向 VPS）。
5. 手机验证同 4.1 第 4 步；另测 Clash 关闭时直连 VPS 的可达性与延迟（这是该方案相对 CF 的核心优势验证点）。

### 4.3 cpolar / natapp（托管）
1. 注册 + 实名认证 → 下载 Windows 客户端。
2. cpolar：先 `cpolar http 51775` 用免费随机域名验证连通；升基础版后保留子域，固定地址形如 `ga.cpolar.cn`（以控制台实际分配为准）。
3. natapp：购买 VIP_1 → 控制台取固定二级域名与 authtoken → `natapp -authtoken=<token>` 指向本地 51775。
4. 手机验证同 4.1 第 4 步（Clash 开/关各测一次，确认国内节点直连可达）。
5. 客户端设开机自启（Windows 计划任务/服务），连续 3 天观察地址是否漂移。

### 4.4 ZeroNews 个人 Pro
1. 控制台升级个人 Pro（22 元/月连续包月）→ 新建隧道：本地 `127.0.0.1:51775` → 分配自定义子域（*.takin.cc 免费档即可带 HTTPS；自有域名需备案+付费档）。
2. 与 DSH 插件自动维护的隧道共存：插件只 `tunnel <id> set-local` 它自己的 id，手动新隧道不受影响；**不要动插件那条映射**。
3. 手机验证同 4.1 第 4 步。

### 4.5 IPv6 直连（补充实验）
1. 本机 `ipconfig` 确认有公网 IPv6（非 fe80::/fd00:: 开头）；路由器状态页看 IPv6。
2. 手机关 WiFi 用蜂窝访问 `https://[家庭v6地址]:51775/healthz`（先临时放行防火墙测试端口）。
3. 通 → 再做 DDNS（AAAA 动态更新，如 ddns-go）+ 证书（CF Origin Cert 或 LE DNS-01）；不通 → 放弃或仅内网用。

## 5. 证据索引
- 截图项目源码留档：`temp/projects/GA admin phone/_archive/scratch/dsh-plugin/`（README.md、docs/mobile-api-contract.md、lib/tailcat/*.cjs、React/src/components/TailcatDialog.tsx、tailcat-host/*.go、derp-region.go 等，2026-12-17 抓取）。
- tailcat 官方仓库：github.com/tailscale/tailcat（BSD-3-Clause，12,538 stars；README 与 derp-region.go 已核，2026-12-17）。
- cpolar 定价：https://www.cpolar.com/pricing（2026-12-17 抓取全文）。
- natapp：https://www.natapp.cn/（2026-12-17 抓取全文）。
- 花生壳：https://hsk.oray.com/ 与 https://hsk.oray.com/price/（2026-12-17 抓取；个人免费档未明示）。
- ZeroNews 定价：https://zeronews.cc/pricing（2026-12-17 抓取）；深度调研存档：`temp/zeronews_research_findings.md`。
- CF Tunnel/Quick Tunnel 官方文档与本机实测：`project_memory.md` 第 3–10 行；`cf_tunnel_vs_zerotier_report.md`（同目录）。
- 用户 DSH 现状：`E:\AI_Project\deepseek-harness\.dsh\` relay.json（zeroNewsEnabled=true、zeroNewsUrl 已绑定、tailcatState 存在）。
- PWA/APK 现状：`android_app_assessment.md`、`android-app/BUILD_REPORT.md`（APK v3 profile hub，未真机验证）。

> 标注「需实测」的条目（VPS 促销价、花生壳个人免费档、家庭 IPv6 现状、备案状态）均为本次调研无法单方面确认的事实，落地前请按第 4 节清单验证。

## 关联
- [[cf_tunnel_vs_zerotier_report|CF Tunnel 实测对比]] — 本机实测数据
- [[zeronews_setup_notes|ZeroNews 免费版核查]]
- [[cloudflare_xinnet_domain_notes|新网域名×CF Named Tunnel]]
- [[tailcat_and_tunnels_investigation|Tailcat/多隧道只读调查]]
- [[android_app_assessment|PWA→Android APP 评估]]
