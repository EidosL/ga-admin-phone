---
type: research
status: done
tags: [cloudflare, dns, xinnet, tunnel, ga-admin-phone]
description: "新网域名改 NS 到 Cloudflare 走 Named Tunnel 的可行性核查（2026-12-17，只读）：可行，免费档需整域 NS 切换"
---
# 新网域名 × Cloudflare Named Tunnel 核查笔记

> 核查日期：2026-12-17 ｜ 方式：只读（CF 官方文档 + 新网帮助中心公开页面），未登录任何账号、未改动任何 DNS。
> 背景：用户域名在「新网」（xinnet.com，北京新网数码信息技术有限公司，域名注册服务机构许可证编号：京D3-20240003）管理，想让国内手机通过 CF Named Tunnel 稳定访问本机 `http://127.0.0.1:51775` 的 GA Admin PWA（拟用子域如 `ga.example.com`）。

## 结论速览（TL;DR）

1. **能用。** 新网是正规注册商，支持把域名 DNS 服务器（NS）改成第三方（含 Cloudflare），官方帮助中心有完整操作文档（文章 1210《新网修改域名DNS方法》）。
2. **但免费 plan 下唯一可行路线是「整域 NS 切到 Cloudflare」**，不是用户原以为的「子域委派」。CF 的 Subdomain setup（把子域当独立 zone 管理）**仅限 Enterprise 付费计划**（官方文档原文 "available to Enterprise customers"）。
3. 整域切 CF **不会破坏现有网站和邮箱**：CF 添加站点时会自动扫描并导入你现有的全部 DNS 记录（A/CNAME/MX/TXT 等），切换前在 CF 面板核对一遍即可；`ga` 子域只是新增一条 CNAME，不动任何现有记录。
4. 新网侧改 NS 生效时间官方口径 **24–48 小时**（文章 1210 第 7 步）；解析记录级修改生效约 **1–2 小时**（文章 2065）。
5. 前提条件：域名未过期、**不在转移过程中、不处于禁止更新（clientUpdateProhibited/serverUpdateProhibited）状态**（文章 1598），且已完成实名审核（新网域名未实名会被 serverHold 暂停解析）。

---

## Q1. 新网对「改 NS」和「子域 NS 记录」的支持性

### 1a. 修改域名 DNS 服务器（NS）——✅ 官方支持，有完整文档

证据：新网帮助中心《新网修改域名DNS方法》
https://www.xinnet.com/service/cjwt/domain/guanli/1210.html

官方步骤原文（注册商为新网的域名）：

1. 登录 www.xinnet.com 会员中心 →【进入我的账户】→【产品列表】→【域名】进入域名管理中心；
2. 域名管理页面找到要修改的域名，点击【管理】；
3. 在「更多域名信息」点击【进入管理】；
4. 点击【**修改DNS**】；
5. 若当前 DNS 不是新网提供、想改回新网：点【使用新网域名服务器】→ 输入验证码 → 提交；
6. **若要改成其他服务商 DNS（即 Cloudflare 场景）：点【使用非新网DNS】→ 在输入框填写域名 DNS 服务器地址（CF 会给两个，如 `xxx.ns.cloudflare.com`）→【提交】完成设置**；
7. 设置完成后等待 DNS 生效（**24–48 小时内生效**）；
8. 改成功后可在 会员账户→产品列表→域名→「解析」 界面查看 NS 记录（即当前使用的 DNS 服务器）。

限制条件（文章 1598《无法修改DNS服务器》）：
> 如果域名处于**转移过程中**或**禁止更新状态**，是无法修改域名 DNS 服务器的，需等待转移完成或解除禁止更新状态后再修改。

补充（文章 1941《如何核验域名修改的DNS是真实有效的？》）：
- 改成**第三方平台提供的 DNS**（如 dns.com、dnspod.cn，同理 Cloudflare）：三方平台已注册好，**可直接在新网修改**，无需额外注册；
- 只有「自建 NS（glue record，如 ns1.example.com 指向 IP）」才需要先在注册商处注册本域名 DNS（免费，要求域名到期时间距当前 3 年以上）。→ **切 CF 不需要 glue，CF 的 NS 是现成的。**

