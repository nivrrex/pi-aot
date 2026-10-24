# build-aot-win.ps1 —— 在 Windows 上用带 --aot 的 Bun 编译 Pi 0.87.1
#
# 前提：
#   1) AOT_BUN 必须是自建的 AOT 分支产物（PR oven-sh/bun#45631，commit a3f9056）。
#      官方 bun 1.4.4 不认识 --aot 且**静默忽略**未知参数，所以第一步就是硬校验。
#   2) 先跑 windows\fetch-msvc.ps1 取工具链，并 dot-source env-build.ps1。
#   3) Pi 源码已构建：npm ci --ignore-scripts && npm run build:offline
#      （用 build:offline，跳过会实时拉 models.dev 的 generate-models；模型数据用
#       @earendil-works/pi-ai@0.87.1 的 npm 快照，见 baseline.md §4.1）
#
# 用法：
#   . .\windows\env-build.ps1 -MsvcRoot E:\tc -SdkRoot E:\sdk\c -SdkLibRoot E:\sdkx64\c `
#       -ExtraPath 'C:\Program Files\LLVM\bin','E:\nasm','E:\cmake\bin','E:\go\bin'
#   .\windows\build-aot-win.ps1 -Bun E:\bun\build\release\bun.exe -PiSrc E:\pi-src
#
# 退出码：0 成功；非 0 失败（不做"看起来成功"的降级）。

param(
    [Parameter(Mandatory = $true)][string]$Bun,
    [string]$PiSrc = (Join-Path (Split-Path $PSScriptRoot -Parent) 'pi-src'),
    [string]$Out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'out\aot'),
    [string]$BuildDir = (Join-Path (Split-Path $PSScriptRoot -Parent) 'build-aot-dist'),
    [string]$LogDir = (Join-Path (Split-Path $PSScriptRoot -Parent) 'logs'),
    [string]$AssetSrc = '',
    [string]$Native = '',
    [string]$PatchScript = (Join-Path (Split-Path $PSScriptRoot -Parent) 'aot-patch-native.mjs'),
    [string]$Prelude = (Join-Path (Split-Path $PSScriptRoot -Parent) 'config\aot-prelude.d.ts')
)

$ErrorActionPreference = 'Stop'
function Fail([string]$Msg) { Write-Host "FAIL: $Msg" -ForegroundColor Red; exit 1 }
function Step([string]$Msg) { Write-Host "== $Msg" -ForegroundColor Cyan }

$PkgRoot = Split-Path $PSScriptRoot -Parent

if (-not (Test-Path $Bun)) { Fail "找不到 bun: $Bun" }
if (-not (Test-Path (Join-Path $PiSrc 'packages\coding-agent\dist\bun\cli.js'))) {
    Fail "缺少 $PiSrc\packages\coding-agent\dist\bun\cli.js（先 npm ci --ignore-scripts && npm run build:offline）"
}
if (-not (Test-Path (Join-Path $PiSrc 'packages\tui\dist\native-platform.js'))) {
    Fail "缺少 $PiSrc\packages\tui\dist\native-platform.js（tui 未构建）"
}
if (-not $Native) {
    $Native = Join-Path $PiSrc 'packages\tui\native\win32\prebuilds\win32-x64\win32-platform.node'
}
if (-not (Test-Path $Native)) { Fail "缺少原生插件: $Native" }
if (-not $AssetSrc) {
    # pi 安装目录（官方 pi.exe 旁边就是 theme/ native/ assets/ ...）
    $AssetSrc = if ($env:PI_HOME) { $env:PI_HOME } else { Join-Path $env:USERPROFILE 'pi' }
}

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
if (-not $env:TMPDIR) {
    $env:TMPDIR = Join-Path $PkgRoot 'tmp'
    New-Item -ItemType Directory -Path $env:TMPDIR -Force | Out-Null
}

# 1) 硬校验：这个 bun 到底认不认 --aot
Step '1/6 校验 bun 的 --aot 支持'
$help = & $Bun build --help 2>&1 | Out-String
& $Bun --version
if ($help -notmatch '--aot') {
    Fail @"
这个 bun 不认识 --aot（官方稳定版会静默忽略该参数，产物与不加 --aot 逐比特相同）。
需要自建的 AOT 分支产物：PR oven-sh/bun#45631，commit a3f9056，Windows 目标。
"@
}
Write-Host '  --aot 已支持'

