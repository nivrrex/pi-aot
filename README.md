# pi-aot

把 [Pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-coding-agent`）0.87.1 用 Bun 的
`--aot` 分支编译成原生可执行文件的构建链，含 Linux 与 Windows 两条路径、原生插件静态化补丁、
产物门禁与运行期观察脚本。

AOT 产物把 TypeScript 预编译成机器码：启动更快、常驻内存更低，代价是体积变大、构建复杂。

## Features

- **Linux 构建**：`build-aot.sh` 一条命令完成「重建 AOT 版 Bun → 打原生插件补丁 → 编译 Pi」。
- **Windows 构建**：`windows/` 下三个脚本，不需要安装 Visual Studio —— 直接从 VS 的 payload 与
  NuGet 取 MSVC 编译器、CRT、ATL 与 Windows SDK。
- **原生插件静态化**：`aot-patch-native.mjs` 把运行时计算路径的 `.node` 改成字面量 `require`，
  使剪贴板插件能被编入镜像（fail-closed：片段命中数不为 1 直接失败）。
- **AOT 生效门禁**：`verify-aot.sh` 不把「能跑」当通过，要求 `--aot` 报告有机器码、
  plain 与 AOT 产物 sha256 不同、未知标志产物与 plain 逐比特相同。
- **产物切换与观察**：`aot-switch.sh` / `aot-rollback.sh` 软链切换（默认 dry-run）、
  `aot-observe.sh` 采集退出码/信号/峰值 RSS/stderr。
- **测试夹具**：`probe/` 提供启动耗时、RSS 曲线、长会话、假 OpenAI provider、剪贴板端到端、UI 通道。

## Requirements

- Bun **1.4.4 + PR `oven-sh/bun#45631`** 的 AOT 分支源码（稳定版没有 `--aot`，见 `docs/AOT-NOTES.md`）。
- clang/lld **23.1.x**、Rust（仓库 pin 的 nightly）、NASM、CMake **≥ 3.24**。
- Linux：与目标发行版匹配的 glibc sysroot。
- Windows：只需要能联网（下载 MSVC/SDK 组件），不需要 Visual Studio。
- Pi 0.87.1 源码，且 `packages/coding-agent/dist`、`packages/tui/dist` 已构建。

## Installation

```bash
git clone https://github.com/nivrrex/pi-aot.git
cd pi-aot
```

Pi 源码与 AOT 版 Bun 都不在本仓库内，需要自行准备（见「配置」）。`probe/` 下的 Node 脚本需要 Node 18+。

## Configuration

构建参数集中在 `aot.env`，也可用同名环境变量覆盖：

| 变量 | 含义 | 默认 |
|---|---|---|
| `AOT_ROOT` | 构建/工具链根目录（**必填**，存放 bun 源码、构建目录、日志） | 无 |
| `PI_SRC` | Pi 0.87.1 源码路径 | `<repo>/pi-src` |
| `OUT_DIR` | 产物输出目录 | `<repo>/out/aot` |
| `BUILD_DIR` | 打补丁后的构建目录 | `$AOT_ROOT/build-aot-dist` |
| `LOG_DIR` | 日志与 `aot-report` | `$AOT_ROOT/logs` |
| `AOT_BUN` | 用于编译 Pi 的 AOT 版 bun | `$AOT_ROOT/archive/bun-1.4.4-a3f9056/bun` |
| `ASSET_SRC` | 运行期资产来源（`theme/`、`native/` 等） | `<repo>/out/bytecode` |
| `TMPDIR` | 构建临时目录（必须在磁盘上，构建会复制约 100MB 可执行文件） | `$AOT_ROOT/tmp` |

## Usage

Linux：

```bash
export AOT_ROOT=/path/to/aot-root
./build-aot.sh --skip-bun      # 已有 AOT 版 bun，只编译 Pi
./build-aot.sh --skip-bun --unpatched   # 负向对照，verify 需要
./verify-aot.sh
```

首次构建 Bun（约 10–20 分钟，视机器）：

```bash
cd "$AOT_ROOT/bun-src"
PATH=<llvm-23.1>/bin:$PATH LINUX_GLIBC_SYSROOT=<sysroot> \
  RUSTUP_TOOLCHAIN=nightly-2026-09-15 <aot-bun> <bun-src>/scripts/build.ts --profile=release --lto=off
```

Windows：

```powershell
.\windows\fetch-msvc.ps1 -Dest E:\tc-root -Proxy <proxy-url>
. .\windows\env-build.ps1 -MsvcRoot E:\tc-root\TC -SdkRoot E:\tc-root\sdk\c `
    -SdkLibRoot E:\tc-root\sdkx64\c -ExtraPath 'C:\Program Files\LLVM\bin','E:\nasm','E:\cmake\bin'
.\windows\build-aot-win.ps1 -Bun <bun-src>\build\release\bun.exe -PiSrc <pi-src>
```

Windows 的细节（为什么不用 Visual Studio、8 个构建期坑、验收命令）见 `windows/WINDOWS-AOT.md`。

产物需要与运行期资产同级：`theme/`、`native/`、`assets/`、`export-html/`、`package.json`、`photon_rs_bg.wasm`。

## Optional external components

- `<external-module-A>` —— 一个把 vendored `qrcode-terminal` 打包进自身的 Pi 扩展；AOT 产物下曾因
  动态加载被自禁用。not included in this repository。缺少它时 Pi 正常启动，只是没有该扩展提供的功能。

## Project structure

| 路径 | 内容 |
|---|---|
| `build-aot.sh` | Linux 一键构建 |
| `verify-aot.sh` | 6 项产物门禁 |
| `aot-switch.sh`、`aot-rollback.sh` | 产物软链切换与回滚（默认 dry-run） |
| `aot-observe.sh` | 运行期采集与每日判定 |
| `aot-patch-native.mjs` | 原生插件静态化补丁（`--platform linux\|win32`） |
| `aot.env` | 构建配置（见上表） |
| `config/` | AOT 用的 tsconfig 模板与类型垫片 |
| `probe/` | 测试夹具（启动、RSS、往返、假 provider、剪贴板、UI） |
| `windows/` | Windows 构建链（取工具链、环境变量、编译、实测记录） |
| `docs/AOT-NOTES.md` | AOT 生效判定、类型适配、原生插件原理、限制 |

## Testing

```bash
./verify-aot.sh          # 需要已构建的产物与 AOT 版 bun
node probe/startup.js <binary> 10 <agent-dir>    # 启动耗时
bash probe/clip-e2e.sh   # 剪贴板端到端（需要真实显示会话）
```

## License

本仓库的构建脚本、补丁与测试夹具以 [MIT](LICENSE) 发布，Copyright (c) 2026 nivrrex。

Release 里的预编译产物另外包含了 [Pi](https://github.com/earendil-works/pi)（MIT，Copyright Mario Zechner）
与 [Bun](https://github.com/oven-sh/bun)（MIT）的代码，其版权归各自作者，遵循各自许可证。
