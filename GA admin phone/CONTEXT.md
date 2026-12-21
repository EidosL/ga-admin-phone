---
type: context
status: active
tags: [ga-admin-phone, icm]
description: GA Admin phone 工作区地图与维护契约
---
# GA Admin phone — 工作区契约

一句话：GA Admin（本机 51775）手机访问项目的知识货架 + 构建工厂 + 交付产物。

## 目录与角色

| 目录 | 角色 | 入口 |
|---|---|---|
| `research/` | 货架（知识产物：调研/评估报告） | `research/CONTEXT.md` |
| `android-app/` | 工厂（Capacitor 构建工程 + toolchain） | `android-app/CONTEXT.md` |
| `deliverables/` | 货架（产物：APK、教程、主题页、验收证据） | `deliverables/CONTEXT.md` |
| `_archive/` | 历史（不自动加载，不删） | — |
| `_tools/` | 脚本 | — |

根目录只有入口（`AGENTS.md` / `CONTEXT.md`）与 GA 固定路径 `project_memory.md`，不放散件。

## 维护规则

1. 新调研报告 → `research/`，带 frontmatter（type/status/tags/description），文末「关联」用 `[[文件名]]`；跑 `python -I _tools/index.py research` 刷新 `research/_index.md`。
2. 新产物 → `deliverables/`；重打 APK 后手动覆盖 `deliverables/GA-Admin-debug.apk`。
3. 旧版本 / 一次性材料 → `_archive/`，不删除。
4. 校验：`python -I _tools/links.py`（0 broken 才算通过）。wikilink 按文件名解析，全项目文件名保持唯一。
5. `android-app/build_apk.bat` 与 `android-app/android/local.properties` 写死了自身绝对路径，移动 `android-app/` 必须同步改这两处。
6. 迁移前快照：`_archive/icm_pre_migration_backup_20261218.zip`；迁移提案：`_archive/icm_restructure_proposal.md`。