### 1b. 子域 NS 记录（DNS 记录级委派）——✅ 新网解析面板支持

证据：文章 2043《如何进行域名解析？》
https://www.xinnet.com/service/cjwt/domain/guanli/2043.html

新网 MYDNS 解析面板支持的记录类型明确包括 **NS 记录**，官方原文：
> NS记录：域名解析服务器记录，**如果要将子域名指定某个域名服务器来解析，需要设置NS记录**。

即：新网 DNS 面板层面可以给任意子域（如 `ga.example.com`）加 NS 记录做委派。解析记录入口：会员账号→产品列表→域名→域名管理→点域名后「解析」按钮；或域名自助管理平台 **dcp.xinnet.com**（用域名+管理密码登录→解析设置）。**保存解析记录需输入短信验证码。**

⚠️ 但注意：这条能力只解决「DNS 层面把子域交给谁解析」。**Cloudflare 侧**要接收这个委派（把子域当独立 zone 管理）需要 Enterprise plan（见 Q2/Q3），所以免费用户实际上用不到这条路。

### 1c. 其他相关事实

- 文章 452：新网 MYDNS 界面**不允许域名本身（apex）指向 CNAME 记录**——对本任务无影响（tunnel 用子域 CNAME 即可），但若以后想让裸域走 CF 需注意 CF 用 CNAME flattening 处理 apex。
- 文章 2065《域名解析FAQ》含「修改 dns 解析服务器失败原因有哪些？」「ns 解析的记录为什么无法修改？」等条目（正文为 FAQ 列表，未逐条展开；遇到失败可对照该页或提工单）。
- 解析记录修改生效时间：一般 **1–2 小时**（文章 2065 TXT 验证条目原文）。

---

## Q2. Cloudflare 两条路线及影响

### 路线 A：整域 NS 切到 Cloudflare（✅ 免费 plan 可行，推荐）

把整个域名（如 `example.com`）的 DNS 服务器从新网改为 Cloudflare 分配的两个 NS。此后该域名的所有 DNS 记录都在 CF 面板管理。

- CF 官方文档《Add a site / 更改 NS》：添加站点时 CF 会**自动扫描并导入你现有的 DNS 记录**；官方《Minimize downtime when you change your nameservers》建议：先在 CF 面板核对导入的记录（尤其 **MX、TXT/SPF**），确认无误后再到注册商处改 NS，可把停机风险降到最低。
- 隧道子域做法：在 CF 的 DNS 面板加一条 `ga` 的 **CNAME → `<隧道UUID>.cfargotunnel.com`**（开橙色云代理），然后 `cloudflared tunnel route dns` 或直接手动加。CNAME 记录与 CDN 代理在 **Free plan 均可用**。
- 影响面：见 Q4。

### 路线 B：子域委派给 Cloudflare（❌ 免费 plan 不可行）

CF 官方文档《Set up a subdomain / Subdomain setup》（https://developers.cloudflare.com/dns/zone-settings/subdomain-setup/ 及相关页）明确：把子域作为独立 zone 加入 CF（Subdomain setup）**仅 Enterprise 客户可用**（"available to Enterprise customers"）。

- 也就是说：`ga.example.com` 单独交给 CF 管理、主域留在新网——这条路**免费/Pro/Business plan 都不行**，需要企业版。
- 用户原以为「默认推荐子域委派」在免费 plan 成立，**这个假设不成立**，需要纠正。
- 替代事实：`cloudflared tunnel route dns <tunnel> ga.example.com` 只能对**已托管在 CF 的 zone 内**的主机名生效；域名不在 CF 时无法用 CF 隧道路由（cfargotunnel.com 的 CNAME 目标只对 CF zone 内的主机名服务）。所以免费用户没有「域名留在新网、只把子域给隧道」的选项。

### 两条路线对比

| | 路线 A：整域 NS 切 CF | 路线 B：子域委派 |
|---|---|---|
| 免费 plan | ✅ 可用 | ❌ 仅 Enterprise |
| 域名注册商 | 仍在新网（只是 DNS 托管给 CF） | 仍在新网 |
| 现有记录 | CF 自动导入，核对后不动 | 主域记录完全不动 |
| 生效时间 | 新网口径 24–48h（通常数小时） | Enterprise 才有，不适用 |
| 对本任务 | ✅ 唯一免费可行 | ❌ 不可行 |

