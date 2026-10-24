# env-build.ps1 —— Windows 上构建 Bun/Pi 所需的环境变量（不安装 Visual Studio）
#
# 用法（必须 dot-source，变量才会留在当前会话）：
#   . .\env-build.ps1 -MsvcRoot E:\tc -SdkRoot E:\sdk\c -SdkLibRoot E:\sdkx64\c
#
# 目录约定（由 fetch-msvc.ps1 生成）：
#   -MsvcRoot    : 其下有 VC\Tools\MSVC\<ver>\{include,lib\x64,bin\HostX64\x64,atlmfc\*}
#   -SdkRoot     : Windows SDK 的 c 目录：Include\<sdkver>\{ucrt,shared,um,winrt,cppwinrt}、bin\<sdkver>\x64
#   -SdkLibRoot  : SDK 的 x64 lib 目录：ucrt\x64、um\x64
#
# 会设置：VSINSTALLDIR / VCToolsInstallDir / WindowsSdkDir / WindowsSDKVersion /
#         INCLUDE / LIB / PATH（追加，不覆盖已有项）/ TMPDIR / 代理
#
# 注意：Bun 的 scripts/build.ts 在 win32 且没有 VSINSTALLDIR 时会尝试跑 scripts/vs-shell.ps1；
#       本脚本用伪造的 VSINSTALLDIR 跳过那一步，工具链完全由 INCLUDE/LIB/PATH 决定。

param(
    [Parameter(Mandatory = $true)][string]$MsvcRoot,
    [Parameter(Mandatory = $true)][string]$SdkRoot,
    [Parameter(Mandatory = $true)][string]$SdkLibRoot,
    [string]$SdkVersion = '',
    [string]$MsvcVersion = '',
    [string]$Proxy = '',   # 需要代理时传入，例如 -Proxy http://127.0.0.1:<port>；留空则不走代理
    [string]$TmpDir = '',
    [string[]]$ExtraPath = @()
)

$ErrorActionPreference = 'Stop'

if (-not $MsvcVersion) {
    $dirs = Get-ChildItem -Path (Join-Path $MsvcRoot 'VC\Tools\MSVC') -Directory -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending
    if (-not $dirs) { throw "找不到 MSVC 工具链目录: $MsvcRoot\VC\Tools\MSVC" }
    $MsvcVersion = $dirs[0].Name
}
if (-not $SdkVersion) {
    $dirs = Get-ChildItem -Path (Join-Path $SdkRoot 'Include') -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } | Sort-Object Name -Descending
    if (-not $dirs) { throw "找不到 Windows SDK include 目录: $SdkRoot\Include" }
    $SdkVersion = $dirs[0].Name
}

$Msvc = Join-Path $MsvcRoot "VC\Tools\MSVC\$MsvcVersion"
$SdkInc = Join-Path $SdkRoot "Include\$SdkVersion"
foreach ($p in @($Msvc, $SdkInc, (Join-Path $SdkLibRoot 'ucrt\x64'), (Join-Path $SdkLibRoot 'um\x64'))) {
    if (-not (Test-Path $p)) { throw "缺少目录: $p" }
}

$env:VSINSTALLDIR = $MsvcRoot
$env:VCToolsInstallDir = "$Msvc\"
$env:WindowsSdkDir = $SdkRoot
$env:WindowsSDKVersion = "$SdkVersion\"

$env:INCLUDE = @(
    (Join-Path $Msvc 'include'),
    (Join-Path $Msvc 'atlmfc\include'),
    (Join-Path $SdkInc 'ucrt'),
    (Join-Path $SdkInc 'shared'),
    (Join-Path $SdkInc 'um'),
    (Join-Path $SdkInc 'winrt'),
    (Join-Path $SdkInc 'cppwinrt')
) -join ';'

$env:LIB = @(
    (Join-Path $Msvc 'lib\x64'),
    (Join-Path $Msvc 'atlmfc\lib\x64'),
    (Join-Path $SdkLibRoot 'ucrt\x64'),
    (Join-Path $SdkLibRoot 'um\x64')
) -join ';'

$env:PATH = (@(
    (Join-Path $Msvc 'bin\HostX64\x64'),
    (Join-Path $SdkRoot "bin\$SdkVersion\x64")
) + $ExtraPath + @($env:PATH)) -join ';'

if ($Proxy) {
    $env:http_proxy = $Proxy
    $env:https_proxy = $Proxy
}
if ($TmpDir) {
    $env:TMPDIR = $TmpDir
    $env:TMP = $TmpDir
    $env:TEMP = $TmpDir
    New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null
}

Write-Host "VSINSTALLDIR=$env:VSINSTALLDIR"
Write-Host "MSVC=$MsvcVersion  SDK=$SdkVersion"
