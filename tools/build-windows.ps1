# 在本地 Windows 上构建单文件免安装版（仅一个 exe，已内嵌 WebView2Loader.dll）。
# 用法（PowerShell 7+ 或 Windows PowerShell 5.1）：
#   .\tools\build-windows.ps1
#
# 说明：
# - 工程放在纯 ASCII 路径（E:\Dev\novel-workbench）；MinGW ld 无法处理含中文的用户目录路径。
# - 使用 Rust GNU 工具链 + WinLibs MinGW-w64 GCC 链接；桌面端 release 配置默认隐藏控制台窗口。
# - WebView2Loader.dll 已作为资源内嵌进 exe，并由启动代码释放到
#   %LOCALAPPDATA%\com.novelworkbench.app\WebView2Loader\<version>\ 后加载；配合同名转发垫片，
#   exe 的 PE 导入表不再依赖 WebView2Loader.dll，单个 exe 复制到任意目录即可直接运行。
# - 构建产物：dist\qicheng-v<version>-windows-x64.exe 及 .sha256。
# - 运行环境：Windows 10/11 x64，需要系统已安装 WebView2 Runtime（Win11 通常自带）。

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$AppDir = Join-Path $Root "apps\app"
$Version = (Get-Content -LiteralPath (Join-Path $AppDir "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json).version

$CargoHome = "E:\Dev\rust\cargo"
$RustupHome = "E:\Dev\rust\rustup"
$MingwBin = "E:\Dev\mingw64\bin"
$PnpmDir = "C:\Users\$env:USERNAME\.local\bin"

$MingwGcc = Join-Path $MingwBin "x86_64-w64-mingw32-gcc.exe"
if (-not (Test-Path -LiteralPath $MingwGcc)) {
    throw "未找到 WinLibs MinGW GCC：$MingwGcc"
}

$env:CARGO_HOME = $CargoHome
$env:RUSTUP_HOME = $RustupHome
$env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-gnu"
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = $MingwGcc
if (-not $env:CARGO_BUILD_JOBS) { $env:CARGO_BUILD_JOBS = "2" }
$env:PATH = "$MingwBin;$CargoHome\bin;$PnpmDir;$env:PATH"

Push-Location $AppDir
try {
    & pnpm tauri build --no-bundle --ci
    if ($LASTEXITCODE -ne 0) { throw "Tauri Windows 构建失败，退出码 $LASTEXITCODE" }
} finally {
    Pop-Location
}

$ReleaseDir = Join-Path $Root "apps\app\src-tauri\target\release"
$Exe = Join-Path $ReleaseDir "app.exe"
if (-not (Test-Path -LiteralPath $Exe)) { throw "未找到 Windows 可执行文件：$Exe" }

$Dist = Join-Path $Root "dist"
New-Item -ItemType Directory -Path $Dist -Force | Out-Null
$OutExe = Join-Path $Dist "qicheng-v$Version-windows-x64.exe"

Copy-Item -LiteralPath $Exe -Destination $OutExe -Force
$Hash = (Get-FileHash -LiteralPath $OutExe -Algorithm SHA256).Hash.ToLowerInvariant()
$Hash | Set-Content -LiteralPath "$OutExe.sha256" -Encoding ASCII

# 清理旧版 zip / 目录产物（同一版本旧命名），保留其他历史版本。
foreach ($Legacy in @("qicheng-v$Version-windows-x64-portable.zip", "qicheng-v$Version-windows-x64-portable.zip.sha256")) {
    Remove-Item -LiteralPath (Join-Path $Dist $Legacy) -Force -ErrorAction SilentlyContinue
}
Remove-Item -LiteralPath (Join-Path $Dist "qicheng-v$Version-windows-x64-portable") -Recurse -Force -ErrorAction SilentlyContinue

Write-Host "[build] Single EXE ready: $OutExe"
Write-Host "[build] SHA256: $Hash"