---

## Q3. Plan 限制明细（CF 官方文档）

- **Free plan 包含**：DNS 托管、SSL/TLS、CNAME 记录、CDN 代理、Tunnel（Named Tunnel 免费）。→ 本任务所需能力全部覆盖。
- **Subdomain setup（子域作为独立 zone）**：仅 Enterprise。
- **China Network（中国网络加速，需与京东云合作）**：仅 Enterprise（https://developers.cloudflare.com/china-network/ ）。注意：这只是「中国大陆加速」增值能力；**.cn 等域名本身仍可加入标准 CF zone**（文档未见禁止；如需大陆加速效果才涉及 Enterprise）。对本任务（国内手机访问）而言，Free plan 的 CF 边缘节点在国内可达性一般（此前实测报告有述），China Network 非必需项。
- **Quick Tunnel**：无需账号/域名，但地址随机且重启即变——不满足「长期稳定」，已被用户放弃（见前轮结论）。

---

## Q4. 对同一域名下现有网站 / 邮箱的影响评估

**结论：按正确步骤操作，影响可控为零；最大风险点是「NS 切换窗口期」和「导入记录核对不仔细」。**

1. **现有解析记录**：CF 添加站点时自动导入现有记录（A/AAAA/CNAME/MX/TXT/SRV 等）。切换 NS 后，全网查询该域名将走 CF 的 NS，但**记录内容以 CF 导入的为准**——所以切换前必须在 CF DNS 面板逐条核对：网站 A/CNAME、邮箱 MX、SPF/DKIM/DMARC TXT 是否齐全且值正确。漏了 MX 会导致收不到邮件，漏了 SPF 会导致邮件进垃圾箱。
2. **NS 切换窗口期**：全球递归 DNS 缓存新旧 NS 并存，通常几分钟到 24 小时内收敛（新网口径 24–48h 是保守值）。窗口期内不同地区用户可能拿到新旧任一组 NS 的应答；只要 CF 侧记录与新网侧一致（导入正确），**网站和邮箱在窗口期内也能正常解析**，不会出现「一半用户打不开」的情况。CF《Minimize downtime》文档的核心建议正是：先让 CF 侧记录与原注册商完全一致，再改 NS。
3. **`ga` 隧道子域**：只是新增一条 CNAME，不触碰任何现有记录；对网站/邮箱零影响。
4. **备案/实名**：DNS 托管方变更不影响 ICP 备案（备案跟接入商/主机走，不跟 DNS 走）；域名实名状态不受影响。但注意新网侧域名若未实名会 serverHold（暂停解析），与 CF 无关，切之前确保域名状态正常。
5. **回退**：随时可在新网控制台【修改DNS】→【使用新网域名服务器】一键切回（同样 24–48h 生效）。回退前记得把 CF 上新增的 `ga` CNAME 对应的服务停掉即可，主域记录两边一致所以无感。

---

## Q5. 推荐路线与操作清单（免费 plan，整域 NS 切 CF）

> 前提确认（用户侧）：选一个**已有网站/邮箱用途的域名**中愿意把 DNS 托管交给 CF 的那个；确认域名未过期、已实名、不在转移中、无禁止更新锁。

### 阶段 0：切换前准备（不影响任何现有服务）
1. （可选但推荐）提前 1–2 天把新网侧关键记录的 TTL 调低（如 MX/A 调到 600s），加速切换收敛。
2. CF Dashboard → **Add a site** → 输入域名 → 选 **Free** plan。
3. CF 自动扫描并导入现有 DNS 记录 → 在 **DNS → Records** 面板**逐条核对**：网站 A/CNAME、邮箱 MX、SPF/DKIM/DMARC TXT 是否齐全、值是否与新网侧一致。**此步不做完不要改 NS。**
4. 记录 CF 分配的两个 nameserver（形如 `xxx.ns.cloudflare.com` / `yyy.ns.cloudflare.com`）。

