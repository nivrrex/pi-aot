# 在 Windows 上构建 AOT 版 Pi（实测记录）

本文记录一次真实执行：从零到 `pi.exe`（Bun AOT 编译产物）。与 Linux 版（`build-aot.sh` +
`docs/AOT-NOTES.md`）的差异集中在三处：**Bun 必须在 Windows 上原生构建**、**MSVC 工具链的获取方式**、
**行尾与路径写法**。

## 0. 实测结果

环境：Windows 10 19045，8 核 / 16 GB，本地 HTTP 代理；C: 80 GB / E: 220 GB。

| 项 | 值 |
|---|---|
| Bun | 自建 1.4.4 @ `a3f9056`，`build/release/bun.exe`，137.7 MB |
| Pi | `pi.exe` 196.4 MB，`functions=39949`、`codeBytes=47366144` |
| 构建耗时 | Bun 约 2 小时（1596 个目标，`-j8`）；Pi 约 82 秒 |
| `pi.exe --version` | `0.87.1`，exit 0 |
| RPC `get_state` | exit 0，`"success":true`，9 个扩展的 `module import:` 全部出现 |
| 启动耗时（5 次中位数） | 官方 pi.exe 1172 ms → AOT **210 ms** |
| 产物 sha256 | 一次为 `2b29f4d6…`（`out\aot`），换输出目录重建为 `b9342c75…`（`out\test`）——路径写进镜像，**sha 不可跨目录复现** |

## 1. 前提

| 依赖 | 版本 | 说明 |
|---|---|---|
| LLVM | 23.1.1（`clang-cl`/`lld-link`/`llvm-lib`/`llvm-rc`） | Bun 构建脚本硬性要求 `>=23.1.0 <23.1.99` |
| Rust | `nightly-2026-09-15` + `x86_64-pc-windows-msvc` | 仓库 `rust-toolchain.toml` 的 pin；缺组件时构建脚本会自己补 |
| NASM | 2.16.x | BoringSSL 的 win-x64 汇编 |
| CMake | ≥ 3.24 | 构建脚本 `findTool` 会硬失败 |
| VS Build Tools | **不需要**（见 §2） | 本机实测安装器不可用 |
| 网络 | 能跑满 VS CDN | 没有代理时实测只有 10–31 KB/s，装不了任何东西 |
| Perl / Ruby / Go | 未装 | 本次构建未用到；装了也不影响（**已验证：不装可完成构建**） |

## 2. 不装 Visual Studio 也能拿到 MSVC

本机 `vs_BuildTools.exe` 与 `vs_installer.exe` 都是「退出 0、什么也不装」：
日志停在包适用性判断，`Warning: Didn't find any channel feed`；卸载重装、删 `_Instances`、
`--passive`、`--channelUri` 直链 chman 全无效。

于是绕过安装器，直接取 payload：

```powershell
.\windows\fetch-msvc.ps1 -Dest <aot-root> -Proxy <proxy-url>
```

脚本做的事：

1. `https://aka.ms/vs/17/release/channel` → channel manifest，取其中 `Manifest` 项的 URL（catalog，约 18 MB JSON）；
2. 在 catalog 的 19 000+ 个包里按正则挑六个组件（取版本最高）：`Tools.HostX64.TargetX64.base`、
   `CRT.Headers.base`、`CRT.x64.Desktop.base`、`CRT.x64.OneCore.Desktop.base`、`ATL.Headers.base`、`ATL.X64.base`；
3. 下载 `.vsix`（zip）并合并到 `<Dest>\TC\VC\Tools\MSVC\<ver>\`；
4. 从 NuGet 取 Windows SDK：`microsoft.windows.sdk.cpp`（include/bin）与 `microsoft.windows.sdk.cpp.x64`（lib）；
5. 自动 dot-source `env-build.ps1`，用 `clang-cl + lld-link` 编译运行一个 hello 做自检。

状态：**本机用这份脚本从空目录完整跑通过一次**（`toolchain-ok`）。换 catalog 版本时包 id 的
版本前缀会变，脚本按正则取最高版本，不写死。

## 3. 构建 Bun

```powershell
. .\windows\env-build.ps1 -MsvcRoot <aot-root>\TC -SdkRoot <aot-root>\sdk\c `
    -SdkLibRoot <aot-root>\sdkx64\c -Proxy <proxy-url> `
    -TmpDir <aot-root>\tmp -ExtraPath '<llvm-bin>','<nasm-dir>','<cmake-bin>'

cd <bun-src>            # git fetch origin a3f90565f327ccddaabed11c14814dc5c2fb7f32
& <aot-bun>\bun.exe <bun-src>/scripts/build.ts --profile=release --lto=off -j8
```

不要在 Windows 主机上用 `--profile=windows-x64-release`——那个 profile 是**非 Windows 主机交叉编译**用的；
原生构建用 `--profile=release`，产物是 `build/release/bun.exe`。

## 4. 编译 Pi

```powershell
.\windows\build-aot-win.ps1 -Bun <bun-src>\build\release\bun.exe `
  -PiSrc <pi-src> -Out <out-dir> -AssetSrc <pi-install-dir>
```

脚本顺序：硬校验 `--aot` → `aot-patch-native.mjs --platform win32` → 写 `aot-tsconfig.json` →
`bun build --compile --format=esm --aot --tsconfig-override=...` → 校验 `aot-report` 的
`functions`/`codeBytes` → 复制 `theme/ native/ assets/ export-html/ package.json photon_rs_bg.wasm`。

