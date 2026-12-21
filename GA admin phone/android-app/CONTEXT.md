---
type: context
status: active
tags: [android, capacitor, factory]
description: Capacitor Android 壳工程与构建契约
---
# android-app — Android 壳工厂

One job: 把 Capacitor 远程壳（`com.gaagent.gadmin`）构建成 debug APK。

## Inputs

- 壳页：`shell/index.html`（本地 profile hub；改后先 `npx cap copy android`）
- 原生：`android/app/src/main/java/com/gaagent/gadmin/MainActivity.java`（GAHub 桥 / openHub / switchHost）
- 配置：`capacitor.config.json`、`android/local.properties`（SDK 绝对路径）
- Toolchain：`toolchain/jdk21`（必须 JDK21）、`toolchain/android-sdk`（SDK 37）

## Process

1. 跑 `build_apk.bat`（内部 `cd android && gradlew.bat assembleDebug`，日志写 `build.log`，完成写 `build.done`）。
2. 产物在 `android/app/build/outputs/apk/debug/app-debug.apk`；**bat 不自动复制**，手动覆盖 `../deliverables/GA-Admin-debug.apk`。
3. 版本记录追加到 `BUILD_REPORT.md`。

## Outputs

- `../deliverables/GA-Admin-debug.apk`

## Check

- `build.log` 末尾 `EXITCODE=0` 且 `build.done` 存在；APK 大小 / SHA-256 与 `BUILD_REPORT.md` 最新一节一致。

## 注意

- 本目录含 2.1GB toolchain，不要移动目录：`build_apk.bat` 与 `android/local.properties` 写死了绝对路径。