### 阶段 1：新网侧改 NS（唯一需要动 DNS 的一步）
5. 登录 xinnet.com → 进入我的账户 → 产品列表 → 域名 → 目标域名【管理】→【进入管理】→【**修改DNS**】→【**使用非新网DNS**】→ 填入 CF 的两个 NS →【提交】（按提示输验证码）。
6. 等待生效：新网官方口径 24–48h，通常数小时。验证：`nslookup -type=NS 域名 8.8.8.8` 或 `dig NS 域名` 应答应为 CF 的 NS。
   （窗口期内新旧 NS 并存属正常，只要阶段 0 核对过记录，网站/邮箱不受影响。）

### 阶段 2：CF 侧建隧道 + 子域路由
7. CF Dashboard → **Zero Trust**（免费）或 Tunnel 页面 → 创建 Tunnel（如 `ga-admin`），按引导完成 `cloudflared tunnel token` / login。
8. 本机（Windows）：
   - `cloudflared tunnel create ga-admin`（或直接用 dashboard 给的 token 方式）
   - `cloudflared tunnel route dns ga-admin ga.example.com`（自动在 CF zone 里建 CNAME → `<uuid>.cfargotunnel.com`；也可手动加 CNAME）
   - config.yml ingress 指向 `http://127.0.0.1:51775`
   - `cloudflared tunnel run ga-admin`（验证后可 `cloudflared service install <token>` 装成开机服务）
9. CF → 该 zone → SSL/TLS 加密模式建议 **Full**（隧道场景 origin 是 cloudflared，证书由 CF 边缘管理）；按需开 Always Use HTTPS。

### 阶段 3：手机端
10. 手机浏览器打开 `https://ga.example.com` → 添加到主屏幕（PWA）。CF 边缘证书为公共可信证书，国内移动网络一般可达（此前实测报告：CF 免费边缘国内可达性中等，弱于国内厂商方案，但优于 Quick Tunnel 的不稳定性——地址固定）。

### 回退方案
- 新网控制台【修改DNS】→【使用新网域名服务器】即可切回（24–48h 生效）；CF 侧删掉 tunnel 与 `ga` CNAME 即可，主域记录两边一致，回退无感。

---

## 补充核查（2026-12-17 实测）：整域 NS 切 CF 后「对中国国内使用」的影响（第 1/2 点）

> 应要求补查：笔记初版对第 1 点（CF NS 国内可达性）只有一句引用旧报告的判断（见 Q5 阶段 3 第 10 条），第 2 点（橙云代理对国内访客的影响/免费档流量去向/备案）未展开。以下为本次补充的**本机（大陆网络）实测 + CF 官方文档原文**。

### 第 1 点：CF 的 NS 在国内是否被墙/丢包？——DNS 层未被封，解析正常
**实测**（2026-12-17，本机大陆网络，UDP/53 直询公共 DNS，每项 3 次）：

| 解析器 | NS cloudflare.com | A www.cloudflare.com | A trycloudflare.com | A ara.ns.cloudflare.com | A bob.ns.cloudflare.com |
|---|---|---|---|---|---|
| AliDNS 223.5.5.5 | 3/3 ok avg 92ms | 3/3 ok avg 58ms → 104.16.124.96 | 3/3 ok avg 154ms | 3/3 ok avg 20ms | 3/3 ok avg 24ms |
| 114DNS 114.114.114.114 | 3/3 ok avg 119ms | 3/3 ok avg 38ms | 3/3 ok avg 41ms | 3/3 ok avg 39ms | 3/3 ok avg 42ms |
| DNSPod 119.29.29.9 | 0/3 超时 | 0/3 超时 | 0/3 超时 | 0/3 超时 | 0/3 超时 |
| 1.1.1.1（对照） | — | 3/3 ok avg ~190ms | — | — | — |
| 8.8.8.8（对照） | 3/3 ok avg 181ms | 3/3 ok avg 207ms | 3/3 ok avg 181ms | 3/3 ok avg 233ms | 3/3 ok avg 189ms |

