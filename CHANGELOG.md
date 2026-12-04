# CHANGELOG

记录格式：决策 / 接口与依赖变化 / 未解决问题 / 推翻旧结论 / 失败尝试，每条标注
**已验证事实 / 工程判断 / 待验证假设**。

## [Unreleased]

### 2026-12-05 复核：thinking 出现 `" "` 与 XML 补丁无关

- [已验证事实] 目标机会话（`deepseek/deepseek-v4.1-flash`，1360 个 thinking 块）中共 14 个引号型 thinking
  （`" "`），全部落在 2026-12-04 22:59–23:11；同会话另一模型 `hungerg-free` 1073 块、0 异常。
- [已验证事实] 这 14 条消息全部带**原生** `toolCall`、`stopReason=toolUse`、`xml_` 前缀 id 为 0 个，
  即补丁的恢复分支一次都没执行（其条件是 `stopReason=stop` 且无 toolCall）。
- [已验证事实] A/B 对照（同一假 provider 输入，`out/aot/pi` 与 `out/aot/pi.unpatched`）：两版落盘的 thinking
  逐字相同，均为 `"\" \"\n\nNeed debug normalize. More text.\n\nLet's write concise but detailed."`。
- [已验证事实] 恢复路径真正触发时（`toolCall: xml_… bash`）thinking 仍完整保留，未被清空或改写。
- [已验证事实] 该模型 179 个 thinking 块中，长度 ≤6 的 27 个（`" "`×14、空串×10、`" " "`×2、`" " >`×1）；
  120 个长块（>200 字）无一以引号结尾，所以不是"末尾引号被吃掉"，而是模型流式 reasoning 里的碎片。
- [接口变更] 新增 `probe/inspect-thinking.mjs`：按「正常 / 空白 / 引号」分类统计会话 thinking 并给样例，
  用于快速判断标签异常来自模型输出还是渲染层。


### 2026-12-03 XML 工具调用恢复补丁并入构建链

- [接口变更] 新增 `patches/pi-agent-0.87.1-xml-tool-call-recovery.patch`：OpenAI-compatible 模型把工具调用
  输出为正文 XML 时，恢复为原生 `ToolCall` 并把 `stopReason` 改为 `toolUse`，避免上层误判"无进展"中断续跑。
  改动 `packages/ai/src/api/openai-completions.ts`，新增 `packages/ai/src/utils/xml-tool-calls.ts` 与两个测试文件。
  【已验证事实】
- [决策] 恢复逻辑 fail-closed：代码块内 XML、未声明工具、不完整 `invoke`、参数缺名或夹杂文本、非法
  object/array JSON、已有原生 toolCall 均不恢复；字符串参数即使像 JSON 也保持字符串。【已验证事实】
- [已验证事实] 补丁在 Pi 0.87.1 干净基线（`f07218c`）上 `git apply --check` 通过；应用后
  `git apply --reverse --check` 通过，`npm run build:offline` 成功（含 41 个模型数据文件，来自
  `@earendil-works/pi-ai@0.87.1`，tarball sha512 与基线记录一致）。
- [已验证事实] 应用补丁后重建 Linux AOT 产物：198,924,904 字节，AOT `functions=39897`、
  `codeBytes=47169536`；`verify-aot.sh` 6/6 通过（启动 161 ms，10 个扩展导入、零加载失败、零自禁用）。
