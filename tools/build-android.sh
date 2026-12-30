#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$ROOT/tools/env.sh"

# 首次使用时安装 Gradle 国内镜像初始化脚本（已存在则不动，避免覆盖用户自己的配置）
if [ ! -f "$HOME/.gradle/init.gradle" ]; then
  mkdir -p "$HOME/.gradle"
  cp "$ROOT/tools/gradle-mirror-init.gradle" "$HOME/.gradle/init.gradle"
  echo "[build] Installed Gradle mirror init script to ~/.gradle/init.gradle"
fi

cd "$ROOT/apps/app"
# 增量打包偶尔会在 APK 签名块里残留上一版 .so 的旧数据（体积翻倍），每次先清掉 Android 构建产物
rm -rf "$ROOT/apps/app/src-tauri/gen/android/app/build"
pnpm install
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" pnpm tauri android build --debug --apk --target aarch64 --ci

APK="$ROOT/apps/app/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk"
mkdir -p "$ROOT/dist"
cp "$APK" "$ROOT/dist/novel-workbench-v0.8.8-m1-arm64-debug.apk"
(cd "$ROOT/dist" && sha256sum "novel-workbench-v0.8.8-m1-arm64-debug.apk" | tee "novel-workbench-v0.8.8-m1-arm64-debug.apk.sha256")
echo "[build] APK ready: $ROOT/dist/novel-workbench-v0.8.8-m1-arm64-debug.apk"