# 2) 生成构建目录（dist 副本 + 私有 node_modules + win32 原生插件静态化）
Step '2/6 生成构建目录并打原生插件补丁'
& node $PatchScript --dist (Join-Path $PiSrc 'packages\coding-agent\dist') --out $BuildDir `
    --tui (Join-Path $PiSrc 'packages\tui') --native $Native `
    --node-modules (Join-Path $PiSrc 'node_modules') --platform win32 2>&1 |
    Tee-Object -FilePath (Join-Path $LogDir 'patch.log')
if ($LASTEXITCODE -ne 0) { Fail "补丁脚本失败（exit $LASTEXITCODE），见 $(Join-Path $LogDir 'patch.log')" }

# 3) 渲染 tsconfig（extends tsconfig.base.json；不能 extends tsconfig.json：后者带 paths 会打散 Bun 内置声明）
Step '3/6 写 aot-tsconfig.json + aot-prelude.d.ts'
$base = (Join-Path $PiSrc 'tsconfig.base.json').Replace('\', '/')
$preludePath = (Join-Path $BuildDir 'aot-prelude.d.ts').Replace('\', '/')
$baseUrl = $PiSrc.Replace('\', '/')
$tsconfig = @"
{
  "extends": "$base",
  "compilerOptions": {
    "noEmit": true,
    "lib": ["ES2022"],
    "types": [],
    "typeRoots": [],
    "baseUrl": "$baseUrl",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "resolveJsonModule": true,
    "allowImportingTsExtensions": true
  },
  "files": ["$preludePath"]
}
"@
Set-Content -Path (Join-Path $BuildDir 'aot-tsconfig.json') -Value $tsconfig -Encoding utf8
Copy-Item -Path $Prelude -Destination (Join-Path $BuildDir 'aot-prelude.d.ts') -Force

# 4) 编译
Step '4/6 编译（AOT）'
New-Item -ItemType Directory -Path $Out -Force | Out-Null
$report = Join-Path $LogDir 'pi-aot-report.json'
$outfile = Join-Path $Out 'pi.exe'
$tsconfigPath = Join-Path $BuildDir 'aot-tsconfig.json'
$start = Get-Date
& $Bun build --compile --format=esm --aot `
    --aot-report=$report `
    --no-compile-autoload-bunfig `
    "--tsconfig-override=$tsconfigPath" `
    (Join-Path $BuildDir 'bun\cli.js') `
    (Join-Path $PiSrc 'packages\coding-agent\src\utils\image-resize-worker.ts') `
    --outfile $outfile 2>&1 | Tee-Object -FilePath (Join-Path $LogDir 'build-pi.log')
$code = $LASTEXITCODE
Write-Host ("  耗时 {0:N0}s" -f ((Get-Date) - $start).TotalSeconds)
if ($code -ne 0) { Fail "编译失败（exit $code），见 $(Join-Path $LogDir 'build-pi.log')" }
if (-not (Test-Path $outfile)) { Fail "编译返回 0 但没有产物: $outfile" }

# 5) AOT 是否真的生效（不能只看 exit 0）
Step '5/6 校验 AOT 报告'
if (-not (Test-Path $report)) { Fail "缺 $report —— AOT 未生效" }
$j = Get-Content $report -Raw | ConvertFrom-Json
$fn = $j.summary.functions
$bytes = $j.summary.codeBytes
Write-Host "  functions=$fn codeBytes=$bytes"
if (-not $fn -or $fn -le 0) { Fail "aot-report 的 functions=$fn，AOT 未实际编译任何函数" }
if (-not $bytes -or $bytes -le 0) { Fail "aot-report 的 codeBytes=$bytes，AOT 未产出机器码" }

# 6) 运行期资产
Step '6/6 复制运行期资产'
foreach ($f in @('theme', 'native', 'assets', 'export-html', 'package.json', 'photon_rs_bg.wasm')) {
    $src = Join-Path $AssetSrc $f
    if (-not (Test-Path $src)) { Fail "缺运行期资产 $src（用 -AssetSrc 指定 pi 安装目录）" }
    Copy-Item -Path $src -Destination $Out -Recurse -Force
}

$hash = (Get-FileHash $outfile -Algorithm SHA256).Hash.ToLower()
Set-Content -Path "$outfile.sha256" -Value $hash -Encoding ascii
Write-Host "产物: $outfile ($([math]::Round((Get-Item $outfile).Length / 1MB, 1)) MB) sha256=$hash"
Write-Host '验收：pi.exe --version 期望 0.87.1；--mode rpc 的 get_state 不应出现 Failed to load extension'
