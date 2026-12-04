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

## 5. Windows

- **必须先有 Windows 上的 bun.exe**：`--aot` 不能交叉编译（`error: --aot can't cross-compile`）。
- 可以不装 Visual Studio：`windows/fetch-msvc.ps1` 从 VS catalog 取 `.vsix`、从 NuGet 取 SDK，
  拼出 `INCLUDE`/`LIB`；`windows/env-build.ps1` 设置环境；`windows/build-aot-win.ps1` 完成编译。
- profile 用 `--profile=release`（原生构建），不是 `--profile=windows-x64-release`（后者面向非 Windows 主机）。
- 插件静态化要带 `--platform win32`，指向 `native/win32/prebuilds/win32-x64/win32-platform.node`。
- Windows 上产出的 Linux 产物只能是 standalone（非 AOT），因为不能交叉做 AOT。

## 6. 功能补丁：XML 工具调用恢复

AOT 只是编译方式，不改变语义。Pi 0.87.1 自身的缺陷（模型把工具调用输出成正文字 XML 时不识别）需要单独打补丁，
见 `patches/` 与 README 的「Patches」一节。构建顺序：**先打补丁 → 构建 Pi → 再 AOT 编译**；补丁改的是
`packages/ai/src/api/openai-completions.ts`，会被打进入 `dist/`，因此 AOT 产物自动带上。

## 7. 排查「Thought 标签异常」

`+ Thought: …` 这一行是扩展（`pi-ai-summary`）按 thinking 文本的**首个可见行**拼出来的，Pure Pi 内核不生成。
它不会给 preview 加引号，所以出现 `+ Thought: " "` 说明模型输出的 thinking 原文里就是 `" "`。

- 空白 thinking（含 54 个只有零宽/全角空格的）会退化为 `+ Thought`，属正常。
- 想确认某次会话的成因：`node probe/inspect-thinking.mjs [sessions 目录] [--json]`，
  它按「正常 / 空白 / 引号」分类统计并给出样例文件名，可直接判断问题在模型输出还是渲染层。

AOT 产物与该标签无关：AOT 只改变编译方式，thinking 块在 content 里原样保留（补丁只重排 text 与 toolCall）。

复核方法（可直接复用）：同一个假 provider 输入分别喂给 `out/aot/pi` 与 `out/aot/pi.unpatched`，
比对落盘会话里的 thinking 原文。实测两版逐字相同，且补丁恢复分支只在「`stopReason=stop` 且无 toolCall」
时执行，带原生 toolCall 的消息不会被触碰。

## 8. 已知限制

- 产物体积约为原二进制的 1.5–2 倍（机器码 + 内嵌资源）。
- 产物把构建路径写进镜像：换输出目录重建，sha256 会变；逐比特复现需要相同的输入与输出路径。
- `--aot` 不能交叉编译：只能在目标平台上构建 Bun。
- 动态 `import()`、`new Function`、`eval` 仍可运行，但走解释器，比 AOT 编译的代码慢。
