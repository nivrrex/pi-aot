# fetch-msvc.ps1 —— 不安装 Visual Studio，直接取 MSVC 工具链 + Windows SDK
#
# 为什么需要它：本机实测 vs_BuildTools.exe / vs_installer.exe 在 /finalizeInstall 之后
# 直接退出 0、不安装任何组件（日志 "Didn't find any channel feed"），卸载重装/清实例/
# --passive/--channelUri 都无效。VS 的 payload 本身是可下载的 .vsix，于是绕过安装器。
#
# 数据来源：
#   1) https://aka.ms/vs/17/release/channel      → VisualStudio.vsman（catalog，约 18 MB，JSON）
#   2) catalog 里 packages[].payloads[0].url     → 各组件 .vsix（zip）
#   3) NuGet（国内会镜像到 nuget.azure.cn）      → Windows SDK 的 include 与 x64 lib
#
# 用法：
#   .\fetch-msvc.ps1 -Dest E:\pi-aot\tc-root -Proxy <proxy-url>
#   生成：
#     <Dest>\TC\VC\Tools\MSVC\<ver>\...        （clang-cl 需要的 include/lib/atl）
#     <Dest>\sdk\c\Include\<sdkver>\...        （Windows SDK 头）
#     <Dest>\sdkx64\c\{ucrt,um}\x64\*.lib      （Windows SDK 库）
#   然后：
#     . .\env-build.ps1 -MsvcRoot <Dest>\TC -SdkRoot <Dest>\sdk\c -SdkLibRoot <Dest>\sdkx64\c
#
# 状态：脚本整合自 2026-10-24 实测通过的手工步骤，并用它完整复跑过一次（同一台机器、同一代理）。
#       换 catalog 版本后包 id 的前缀（14.44.17.14）可能变化，脚本按正则取最高版本，不写死。

param(
    [Parameter(Mandatory = $true)][string]$Dest,
    [string]$Proxy = '',   # 需要代理时传入，例如 -Proxy http://127.0.0.1:<port>；留空则不走代理
    [string]$SdkNugetVersion = '10.0.26100.1742',
    [string]$ChannelUrl = 'https://aka.ms/vs/17/release/channel',
    [string]$WorkDir = ''
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Get-File([string]$Url, [string]$OutFile) {
    $args = @{ Uri = $Url; OutFile = $OutFile; UseBasicParsing = $true }
    if ($Proxy) { $args.Proxy = $Proxy }
    Invoke-WebRequest @args
}

function Expand-Zip([string]$Zip, [string]$To) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    New-Item -ItemType Directory -Path $To -Force | Out-Null
    [System.IO.Compression.ZipFile]::ExtractToDirectory($Zip, $To)
}

if (-not $WorkDir) { $WorkDir = Join-Path $Dest '_download' }
New-Item -ItemType Directory -Path $Dest, $WorkDir -Force | Out-Null

Write-Host "== 1/5 取 VS channel manifest"
$chman = Join-Path $WorkDir 'channel.json'
Get-File $ChannelUrl $chman
$ch = Get-Content $chman -Raw | ConvertFrom-Json
$catalogUrl = ($ch.channelItems | Where-Object { $_.type -eq 'Manifest' } | Select-Object -First 1).payloads[0].url
if (-not $catalogUrl) { throw "channel 里没有 Manifest 项" }

Write-Host "== 2/5 取 catalog（约 18 MB）"
$catalogPath = Join-Path $WorkDir 'catalog.json'
Get-File $catalogUrl $catalogPath
$catalog = Get-Content $catalogPath -Raw | ConvertFrom-Json

# 需要的六个包；按版本号取最高
$wanted = @(
    'Tools\.HostX64\.TargetX64\.base',
    'CRT\.Headers\.base',
    'CRT\.x64\.Desktop\.base',
    'CRT\.x64\.OneCore\.Desktop\.base',
    'ATL\.Headers\.base',
    'ATL\.X64\.base'
)
$selected = @{}
foreach ($pkg in $catalog.packages) {
    foreach ($w in $wanted) {
        if ($pkg.id -match "^Microsoft\.VC\.(\d+\.\d+\.\d+\.\d+)\.$w$" -and $pkg.payloads -and $pkg.payloads[0].url) {
            $ver = $matches[1]
            $key = $w
            if (-not $selected.ContainsKey($key) -or [version]$ver -gt [version]$selected[$key].Version) {
                $selected[$key] = @{ Version = $ver; Id = $pkg.id; Url = $pkg.payloads[0].url }
            }
        }
    }
}
if ($selected.Count -ne $wanted.Count) {
    $missing = $wanted | Where-Object { -not $selected.ContainsKey($_) }
    throw "catalog 里缺包: $($missing -join ', ')。catalog 版本变了，需要重新核对包名。"
}
$toolchainVersion = ($selected.Values | Sort-Object { [version]$_.Version } -Descending)[0].Version
Write-Host "   MSVC 工具链版本: $toolchainVersion"

