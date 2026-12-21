---
type: context
status: active
tags: [research, shelf]
description: 调研与评估报告货架契约
---
# research — 调研与评估报告货架

One job: 存放对手机访问方案的调研 / 评估结论，供后续决策直接引用（别重做调研）。

## 这里有什么

| 文件 | 主题 |
|---|---|
| `cf_tunnel_vs_zerotier_report.md` | Cloudflare Tunnel vs Tailscale Funnel vs ZeroTier 实测 |
| `tunnel_alternatives_report.md` | 穿透替代方案全景与排序（dsh 插件 / tailcat / FRP / cpolar…） |
| `cloudflare_xinnet_domain_notes.md` | 新网域名 × CF Named Tunnel 核查 |
| `tailcat_and_tunnels_investigation.md` | Tailcat / 多隧道架构只读调查 |
| `zeronews_setup_notes.md` | ZeroNews 免费版控制台核查与配额 |
| `android_app_assessment.md` | PWA → 完整 Android APP 难度 / 工作量评估 |

`_index.md` 由 `_tools/index.py` 生成，勿手改。

## 写一篇新报告的契约

- 输入：本次调研的事实 / 实测输出；参考：既有报告（用 `[[文件名]]` 互引，不复制结论）。
- 格式：YAML frontmatter（type: research / status: done / tags / description）+ 一级标题 + 结论先行。
- 输出：本目录 `*.md`。
- Check：事实来自实测或官方文档并标明日期；`python -I _tools/links.py` 通过；跑 `python -I _tools/index.py research` 刷新索引。

Do NOT load: `_archive/`（历史材料）与 `android-app/` 源码。