- **结论**：阿里 DNS、114 均能正常解析 CF 的 NS 与 CF 托管记录（含 `*.ns.cloudflare.com` 本身），无 DNS 层封锁，延迟正常（20–154ms）。域名 NS 切到 CF 后，国内用户解析该域名**不会**因「CF NS 被墙」而失败。
- ⚠️ 异常观察：DNSPod 公共 DNS（119.29.29.9）从本机 UDP/53 **全部超时**（复测 5 次仍 0/5，且与 CF 无关的查询同样超时）→ 这是「本机网络到 DNSPod 的通路」问题，**不是** CF 被墙的证据；但说明国内公共 DNS 可达性存在网络/区域差异，若日后某运营商 DNS 异常，可换 resolver 排查，与 NS 是否在 CF 无关。
- 边界：单时点、单网络（本机所在大陆网络）观测；GFW 干扰具时间波动性（见第 2 点 TLS 实测对比）。

### 第 2 点：开橙云代理后国内访客体验 / 免费档流量去向 / 备案影响
**实测**（2026-12-17，本机大陆网络）：

| 路径 | 结果 |
|---|---|
| 大陆直连 → CF 边缘 TCP（104.16.124.96:443 / 104.16.123.96:443） | 5/5 ok，TCP connect med ≈200ms（TCP 层可达） |
| 大陆直连 → TLS handshake www.cloudflare.com:443 | 3/3 完成但 **med 16.4s**（本时段严重劣化，疑似国际链路 QoS/重传） |
| 大陆直连 → `https://www.cloudflare.com/cdn-cgi/trace` | 3/3 ok 但 avg 20.7s；**colo=LAX**（落地美西，非港台新） |
| 经 Clash → 同上 trace | 3/3 ok avg 365ms；**colo=NRT**（东京） |
| 早前报告（cf_tunnel_vs_zerotier_report.md，Quick Tunnel） | 直连 TTFB med 980ms vs Clash med 760ms（当时时段直连尚可） |

- **免费档流量去向**：CF 在大陆**没有 PoP**（China Network 仅 Enterprise，见下）。大陆访客访问橙云记录时，由 anycast 引到最近的**海外** PoP——本机实测直连落地 **LAX**、走代理落地 **NRT**；不同运营商/时段落地点与质量会漂移（早前报告直连 med ~1s，本次同时段 TLS med 16.4s）。
- **橙云对国内访客的实际影响**：TCP 层通（~200ms），但 TLS/HTTPS 层直连可能严重劣化且随时间波动（本次 16.4s vs 早前 ~1s）；经代理则快而稳（365ms）。→「国内手机**直连** CF 免费边缘」体验中等偏不稳定（与既有报告结论一致）；本任务场景（自己手机访问自家 PWA、Clash 常驻）实际可用。
- **对 ga 隧道子域**：既定方案就是橙云 CNAME → `<uuid>.cfargotunnel.com`（见 Q2 路线表 L68）；Named Tunnel 公共主机名按设计走 CF 边缘代理，国内手机直连质量取决于上表，Clash 常驻可保稳定。
- **对现有网站记录**：CF 导入的记录默认 **DNS-only（灰云）**，不动则国内访客仍直连源站，行为与切 NS 前一致。若把已备案的国内网站记录也开橙云，大陆访客流量会绕海外 CF 边缘再回源（延迟升、波动大），**不建议**；保持灰云即可。
- **备案**：① DNS 托管方变更不影响 ICP 备案（备案跟接入商/主机走，见 Q4 第 4 条）。② CF 免费/Pro/Business 档边缘节点全在大陆之外，**CF 本身不要求 ICP 备案**。③ 只有 **China Network（大陆节点，京东云运营）才要求「每个接入的 apex 域必须有有效 ICP 备案/许可」**，且仅 Enterprise 订阅（官方原文见下）。本任务（免费档 + ga 隧道子域）不涉及备案问题。
- **邮件**：CF 官方文档明确「**Only records used for IP address resolution — A, AAAA, and CNAME records — can be proxied**」→ MX/TXT/SPF 等**不可能**被橙云代理（面板里只能 DNS-only），邮件链路完全不受代理开关影响；剩余风险只有「NS 切换前导入记录时漏 MX/SPF」（见 Q4 第 1 条）。

