# AOT 构建要点

这份笔记只记录与「用 Bun 的 `--aot` 编译 Pi」直接相关的事实与坑，不涉及具体机器的测量值。

## 1. 为什么需要自建 Bun

截至 Bun 1.4.4，`--aot` 仍未进入稳定版（上游 PR `oven-sh/bun#45631`）。稳定版对未知参数**静默忽略**：

```bash
bun build --compile --aot app.ts --outfile app      # exit 0，但产物与不加 --aot 逐比特相同
bun build --compile --frobnicate-x app.ts           # 同样 exit 0
```

所以「能跑」不能证明 AOT 生效。构建前必须：

1. `bun build --help | grep -- --aot` 有输出；
2. `--aot-report` 能生成，且 `summary.functions > 0`、`summary.codeBytes > 0`；
3. 同路径 plain 与 `--aot` 的产物 sha256 不同（`verify-aot.sh` 门禁 1）。

## 2. 构建前提

| 依赖 | 版本约束 | 用途 |
|---|---|---|
| clang/lld | `>=23.1.0 <23.1.99` | 编译 Bun 的 C++；低于该区间构建脚本直接拒绝 |
| Rust nightly | 仓库 `rust-toolchain.toml` 的 pin | Bun 的 Rust 部分 |
| NASM | 2.x | BoringSSL 汇编 |
| CMake | ≥ 3.24 | 构建脚本探测 |
| glibc sysroot（Linux） | 与目标发行版匹配 | 否则 WebKit 预编译头里的 `std::ranges::contains` 不存在 |
| MSVC + Windows SDK（Windows） | 见 `windows/WINDOWS-AOT.md` | clang-cl 需要的 CRT/SDK |

WebKit 使用上游预编译包，不需要本地构建。

## 3. 类型环境适配（编译 Pi 时的报错来源）

`bun build --aot` 会做类型检查，而 Pi 的 `tsconfig.json` 带 `paths` 映射，会打散 Bun 内置的全局声明，报出成片的
`Property 'aborted' does not exist on type 'AbortSignal'`、`Response.status/ok/text` 之类。

处置（不改 Pi 源码）：

- `--tsconfig-override` 指向一个外部 tsconfig，`extends` **`tsconfig.base.json`**（不是 `tsconfig.json`）；
- 仍有缺口时用外部 `config/aot-prelude.d.ts` 补声明（如 `Buffer`、`ProcessLike.execPath/cwd`）。

## 4. 原生插件必须静态化

AOT 产物只运行编译进镜像的代码。Pi 的剪贴板插件路径是运行时计算的
（`join(dirname(process.execPath), "native/...")`），加载时报：

```
Error [MODULE_NOT_FOUND]: Cannot load '<path>': it isn't in this executable.
```

同一个 `.node` 若以**字面量路径** `require`，AOT 会在构建期把它编入镜像并加载成功。
`aot-patch-native.mjs` 做的就是这件事：把 `<pi-src>/packages/tui/dist/native-platform.js` 里的候选路径循环
替换成一条字面量 `require`，并保持「加载失败按无插件处理」的语义不变。

- 替换片段命中次数必须**恰好 1 次**，否则脚本以非零退出（fail-closed），避免上游改动后静默生成未打补丁的产物。
- Linux 的守卫是 `platform !== "linux" || suffix !== "-x11"`；Windows 是 `platform !== "win32"`（`--platform win32`）。

## 5. 已知限制

- 产物体积约为原二进制的 1.5–2 倍（机器码 + 内嵌资源）。
- 产物把构建路径写进镜像：换输出目录重建，sha256 会变；逐比特复现需要相同的输入与输出路径。
- `--aot` 不能交叉编译：只能在目标平台上构建 Bun。
- 动态 `import()`、`new Function`、`eval` 仍可运行，但走解释器，比 AOT 编译的代码慢。
