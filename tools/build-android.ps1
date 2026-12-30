# 在本地 Windows 上构建 Android 安装包（默认 release，可加 -Debug 构建 debug）。
# 用法（PowerShell 7+ 或 Windows PowerShell 5.1）：
#   .\tools\build-android.ps1            # release 签名安装包
#   .\tools\build-android.ps1 -Debug     # debug 调试包
#
# 说明：
# - 工程放在纯 ASCII 路径（E:\Dev\novel-workbench）；MinGW ld 无法处理含中文的用户目录路径。
# - 宿主（Windows）Rust 工具链使用 GNU target，并指定由 WinLibs MinGW-w64 GCC 负责链接。
# - release 包使用工程根目录 android-signing/ 下的 qicheng-release.jks 签名（不随源码包分发）。
# - 脚本会清理 gen/android/app/build 与 jniLibs，避免旧 .so 残留导致 APK 体积翻倍或 debug/release 混用。

param(
    [switch]$Debug
)

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$AppDir = Join-Path $Root "apps\app"
$Version = (Get-Content -LiteralPath (Join-Path $AppDir "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json).version

$JdkHome = "E:\Dev\jdk\jdk-21.0.13.1+2"
$AndroidSdk = "E:\Dev\android-sdk"
$NdkHome = Join-Path $AndroidSdk "ndk\28.2.13676358"
$GradleHome = "E:\Dev\gradle-home"
$CargoHome = "E:\Dev\rust\cargo"
$RustupHome = "E:\Dev\rust\rustup"
$MingwBin = "E:\Dev\mingw64\bin"
$PnpmDir = "C:\Users\$env:USERNAME\.local\bin"

$IsDebug = [bool]$Debug
$Profile = if ($IsDebug) { "debug" } else { "release" }
$ProfileCapitalized = if ($IsDebug) { "Debug" } else { "Release" }

$MingwGcc = Join-Path $MingwBin "x86_64-w64-mingw32-gcc.exe"
if (-not (Test-Path -LiteralPath $MingwGcc)) {
    throw "未找到 WinLibs MinGW GCC：$MingwGcc"
}
$KeystoreProps = Join-Path $Root "android-signing\keystore.properties"
if (-not $IsDebug -and -not (Test-Path -LiteralPath $KeystoreProps)) {
    throw "缺少 release 签名配置：$KeystoreProps"
}

$env:JAVA_HOME = $JdkHome
$env:ANDROID_HOME = $AndroidSdk
$env:ANDROID_SDK_ROOT = $AndroidSdk
$env:NDK_HOME = $NdkHome
$env:GRADLE_USER_HOME = $GradleHome
$env:CARGO_HOME = $CargoHome
$env:RUSTUP_HOME = $RustupHome
$env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-gnu"
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = $MingwGcc
if (-not $env:CARGO_BUILD_JOBS) { $env:CARGO_BUILD_JOBS = "2" }
$env:PATH = "$MingwBin;$CargoHome\bin;$PnpmDir;$JdkHome\bin;$AndroidSdk\platform-tools;$env:PATH"

$AndroidProject = Join-Path $Root "apps\app\src-tauri\gen\android"
Remove-Item (Join-Path $AndroidProject "app\build") -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $AndroidProject "app\src\main\jniLibs") -Recurse -Force -ErrorAction SilentlyContinue

$TauriLog = Join-Path $env:TEMP "qicheng-android-build-$Profile.log"
$TauriArgs = @("tauri", "android", "build", "--apk", "--target", "aarch64", "--ci")
if ($IsDebug) { $TauriArgs += "--debug" }
$tauriExit = 0
Push-Location $AppDir
try {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & pnpm @TauriArgs *>&1 | Tee-Object -FilePath $TauriLog
    $tauriExit = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $prevEap
    Pop-Location
}

if ($tauriExit -ne 0) {
    $logText = if (Test-Path -LiteralPath $TauriLog) { Get-Content -LiteralPath $TauriLog -Raw } else { "" }
    $SoPath = Join-Path $Root "apps\app\src-tauri\target\aarch64-linux-android\$Profile\libapp_lib.so"
    if ($logText -match "Failed to create a symbolic link" -and (Test-Path -LiteralPath $SoPath)) {
        # Windows 未开启开发者模式且非管理员时无法创建符号链接（返回 os error 203，而 cargo-mobile2 只对 1314 回退为复制）。
        # 此时 Rust 库已由 Tauri 编译完成：手动复制 .so 到 jniLibs，跳过 Gradle 的 rust 构建任务，直接调用 Gradle 打包。
        Write-Warning "创建符号链接被系统拒绝，改用复制动态库后直接运行 Gradle 的方式打包。"
        $JniDir = Join-Path $AndroidProject "app\src\main\jniLibs\arm64-v8a"
        New-Item -ItemType Directory -Path $JniDir -Force | Out-Null
        Copy-Item -LiteralPath $SoPath -Destination (Join-Path $JniDir "libapp_lib.so") -Force
        $AndroidConf = Join-Path $AndroidProject "app\src\main\assets\tauri.conf.json"
        if (Test-Path -LiteralPath $AndroidConf) {
            (Get-Content -LiteralPath $AndroidConf -Raw) -replace '"version":"[^"]*"', "`"version`":`"$Version`"" | Set-Content -LiteralPath $AndroidConf -Encoding UTF8 -NoNewline
        }
        Push-Location $AndroidProject
        try {
            & (Join-Path $AndroidProject "gradlew.bat") "assembleUniversal$ProfileCapitalized" "-PabiList=arm64-v8a" "-ParchList=arm64" "-PtargetList=aarch64" "-x" "rustBuildUniversal$ProfileCapitalized" *>&1 | Tee-Object -FilePath $TauriLog -Append
            if ($LASTEXITCODE -ne 0) { throw "Gradle 打包失败，退出码 $LASTEXITCODE" }
        } finally {
            Pop-Location
        }
    } else {
        throw "Tauri Android 构建失败，退出码 $tauriExit（日志：$TauriLog）"
    }
}

$Apk = Join-Path $AndroidProject "app\build\outputs\apk\universal\$Profile\app-universal-$Profile.apk"
if (-not (Test-Path -LiteralPath $Apk)) { throw "未找到 APK：$Apk（日志：$TauriLog）" }

$Dist = Join-Path $Root "dist"
New-Item -ItemType Directory -Path $Dist -Force | Out-Null
$OutApk = Join-Path $Dist "qicheng-v$Version-arm64-$Profile.apk"
Copy-Item -LiteralPath $Apk -Destination $OutApk -Force

$Sha = [System.Security.Cryptography.SHA256]::Create()
$Stream = [System.IO.File]::OpenRead($OutApk)
try {
    $Hash = ([BitConverter]::ToString($Sha.ComputeHash($Stream)) -replace "-", "").ToLowerInvariant()
} finally {
    $Stream.Dispose()
    $Sha.Dispose()
}
$Hash | Set-Content -LiteralPath "$OutApk.sha256" -Encoding ASCII
Write-Host "[build] APK ready: $OutApk"
Write-Host "[build] SHA256: $Hash"