- [已验证事实] XML 恢复端到端（AOT 产物）：假 OpenAI 服务返回正文 XML，第二轮请求中出现
  `tool_calls[0].function.name = "bash"`（id `xml_…`）与工具结果 `XML_RECOVERED_AOT_OK`；同一段 XML 放进
  ```xml 代码块时只有 1 次请求、无 tool_call。
- [接口变更] `probe/clip-e2e.sh` 在写入剪贴板前清理上一次运行遗留的 `xclip` owner：残留 owner 会占住
  selection，导致内嵌插件读到空内容（本机实测复现过一次）。【已验证事实】

### 2026-10-24 Windows AOT 打通

- [决策] Windows 端不装 Visual Studio，直接从 VS catalog 取 `.vsix` 拼 MSVC/CRT/ATL，Windows SDK 走
  NuGet 镜像；否决继续修 `vs_BuildTools.exe`（本机退出 0 但不安装任何组件）。【已验证事实】
- [决策] Windows 原生构建用 `--profile=release`，不用 `--profile=windows-x64-release`（后者是给非 Windows
  主机交叉编译用的）。【已验证事实】
- [已验证事实] 自建 `bun.exe` 1.4.4 @ `a3f9056`（137.7 MB，约 2 小时）；`pi.exe` 205,999,616 字节，
  `functions=39967`、`codeBytes=47562752`，`--version` = 0.87.1，RPC `get_state` 成功；启动中位数
  官方发行版 1172 ms → AOT 210 ms（Win10 19045，8 核 16 GB）。
- [已验证事实] Linux AOT 不能从 Windows 交叉编译：`--aot` 与交叉编译互斥
  （`error: --aot can't cross-compile`，退出 1）。Windows 上产出的 Linux 产物只能是 standalone。

### 2026-10-24 门禁收紧

- [决策] 负向对照（未打补丁产物）缺失即 FAIL：`--quiet` 会吞掉原来的 `[warn]`，导致切换脚本可能在无对照
  的情况下放行。【已验证事实】
- [接口变更] `build-aot.sh --unpatched` 产出对照物；`pi.report.json` 记录 `mode/functions/codeBytes`，
  `verify-aot.sh` 断言 `functions>0 && codeBytes>0`。【已验证事实】
- [接口变更] 路径改由 `aot.env` 显式配置，脚本内不再写死本机绝对路径；构建配置唯一源移到 `config/`。【已验证事实】
- [已验证事实] 补丁保留 `try/catch`：把 `.node` 截断成 200 字节后构建，运行时 `06-native:no-helper`、
  进程退出 0、无 stderr，与上游"加载失败静默降级"语义一致。

### 未解决问题 / 已知限制

- Windows 产物的 TUI 交互、剪贴板 Ctrl+V、9 个扩展的逐个工具调用未验证（只验证了 `--version`、RPC
  启动与扩展加载）。【已验证事实】
- 真实观察期未开始；`aot-observe.sh` 只有演示数据。【已验证事实】
- 剪贴板 wayland 分支用最小 `wl-paste` stub 验证，**不是真实 wl-clipboard**。【已验证事实】
- 补丁与 `packages/tui/dist/native-platform.js` 的片段绑定，片段变化时构建立刻 fail-closed 失败，
  需要重新核对匹配串（sha256 `7758f2ab…`）。【已验证事实】
- `pi update self` 会下载官方二进制覆盖 AOT 产物。【已验证事实】

### 推翻的旧结论

- "AOT 产物不可逐比特复现"作废：同输入 + 同输出路径连续构建 sha256 相同，换输出路径才不同（路径写进镜像）。【已验证事实】
- "原生插件不可用"作废：构建期静态化后插件编入镜像，粘贴路径读回的图片/文本字节一致。【已验证事实】

### 失败尝试

- 把补丁打到 `packages/coding-agent/dist/bundle/chunks/*.js` 无效：AOT 构建实际读取
  `packages/tui/dist/*.js`（`strace` 实测）。【已验证事实】
- 用 `declare module "*.json"` 垫片绕 JSON 类型错误，反而让 `ModelCatalog` 丢字面量、产生 42 条新错误；
  根因是 tsconfig 覆盖里 `extends tsconfig.json`（带 `paths`）打散内置声明。【已验证事实】
- 在稳定版 Bun 1.3.14 / 1.4.4 上执行 `--aot`：exit 0、产物可运行，但同路径 plain 与 AOT 逐比特相同（标志被
  静默忽略）。判据必须同时看 help 与逐比特差异。【已验证事实】
- `npm run build:offline` 首次失败：`packages/ai/src/providers/data/` 不存在（该目录被 `.gitignore` 排除）。
  从 `@earendil-works/pi-ai@0.87.1` 补齐 41 个 JSON 与 `.manifest.json` 后成功。【已验证事实】
