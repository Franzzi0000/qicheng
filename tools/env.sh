#!/usr/bin/env bash
# 小说工作台 —— 构建环境（Linux / Android）
# 用法：source tools/env.sh

export JAVA_HOME="${JAVA_HOME:-/home/user/devtools/jdk17}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export NDK_HOME="${NDK_HOME:-$ANDROID_HOME/ndk/27.0.12077973}"

# 本环境中存在空字符串代理变量，会导致 Gradle / sdkmanager 报错，必须清理
unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy ALL_PROXY all_proxy

export PATH="$HOME/.cargo/bin:$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"