**本次新增文档出处**（CF 官方，2026-12-17 抓取）：
- Proxied DNS records：`https://developers.cloudflare.com/dns/manage-dns-records/reference/proxied-dns-records/` — 原文："Only records used for IP address resolution — A, AAAA, and CNAME records — can be proxied."；"By default, all proxied records have a time to live (TTL) of Auto, which is set to 300 seconds."；"The proxy status of a DNS record defines whether requests for your domain will route through Cloudflare (proxied) or not (DNS-only)."
- China Network：`https://developers.cloudflare.com/china-network/` — 原文："The Cloudflare China Network is available as a separate subscription for customers on an Enterprise plan."；"You must have a valid ICP (Internet Content Provider) filing or license for each apex domain you wish to onboard to Cloudflare."；"…runs selected Cloudflare performance and security products on data centers located in Mainland China, operated by Cloudflare's partner JD Cloud."

---

## 注意事项 / 风险清单

| # | 事项 | 依据 |
|---|------|------|
| 1 | 域名处于转移中/禁止更新状态时无法改 NS，先解除 | 新网文章 1598 |
| 2 | 切 CF 不需要在注册商处注册 glue NS（CF NS 现成），可直接改 | 新网文章 1941 |
| 3 | 新网改 NS 生效 24–48h；解析记录级修改 1–2h | 新网文章 1210 / 2065 |
| 4 | 新网解析面板保存记录需短信验证码 | 新网文章 2043 |
| 5 | 切 NS 前必须在 CF 核对导入记录（尤其 MX/SPF），否则可能影响邮箱 | CF《Minimize downtime》 |
| 6 | Subdomain setup 仅 Enterprise；免费用户勿走子域委派路线 | CF 官方文档 |
| 7 | China Network（大陆加速）仅 Enterprise；非本任务必需 | CF 官方文档 |
| 8 | 新网 MYDNS 不支持 apex CNAME（本任务用子域，无影响） | 新网文章 452 |
| 9 | 域名未实名会 serverHold 暂停解析，切 NS 前确保状态正常 | 新网帮助中心通用规则 |
| 10 | 本次核查未登录任何账号，CF 面板实际导入结果、新网控制台按钮文案以实际界面为准（帮助文档与界面偶有版本差异） | 核查方式限制 |

---

## 证据索引

**Cloudflare 官方文档**（developers.cloudflare.com）：
- Add a site / 更改 NS 流程：`/dns/zone-settings/`、`/getting-started/add-a-site/`
- Subdomain setup（Enterprise only）：`/dns/zone-settings/subdomain-setup/`
- Minimize downtime when changing nameservers：`/dns/manage-zones/minimize-downtime/`
- China Network（Enterprise only）：`/china-network/`
- Proxied DNS records（仅 A/AAAA/CNAME 可代理，MX/TXT 不可）：`/dns/manage-dns-records/reference/proxied-dns-records/`（2026-12-17 补充核查新增）
- Tunnels / Cloudflare Tunnel 概念与路由：`/tunnels/`

**新网帮助中心**（www.xinnet.com，服务端渲染可直接抓取）：
- 1210《新网修改域名DNS方法》：`/service/cjwt/domain/guanli/1210.html` ← 核心证据（改 NS 步骤+24–48h）
- 1598《无法修改DNS服务器》：`/service/cjwt/domain/guanli/1598.html`（转移中/禁止更新限制）
- 1941《如何核验域名修改的DNS是真实有效的？》：`/service/cjwt/domain/guanli/1941.html`（第三方 DNS 可直接改；glue 需注册）
- 2043《如何进行域名解析？》：`/service/cjwt/domain/guanli/2043.html`（记录类型含 NS 子域委派；DCP 平台 dcp.xinnet.com；短信验证码）
- 2065《域名解析FAQ》：`/service/cjwt/domain/guanli/2065.html`（16 条 FAQ；记录 1–2h 生效）
- 452《为什么不能将域名本身指向CNAME记录》：`/service/cjwt/domain/guanli/452.html`

**关联本地报告**：
- [[tunnel_alternatives_report|穿透替代方案调研]]（同目录）——CF Tunnel vs ZeroNews vs cpolar/natapp/花生壳 全景对比
- [[cf_tunnel_vs_zerotier_report|CF Tunnel 实测对比]]（同目录）——CF Tunnel 实测与 Tailscale 对比
- [[zeronews_setup_notes|ZeroNews 免费版核查]]（同目录）——ZeroNews 免费档配额实测