Write-Host "== 3/5 下载并展开 MSVC/ATL 组件"
$msvcRoot = Join-Path $Dest 'TC'
$actualMsvcVersion = ''
foreach ($k in $selected.Keys) {
    $item = $selected[$k]
    $name = ($item.Id -replace '[^\w\.\-]', '_')
    $zip = Join-Path $WorkDir "$name.vsix"
    if (-not (Test-Path $zip)) {
        Write-Host "   $(Split-Path -Leaf $zip)"
        Get-File $item.Url $zip
    }
    $out = Join-Path $WorkDir "x_$name"
    if (-not (Test-Path $out)) { Expand-Zip $zip $out }
    # 注意：vsix 内目录名是工具链版本（如 14.44.35207），不是包 id 里的版本（如 14.44.17.14）。
    $msvcBase = Join-Path $out 'Contents\VC\Tools\MSVC'
    $verDirs = @(Get-ChildItem -Path $msvcBase -Directory -ErrorAction SilentlyContinue)
    if ($verDirs.Count -eq 0) { throw "vsix 结构不认识（$msvcBase 下没有版本目录）: $($item.Id)" }
    $firstDir = $verDirs[0]
    $verDir = $firstDir.Name
    if (-not $actualMsvcVersion) { $actualMsvcVersion = $verDir }
    elseif ($verDir -ne $actualMsvcVersion) { throw "组件工具链版本不一致: $verDir vs $actualMsvcVersion（$($item.Id)）" }
    $dstDir = Join-Path $msvcRoot "VC\Tools\MSVC\$verDir"
    New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
    Copy-Item -Path (Join-Path $firstDir.FullName '*') -Destination $dstDir -Recurse -Force
}

# msvcrt.lib / vcruntime.lib / oldnames.lib / delayimp.lib 只在 OneCore/Store 包里，
# 但构建脚本按桌面路径 lib\x64 找它们，这里统一放到 lib\x64。
$toolchainVersion = $actualMsvcVersion
$msvcVerDir = Join-Path $msvcRoot "VC\Tools\MSVC\$actualMsvcVersion"
foreach ($extra in @('lib\onecore\x64', 'lib\x64')) {
    $oneCoreId = ($selected['CRT\.x64\.OneCore\.Desktop\.base'].Id -replace '[^\w\.\-]', '_')
    $srcDir = Join-Path $WorkDir "x_$oneCoreId\Contents\VC\Tools\MSVC\$actualMsvcVersion\$extra"
    if (Test-Path $srcDir) {
        foreach ($f in @('msvcrt.lib', 'vcruntime.lib', 'oldnames.lib', 'delayimp.lib')) {
            $f1 = Join-Path $srcDir $f
            $f2 = Join-Path $msvcVerDir "lib\x64\$f"
            if ((Test-Path $f1) -and -not (Test-Path $f2)) { Copy-Item $f1 $f2 -Force; Write-Host "   补 $f" }
        }
    }
}

Write-Host "== 4/5 取 Windows SDK（NuGet）"
$nuget = 'https://api.nuget.org/v3-flatcontainer'
$sdkPkgs = @{
    'microsoft.windows.sdk.cpp'     = (Join-Path $Dest 'sdk');
    'microsoft.windows.sdk.cpp.x64' = (Join-Path $Dest 'sdkx64')
}
foreach ($name in $sdkPkgs.Keys) {
    $nupkg = Join-Path $WorkDir "$name.$SdkNugetVersion.nupkg"
    if (-not (Test-Path $nupkg)) {
        Get-File "$nuget/$name/$SdkNugetVersion/$name.$SdkNugetVersion.nupkg" $nupkg
    }
    $target = $sdkPkgs[$name]
    if (-not (Test-Path $target)) { Expand-Zip $nupkg $target }
}

Write-Host "== 5/5 自检（clang-cl + lld-link，需要 LLVM 23.1.x 在 PATH 上）"
$hello = Join-Path $WorkDir 'hello.c'
Set-Content -Path $hello -Encoding ascii -Value @'
#include <stdio.h>
int main(void) { printf("toolchain-ok\n"); return 0; }
'@
# LLVM 常见安装位置，PATH 上没有时补进去（env-build.ps1 只追加、不覆盖）
foreach ($cand in @('C:\Program Files\LLVM\bin', (Join-Path $env:LOCALAPPDATA 'Programs\LLVM\bin'))) {
    if ((Test-Path (Join-Path $cand 'clang-cl.exe')) -and ($env:PATH -notlike "*$cand*")) {
        $env:PATH = "$cand;$env:PATH"
    }
}
$clang = Get-Command clang-cl.exe -ErrorAction SilentlyContinue
if (-not $clang) {
    Write-Warning '   PATH 里没有 clang-cl.exe，跳过自检（先装 LLVM 23.1.x）'
} else {
    # 自检必须在 env-build 的环境里跑，否则 INCLUDE/LIB 为空
    . (Join-Path $PSScriptRoot 'env-build.ps1') -MsvcRoot $msvcRoot `
        -SdkRoot (Join-Path $Dest 'sdk\c') -SdkLibRoot (Join-Path $Dest 'sdkx64\c') `
        -Proxy $Proxy
    Push-Location $WorkDir
    try {
        & clang-cl.exe /c hello.c /Fohello.obj
        if ($LASTEXITCODE -ne 0) { throw 'clang-cl 编译失败' }
        & lld-link.exe hello.obj /out:hello.exe /defaultlib:msvcrt kernel32.lib
        if ($LASTEXITCODE -ne 0) { throw 'lld-link 链接失败（多为 INCLUDE/LIB 未设置，先 dot-source env-build.ps1）' }
        $out = & .\hello.exe
        if ($out -ne 'toolchain-ok') { throw "自检输出异常: $out" }
        Write-Host '   工具链自检通过'
    } finally { Pop-Location }
}

Set-Content -Path (Join-Path $Dest 'toolchain.txt') -Encoding utf8 -Value @(
    "msvc=$toolchainVersion"
    "sdk=$SdkNugetVersion"
    "catalog=$catalogUrl"
)
Write-Host "完成: $Dest"
