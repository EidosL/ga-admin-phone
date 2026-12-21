---
type: research
status: done
tags: [tailcat, dsh, tunnel, source-analysis, ga-admin-phone]
description: "GA Admin 与 Tailcat / dsh-mobile-plugin 多隧道架构只读调查（2026-12-17），源码证据存档于 _archive/scratch/dsh-plugin/"
---
# GA Admin (`v0.4.4`) 与 Tailcat / 多隧道架构只读调查报告

> **调查范围**：只读核查 `E:\AI_Project\ga-admin-v0.4.4-windows-amd64\`（零修改、零启动服务），并溯源用户截图中的 6 种连接方式（「设备连接」「IPv6 直连」「ZeroNews 隧道」「中继没会合」「P2P 隧道」「Tailcat 隧道」），评估其能否复用于当前 `127.0.0.1:51775` 手机 PWA。
> **调查日期**：2026-12-17

---

## 0. 核心结论（先看这里）

1. **项目归属澄清（最关键事实）**：
   - **`E:\AI_Project\ga-admin-v0.4.4-windows-amd64\` 中完全不包含**「设备连接 / IPv6 直连 / ZeroNews 隧道 / 中继没会合 / P2P 隧道 / Tailcat 隧道」这 6 种隧道能力。
   - `ga-admin`（上游仓库 `Fwind43/GenericAgent-Admin`，当前已出到 `v0.4.11`）的远程访问功能极其简单：**仅支持在 `0.0.0.0:<固定端口>` 上直接监听 + 可选用户名/密码认证（Basic/登录态）**，没有任何内网穿透、DERP 中继、P2P 打洞或 Tailcat 模块。
   - 用户界面里看到的这 6 种连接方式，**真实出处是 `WNLUO/dsh-mobile-plugin`（AI-HUB / DeepSeek Harness 移动端插件）**，其核心源码副本已保存在本项目私域目录 `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\_archive\scratch\dsh-plugin\`。
2. **Tailcat 隧道能否直接给 `51775` PWA 用？结论：不能直接替代公网 HTTPS 隧道（不推荐）**：
   - Tailcat 是基于 `github.com/tailscale/tailcat`（Tailscale 数据面：WireGuard + magicsock + gVisor netstack + DERP，**无 Tailscale 控制面、无需账号登录**）的 **L4 TCP 隧道**。
   - 它的优势是**免注册账号、自包含地址、内置 6 个公开 DERP 节点（含 3 个香港节点，绕过国内拉取官方 `tailcat.dev` 地图超时）**。
   - 它的硬伤是对 **纯浏览器 PWA 不友好**：Tailcat 不会提供公网 HTTPS 域名与受信任 TLS 证书，手机浏览器（Safari / Chrome）无法直接打开 `tc...` 地址。客户端必须是**内嵌了 `tailcat` 拨号库的专用 App**（如 AI-HUB 原生 App 或第三方 `OpenTailcat`），在手机本机先开一个 `127.0.0.1:<port>` 回环代理，再去连。这与我们「手机浏览器零安装直接打开 PWA」的目标相冲突。
3. **这 6 种方式中，真正适合 `51775` PWA 的是哪些？**
   - **可直接复用（浏览器直开 HTTPS）**：`ZeroNews 隧道`（国内合规托管穿透，有公网 HTTPS）、`Cloudflare Tunnel` / `frp + 自建 VPS + Caddy`（`dsh-mobile-plugin` 同样支持这些 HTTP 穿透线路）。
   - **仅作补充（条件苛刻）**：`IPv6 直连`（需要双端有公网 IPv6 且路由器放行入站 + DDNS + TLS 证书，否则无法安装 PWA）。
   - **不可直接给纯浏览器 PWA 使用**：`Tailcat 隧道`、`P2P 隧道`、`中继没会合 (dsh-relay v2 / MQTT)` —— 这三者都是为**原生 App 客户端**设计的自定义协议/L4 隧道。

---

## 1. 实证一：`ga-admin-v0.4.4-windows-amd64` 的真实结构与远程能力

对 `E:\AI_Project\ga-admin-v0.4.4-windows-amd64\` 进行只读目录扫描、Go 二进制符号/包提取、配置文件键名检查以及内嵌前端 JS 文案提取，结果如下：

### 1.1 二进制与前端构成
- 主程序：`ga-admin.exe`（Go 编译单文件，`Fwind43/GenericAgent-Admin` `v0.4.4`）。
- 对 `ga-admin.exe` 提取全部内部 Go 包列表，**不存在** `tailcat`、`zeronews`、`p2p`、`relay`、`derp`、`wireguard`、`tsnet`、`stun`、`turn`、`frp`、`cloudflared` 等任何隧道/穿透包或符号。
- 检索整个目录（含压缩/内嵌静态资源及前端 bundle），**0 处命中** `Tailcat`、`ZeroNews`、`P2P 隧道`、`IPv6 直连`、`中继没会合`。

### 1.2 `ga-admin-v0.4.4` 实际提供的「远程访问」能力
从 `ga-admin-v0.4.4-windows-amd64` 前端 UI 文案中提取到的 `remote` 模块原文如下（逐字实证）：
- **默认行为**：`默认只监听本机 127.0.0.1 的随机端口。开启后其他设备可以通过固定端口访问 GA Admin。`
- **开启远程访问**：`在所有网卡上监听下方固定端口。GA Admin 可以执行命令和读写文件，请只在可信网络中开启。`
- **认证机制**：`远程连接必须通过密码认证；本机访问始终免密。` 支持界面设置用户名/密码或通过环境变量 `GA_ADMIN_AUTH_USER` / `GA_ADMIN_AUTH_PASSWORD` 接管。
- **结论**：`ga-admin` 本身只负责把 HTTP 服务从 `127.0.0.1:<随机端口>` 改为 `0.0.0.0:<固定端口>`，**没有任何公网穿透或隧道组件**；跨公网访问必须依赖外部穿透方案（如 Tailscale Funnel、Cloudflare Tunnel、FRP、ZeroNews 等）。

---

## 2. 实证二：截图 6 种连接方式的真实出处（`WNLUO/dsh-mobile-plugin`）

在 `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\_archive\scratch\dsh-plugin\` 中找到了完整的 `WNLUO/dsh-mobile-plugin`（AI-HUB 移动端插件）源码与接口契约。其 `README.md`（L58-67, L189-191）明确列出了多线路架构：
- `lib/relay/` —— 中转注册、线路清单、配置与状态落盘（对应「中继没会合」/ relay v2 + MQTT 保底）。
- `lib/zeronews/`、`lib/jdxb/`、`lib/frpc/`、`lib/cloudflared/`、`lib/p2p/`、`lib/tailcat/` —— 各类穿透与直连线路模块。

下面重点解剖 **Tailcat 隧道**，再逐一拆解其余 5 种连接方式。

---

## 3. 重点解剖：Tailcat 隧道是如何工作的？

证据来源：
- `_archive/scratch/dsh-plugin/tailcat-host__NOTICE`
- `_archive/scratch/dsh-plugin/tailcat-host__main.go`
- `_archive/scratch/dsh-plugin/tailcat-host__node.go`
- `_archive/scratch/dsh-plugin/tailcat-host__derp-region.go`
- `_archive/scratch/dsh-plugin/tailcat-host__desktop_client.go`
- `_archive/scratch/dsh-plugin/lib__tailcat__ingress.cjs`
- `_archive/scratch/dsh-plugin/lib__tailcat__runtime.cjs`
- `_archive/scratch/dsh-plugin/React__src__components__TailcatDialog.tsx`

### 3.1 底层协议与开源库
- **核心依赖**：`github.com/tailscale/tailcat`（BSD-3-Clause）+ `tailscale.com`（WireGuard 实现、magicsock、gVisor netstack、DERP）。
- **与标准 Tailscale 的区别**：
  - 标准 Tailscale / `tsnet`（包括 GAnet）需要 Tailscale 控制面（登录账号或 Headscale）来分配 Tailnet IP、下发节点公钥和 DERP Map。
  - **Tailcat 只保留数据面，去掉控制面**（"like netcat, but over Tailscale's data plane, without Tailscale's control plane"）。构建时使用 tailcat 官方 `omit` 编译标签，只保留数据面能力（`tailcat-host__NOTICE` L5-12）。

### 3.2 如何实现「免登录、零账号」但仍保证安全？
1. **自包含地址 + 持久化密钥**：
   - 电脑端 `tailcat-host` 启动时由 Node 插件通过 `stdin` JSON 行注入持久化状态（`Key` 即 WireGuard `NodePrivate`、`PSK` 预共享密钥、`Region` 会合区域、`AllowedClients` 白名单公钥列表）（`tailcat-host__main.go` L53-59，`tailcat-host__node.go` L37-44）。
   - 生成的 `tc...` 地址里直接编码了节点公钥、PSK 和内置 DERP 节点信息，重启后地址不变（`tailcat-host__node.go` L5）。
2. **严格的白名单隔离（防裸奔）**：
   - 源码明确硬性约束：**白名单为空绝不起正式节点**（因为 `tailcat` 对空名单放行所有人，等同于把本机服务暴露给全互联网）（`tailcat-host__main.go` L10-11，`tailcat-host__node.go` L4）。
   - 隧道内只开放一个固定虚拟端口 `virtualPort = 48941`，其余端口一律返回 `nil`（TCP RST）；配对时临时开放 2 分钟的 `pairingPort = 48942`（`tailcat-host__node.go` L29-31, L114-120）。
   - 吊销某台手机时，由于 tailcat v0.7 没有单节点踢出接口，通过**整体重启节点 + 切断所有 `liveConns` 回环连接**来确保吊销立即生效（`tailcat-host__node.go` L7-8, L189-246）。
3. **本机回环解耦层（`lib__tailcat__ingress.cjs`）**：
   - 电脑端插件先在 `127.0.0.1:0` 上开一个固定的内部回环入口（`createLoopbackIngress`），让 `tailcat-host` 只把 `virtualPort (48941)` 转发到这个回环口；回环口每次收到连接时再动态读取当前真实业务端口（默认 51887，被占会自动漂移），避免业务端口漂移导致隧道失联。
4. **Windows 运行时副本机制（`lib__tailcat__runtime.cjs`）**：
   - 将约 17 MB 的 `tailcat-host` 二进制复制到 `$DSH_HOME/tailcat/<platform>-<version>/` 再启动，规避 Windows 下 `pnpm` 升级插件时因常驻 exe 被文件锁占用导致的 `ERR_PNPM_EPERM`。

### 3.3 走什么中继服务器？（为什么国内能通？）
这是 `dsh-mobile-plugin` 做得非常巧妙的一处工程改造（`tailcat-host__derp-region.go` L1-47）：
- 官方 `tailcat` 在 `Region == nil` 时会去 `tailcat.dev` 拉取全球 DERP 地图，**国内经常超时导致节点起不来**。
- 插件直接内置了一个 `builtinRegion`（`RegionID = 900`, `RegionCode = "auto"`），硬编码 **6 台公开可达的 DERP TLS:443 节点，且直接填死 IPv4 跳过 DNS 解析**：
  - **香港 3 台（国内首选）**：
    - `derp20b.tailscale.com` (`103.6.84.152:443`)
    - `derp20c.tailscale.com` (`205.147.105.30:443`)
    - `derp20d.tailscale.com` (`205.147.105.78:443`)
  - **海外 3 台（兜底）**：
    - 东京 `tc304a.ipn.dev` (`172.238.7.124:443`)
    - 旧金山 `tc302a.ipn.dev` (`208.111.39.38:443`)
    - 纽约 `tc301a.ipn.dev` (`199.38.181.166:443`)
- `magicsock` 会在启动时按实测延迟挑选最低的一台作为会合点（国内通常自动选香港），同时把这批节点编码进 `tc...` 自包含地址，手机端连一次官方地图都不碰；NAT 条件允许时由 `magicsock` 尝试升级为 UDP 直连，不通则退回 DERP 443 中继。

### 3.4 客户端怎么连？
- **需要专用客户端**：手机端不是打开网页，而是由 AI-HUB 原生 App 内嵌的 `tailcat` 客户端库（对应 `tailcat-host__p2p__mode.go` 的 `ModeDial`）主动拨号到电脑端 `ModeAccept` 的 `virtualPort (48941)`，在手机本机暴露回环端口供 App 发起 HTTP/WebSocket 请求。
- 桌面端跨设备互联则通过 `tailcat-host__desktop_client.go` 的 `remoteTailcatKey` / `remoteTailcatStart` IPC 命令完成。

---

## 4. 其余 5 种连接方式的实现原理拆解

| 界面名称 | 对应模块 / 源码证据 | 工作原理 | 是否需要专用 App | 能否直接给 `51775` PWA 用 |
|---|---|---|---|---|
| **设备连接**（局域网直连） | `README.md` L58-59；`docs__mobile-api-contract.md` L357 (`/api/mobile/v1/connection-info`) | 同 Wi-Fi 下直接访问电脑局域网 IP + 端口（默认 `51887`，冲突自动换口）。 | 否（浏览器可直访 HTTP） | **仅限同 Wi-Fi**（且无 HTTPS 时 PWA Service Worker 受限，仅可普通网页访问）。 |
| **IPv6 直连** | `docs__mobile-api-contract.md` L160 (`ipv6Candidates`)、L357 | 电脑上报公网 IPv6 地址，手机蜂窝网络（国内 4G/5G 普遍有公网 IPv6）直连电脑。 | 否（若有域名+证书，浏览器可直访） | **仅作补充**。需宽带给公网 IPv6 + 光猫/路由器放行入站防火墙 + DDNS + 申请 TLS 证书；公司/酒店 Wi-Fi 常无 IPv6。 |
| **ZeroNews 隧道** | `README.md` L60-61；`lib/zeronews/` | 调用国内合规内网穿透服务 ZeroNews（官方客户端 4.1.1+，支持 `tunnel <id> set-local` 原地更新本地端口），分配公网 HTTPS 域名指向本机回环。 | **否（公网 HTTPS）** | **可以直接用**。国内节点低延迟、手机浏览器直接打开 HTTPS PWA，无需装客户端（付费/限额见 `tunnel_alternatives_report.md`）。 |
| **中继没会合**（relay v2 / MQTT 保底） | `README.md` L58, L65-67；`docs__mobile-api-contract.md` L23, L459-460 | 电脑端连向 `dsh-relay`（纯实例号转发中转服务器，支持自建并配 `TUNNEL_REGISTER_SECRET`）或公用中转/MQTT broker 保底；手机 App 走协议 v2 加密信封经中转会合。「中继没会合」是手机与电脑尚未在中转上握手成功的状态提示。 | **是（私有协议 v2 信封）** | **不可直接用**。协议与 AI-HUB 原生 App 强绑定，不是标准浏览器 HTTPS 反向代理。 |
| **P2P 隧道** | `tailcat-host__p2p__mode.go`、`tailcat-host__p2p__portmap.go`、`tailcat-host__main.go` L74-83、`docs__mobile-api-contract.md` L359 (`/api/mobile/v1/p2p/rendezvous`) | 同样由 `tailcat-host` 承载：电脑与手机通过 `/p2p/rendezvous` 交换 WireGuard 公钥、内网/公网候选地址；内置手写轻量 **NAT-PMP / PCP** 客户端（UDP 5351，短超时 1.2s）向家用路由器申请端口映射以提升打洞成功率，手机 `ModeDial` 拨电脑 `ModeAccept`。 | **是（WireGuard 虚拟网卡拨号）** | **不可直接用**。纯 L4 隧道，需要双端运行 WireGuard/p2p 客户端，浏览器无法直连。 |
| **Tailcat 隧道** | `tailcat-host__node.go`、`derp-region.go`、`lib/tailcat/` | Tailscale 数据面（WireGuard + magicsock + 内置 6 个公开 DERP:443 节点），免 Tailscale 控制面账号，公钥白名单鉴权。 | **是（需 tailcat 客户端拨号）** | **不可直接用**。无公网 HTTPS 域名；除非手机额外装 `OpenTailcat` 类客户端开本地代理，破坏 PWA 零安装体验。 |

---

## 5. 对我们 `127.0.0.1:51775` PWA 的架构评估与建议

结合本项目现状（手机端是 **浏览器直开的 PWA**，需要公网 HTTPS + 有效 TLS 证书，且国内移动网络稳定可达）：

1. **为什么不要把 Tailcat / P2P 隧道 / GAnet 强行套到 `51775` PWA 上？**
   - 这三者本质都是 **L4 私有隧道**（面向原生 App 或节点间 RPC），浏览器无法原生解析 `tc...` 地址，也没有公网 HTTPS 域名和 CA 证书。
   - 若强行在手机上装一个第三方 Tailcat 客户端再开本地端口转发给浏览器，既丧失了 PWA「打开即用、免装客户端」的最大优势，又多了一层手机后台保活故障点（iOS 切后台极易断连），体验反而劣于现有的 Tailscale 体系。
   - 另外需要注意：`dsh-mobile-plugin` 内置的 3 个香港 DERP 节点（`derp20b/c/d.tailscale.com`）与我们现有的 Tailscale Funnel **共享的是同一套 Tailscale 公共 DERP 基础设施**——如果国内网络对 Tailscale DERP 抖动，Tailcat 走公共 DERP 同样会受影响。
2. **哪些能力值得借鉴或直接复用？**
   - **短期/低运维主力**：继续沿用本项目已评估的 **Cloudflare Named Tunnel（自有域名）** 或 **国内合规托管穿透（ZeroNews / cpolar / natapp）**，直接把 `127.0.0.1:51775` 暴露为标准公网 HTTPS（详细对比与成本见同目录 `tunnel_alternatives_report.md`）。
   - **完全自主可控路线**：**FRP + 国内轻量 VPS + Caddy 自动 HTTPS**，彻底脱离 Tailscale 公共 DERP 与海外中继链路的不可控波动。
   - **可借鉴的工程细节**：`lib__tailcat__ingress.cjs` 的「固定回环入口解耦业务端口漂移」思路，以及 `ga-admin` 的「本机免密、远程强制鉴权」设计，与我们现有 `.mobile_token` 鉴权思路高度契合。

---

## 6. 证据索引（只读核查记录）

- `E:\AI_Project\ga-admin-v0.4.4-windows-amd64\ga-admin.exe` — Go 包与符号扫描证实无任何隧道/穿透组件；内嵌前端 `remote` 文案证实仅支持固定端口监听 + 密码认证。
- `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\_archive\scratch\dsh-plugin\README.md` (L56-67, L189-191) — 证实 6 种连接方式归属 `WNLUO/dsh-mobile-plugin`。
- `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\_archive\scratch\dsh-plugin\tailcat-host__derp-region.go` (L1-47) — 内置 RegionID=900 与 6 个公开 DERP IPv4:443 节点实证。
- `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\_archive\scratch\dsh-plugin\tailcat-host__node.go` (L1-246) — `virtualPort=48941`、`pairingPort=48942`、空白名单禁启与整节点重启吊销实证。
- `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\_archive\scratch\dsh-plugin\tailcat-host__main.go` (L1-100) — JSON 行 IPC 协议与 P2P/Tailcat 共用助手实证。
- `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\_archive\scratch\dsh-plugin\tailcat-host__p2p__mode.go` & `tailcat-host__p2p__portmap.go` — `ModeDial`/`ModeAccept` 及手写 NAT-PMP/PCP 端口映射实证。
- `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\_archive\scratch\dsh-plugin\lib__tailcat__ingress.cjs` & `lib__tailcat__runtime.cjs` — 回环解耦代理与 Windows 副本防锁机制实证。
- `E:\AI_Project\GenericAgent\temp\projects\GA admin phone\_archive\scratch\dsh-plugin\docs__mobile-api-contract.md` (L23, L160, L356-359, L459-460) — `dsh-relay`、IPv6 候选、P2P 会合端点实证。

## 关联
- [[tunnel_alternatives_report|穿透替代方案调研]] — 本调查是其第②部分
- [[cf_tunnel_vs_zerotier_report|CF Tunnel 实测对比]]
- [[zeronews_setup_notes|ZeroNews 免费版核查]]
