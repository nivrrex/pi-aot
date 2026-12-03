# pi-agent 0.87.1 XML 工具调用恢复补丁

## 适用版本

- `@earendil-works/pi-coding-agent` 0.87.1
- `@earendil-works/pi-ai` 0.87.1
- 源码基线：`E:\pi-aot\pi-src`

## 修复问题

上游 OpenAI-compatible 模型偶尔把工具调用输出为正文 XML，而不是原生 `tool_calls`。典型形式是 `invoke` 标签内包含若干 `parameter` 标签。

pi-agent 0.87.1 只识别结构化 `tool_calls`，因此会把上述内容当普通文本，`stopReason=stop`。随后 `pi-handoff-gate` 判定“无工具调用、无进展”，停止自动续跑。

补丁在 `packages/ai/src/api/openai-completions.ts` 的流结束后增加恢复逻辑：当响应是 `stop`、没有原生 `toolCall`、且上下文声明了工具时，解析完整 XML 调用并转为原生 `ToolCall`，同时把 `stopReason` 改为 `toolUse`。这样 agent 会正常执行工具，handoff-gate 也能看到进展。

## 安全边界

`packages/ai/src/utils/xml-tool-calls.ts` 采用 fail-closed 策略，以下情况不会恢复为工具调用：

- XML 位于 fenced code block 或 inline code 中。
- 工具名未在当前上下文中声明。
- `invoke` 不完整。
- 参数缺失名称或参数之间存在额外文本。
- object/array 参数不是合法 JSON。
- 字符串参数即使内容看起来像 JSON，也保持字符串。
- 响应中已经存在原生 `toolCall`。

支持已观察到的 DSML 变体，例如带 `｜DSML｜` 前缀的 `parameter` 和 `invoke` 标签。

## 修改文件

- `packages/ai/src/api/openai-completions.ts`
- `packages/ai/src/utils/xml-tool-calls.ts`（新增）
- `packages/ai/test/xml-tool-calls.test.ts`（新增）
- `packages/ai/test/openai-completions-xml-tool-calls.test.ts`（新增）

## 验证结果

- `npm run check`：通过，Biome 检查 1412 个文件，无修复；类型检查、依赖检查、入口图检查、shrinkwrap 检查和 browser smoke 全部通过。
- 相关 Vitest：5 个测试文件，68 个测试全部通过。
- `git apply --reverse --check`：通过，确认补丁与当前已修改源码一致。
- `git apply --check`：在干净基线副本上通过，确认补丁可正向应用。

## 应用方式

在干净的 pi-agent 0.87.1 源码根目录执行：

```bash
git apply "C:/Users/Admin/Documents/StepCode/tasks/669bcbe6-00c9-4007-ae89-c506bb841012/pi-agent-0.87.1-xml-tool-call-recovery.patch"
```

当前 `E:\pi-aot\pi-src` 已经应用了该补丁，无需重复应用。