Pi 源码准备与 Linux 相同，但必须用 `npm run build:offline`（`npm run build` 会跑 `generate-models`
实时拉 models.dev，2026-10-23 起会给 `opencode-go` 塞入 `google-generative-ai`，0.87.1 的类型不接受，
整包构建失败）。模型数据用 `@earendil-works/pi-ai@0.87.1` 的 npm 快照（其 `dist.integrity` 应与 npm registry 一致）。

## 5. 踩过的坑

| # | 现象 | 根因 | 处置 |
|---|---|---|---|
| 1 | `error: Could not find cmake` | 构建脚本要求 cmake ≥ 3.24 | 装 cmake 并加进 `-ExtraPath` |
| 2 | `lld-link: error: could not open 'msvcrt.lib'` | 桌面 CRT 的 vsix 只给静态库；动态 CRT 导入库在 OneCore/Store 包里 | `fetch-msvc.ps1` 从 `lib\onecore\x64` 补 `msvcrt.lib`/`vcruntime.lib`/`oldnames.lib` |
| 3 | `error: src/codegen/builtins/data/module-exports.txt:4: default=property ...` / `malformed line` | git `core.autocrlf=true`，数据文件被检出为 CRLF，生成器按行解析 | `git config core.autocrlf false` + `git rm --cached -r .` + `git reset --hard`（全树 LF） |
| 4 | `fatal error: 'atlstr.h' file not found` | 没装 ATL | 取 `ATL.Headers.base`/`ATL.X64.base`，把 `atlmfc\include`、`atlmfc\lib\x64` 加进 INCLUDE/LIB |
| 5 | `lld-link: error: could not open 'delayimp.lib'` | 动态 CRT 导入库缺失 | 从 Store 包 `lib\x64` 补 `delayimp.lib` |
| 6 | `--tsconfig-override=(Join-Path ...)` 被忽略，报 `Cannot find tsconfig file <cwd>\tsconfig.json` | PowerShell 把这个写法拆成两个 token，Bun 只看到 `--tsconfig-override` | 先算到变量，用 `"--tsconfig-override=$p"` 单个字符串 |
| 7 | `env-build.ps1` 设完 PATH 后 `clang-cl` 反而找不到 | `@(a,b) + $arr -join ';'` 的运算符结合顺序把数组拼成字符串再相加 | 整个表达式加括号：`(@(a,b) + $arr) -join ';'` |
| 8 | 从 vsix 里按包 id 版本找目录失败 | 包 id 是 `14.44.17.14`，vsix 内目录是工具链版本 `14.44.35207` | 解压后扫 `Contents\VC\Tools\MSVC\*` 取实际目录名 |

另外两个环境事实：

- `git clone` 大仓库在 Windows 上 `mv` 跨盘会超时；迁移源码树用 `robocopy /MIR`，不要用 `mv`。
- 构建目录默认在源码树下，C: 空间不足时把源码树、工具链、`TMPDIR` 一起放 E:，中途迁会白跑。

## 6. 验收

```powershell
cd <out>\aot
.\pi.exe --version                                  # 0.87.1
'{"id":"1","type":"get_state"}' | .\pi.exe --mode rpc --no-session
# exit 0，stdout: {"id":"1","type":"response","command":"get_state","success":true,...}
$env:PI_TIMING=1
'{"id":"1","type":"get_state"}' | .\pi.exe --mode rpc --no-session 2> ext.log
Select-String -Path ext.log -Pattern "module import:|Failed to load|conflict"   # 每个已加载扩展一行，无失败
```

stderr 里出现 `<external-module-A>` 的 `wss://{{RELAY_HOST}}:{{RELAY_PORT}}` 告警属预期（配置占位符未填），
不影响启动。

## 7. 与 Linux 版的差异

| 项 | Linux | Windows |
|---|---|---|
| Bun 构建 | 源码树里 `<bun-src>/scripts/build.ts --profile=release`，clang + glibc sysroot | 同样 `--profile=release`，但工具链换成 clang-cl + MSVC/SDK，且必须原生构建（AOT 不允许交叉编译） |
| 工具链获取 | 发行版 clang / 官方 LLVM + xwin 不在路径上 | `fetch-msvc.ps1` 从 VS catalog + NuGet 手工组装，不装 VS |
| 原生插件 | `linux-platform-x11.node`，守卫带 `suffix === "-x11"` | `win32-platform.node`，守卫只判 `platform !== "win32"`（`--platform win32`） |
| AOT 报告量级 | `functions≈39871`、`codeBytes≈47 MB` | `functions=39949`、`codeBytes=47366144` |
| 产物体积 | 198.8 MB | 196.4 MB |
| 启动耗时 | 141.4 ms（对比 bytecode 359.6 ms） | 210 ms（对比官方发行版 1172 ms，两者测量口径不同，不可直接横比） |

## 8. 未验证

- TUI 交互模式与剪贴板（Windows 走编入镜像的 `win32-platform.node`，需要真实控制台 Ctrl+V 实测文本与 PNG）。
- 9 个扩展的逐个工具调用（只验证了加载与 RPC 启动）。
- `fetch-msvc.ps1` 在 catalog 换代（17.x 新版）后的表现：包名正则按 `Microsoft.VC.<ver>.<组件>` 匹配，
  组件名变化时会直接报「catalog 里缺包」，不做模糊匹配。
- 产物在其它 Windows 机器上的可运行性（本机只测了 Win10 19045 / x64）。
