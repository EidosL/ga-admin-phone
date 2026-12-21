# GA Admin phone — ICM Root Router

> L0 入口。先读本文件，再按任务路由到**一个**目录的 `CONTEXT.md`；不要预加载 `_archive/`。

## 这是什么

GA Admin（本机 51775 服务）的**手机端访问**项目：PWA 手机版、公网隧道选型、Android APK 壳、安装教程、配色方案。
稳定结论沉淀在目录文档里；`project_memory.md` 只记跨会话避坑与活日志（GA 固定路径，勿移动）。

## Where things live

| Folder | What it holds |
|---|---|
| `research/` | 调研/评估报告货架（隧道选型、域名、ZeroNews、Tailcat、APK 评估），`_index.md` 自动生成 |
| `android-app/` | Capacitor 9 Android 壳工程 + toolchain（JDK21/SDK37，2.1GB），构建脚本 `build_apk.bat` |
| `deliverables/` | 离开工作区的产物：`GA-Admin-debug.apk`（当前 v8）、`tutorial/`、`theme_concepts.html`、`palette_verify/` 验收证据 |
| `_archive/` | 历史材料（`tutorial.7z` 旧教程、`scratch/` 源码摘录与 bench 脚本、迁移前备份）——**不自动加载，不删除** |
| `_tools/` | 标准库脚本：`links.py` 查链接、`index.py` 生成 `_index.md`、`viz.py` 画图 |
| `project_memory.md` | GA 项目记忆（跨会话避坑 / 活日志） |

## Route by what you need

| If your task is about... | Read | Then stop at |
|---|---|---|
| 隧道/域名/ZeroNews/Tailcat/APK 路线选型（先看已有结论，别重做调研） | `research/CONTEXT.md` | 对应报告 |
| 改 APK 壳、重打 APK | `android-app/CONTEXT.md` | `build_apk.bat` + 校验 APK |
| 教程、APK 产物、主题概念页、色板验收证据 | `deliverables/CONTEXT.md` | 对应产物 |
| 当前运行态 / 踩过的坑 / 最近改动 | `project_memory.md` | — |
| 校验工作区链接 | `python -I _tools/links.py` | 0 broken |

## The one rule

一份事实只放一个家：结论写在 `research/` 或 `project_memory.md`，其他文件用 `[[文件名]]` 链接，不复制。
