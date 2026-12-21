---
type: context
status: active
tags: [deliverables, shelf]
description: 交付产物货架契约
---
# deliverables — 交付产物货架

One job: 存放离开工作区的成品与验收证据（只读引用，勿在此写草稿）。

## 这里有什么

| 路径 | 是什么 |
|---|---|
| `GA-Admin-debug.apk` | 当前 APK（v9：新增 GADownload.saveTextFile 原生文本保存桥；同调试证书可覆盖安装） |
| `tutorial/` | 手机版安装配置教程三件套（`index.html` 人类版 / `tutorial.json` 步骤 / `AGENT_QUICKSTART.md` Agent 版 + `preview1.png`） |
| `theme_concepts.html` | 4 套温润双模色板概念对比页 |
| `palette_verify/` | 色板 Playwright 验收：`verify_palette.py` + 2 张截图（脚本 `OUT_DIR` 指向本目录） |
| `ga-admin-mobile-pwa-r37-apk-v9.zip` | 对外分发干净包（4,708,503 B，SHA-256 `16b5defe45117d99e462bf59b681102e83f2cca8c5407a7c01c064aa1d8eb89a`）：41 条目，含 `web/` PWA R37（30 文件）、`server/` 反代与启停脚本（已去硬编码路径 + `requirements.txt` + `.mobile_token.example`）、`start-pwa.bat`、`.gitignore`、`README.md` 与 `android/GA-Admin-debug.apk` v9（未在全新机器解压实跑） |

## Check

- 每个产物有对应来源记录：APK 见 `../android-app/BUILD_REPORT.md`，教程事实核验日期见教程内标注，色板验收见 `palette_verify/`。
- 旧版教程快照在 `../_archive/tutorial.7z`（已被 `tutorial/` 取代）。
