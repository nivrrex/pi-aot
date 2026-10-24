// 最小 OpenAI 兼容假服务：只用于验证扩展注册的工具能否被真实调用链执行。
// 第一轮返回 tool_call（挑一个 probe_* 工具），拿到 role=tool 结果后返回文本结束。
const http = require("node:http");
const PORT = Number(process.env.PROBE_PORT || 8899);

const TOOL_ARGS = {
	probe_direct: { text: "hello" },
	probe_subdir: { n: 42 },
	probe_manifest: {},
};

function chunk(payload) {
	return `data: ${JSON.stringify(payload)}\n\n`;
}

const PID_FILE = process.env.FAKE_PID_FILE || "/tmp/pi-fake-openai.pid";
require("node:fs").writeFileSync(PID_FILE, String(process.pid));

const server = http.createServer((req, res) => {
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => {
		if (!req.url.endsWith("/chat/completions")) {
			res.writeHead(404).end("not found");
			return;
		}
		if (process.env.FAKE_LOG) require("node:fs").writeFileSync(process.env.FAKE_LOG, body);
		const payload = JSON.parse(body || "{}");
		const messages = payload.messages || [];
		// 用最后一条消息判断：user 开头 → 要工具调用；tool 结果回来 → 给最终文本。
		// 早期版本用 some(role==="tool")，多轮会话里历史工具结果会让后续轮次永不触发工具。
		const lastRole = messages.length ? messages[messages.length - 1].role : "user";
		const hasToolResult = lastRole === "tool";
		const tools = (payload.tools || []).map((t) => t.function?.name).filter(Boolean);
		const pick = tools.find((n) => TOOL_ARGS[n]) || tools[0];

		res.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive",
		});

		const base = { id: "probe-1", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: payload.model || "probe-model" };
		res.write(chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] }));

		if (!hasToolResult && pick) {
			res.write(
				chunk({
					...base,
					choices: [
						{
							index: 0,
							delta: {
								tool_calls: [
									{ index: 0, id: "call_1", type: "function", function: { name: pick, arguments: "" } },
								],
							},
							finish_reason: null,
						},
					],
				}),
			);
			res.write(
				chunk({
					...base,
					choices: [
						{
							index: 0,
							delta: {
								tool_calls: [{ index: 0, function: { arguments: JSON.stringify(TOOL_ARGS[pick] || {}) } }],
							},
							finish_reason: null,
						},
					],
				}),
			);
			res.write(chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }));
		} else {
			const toolMsg = messages.filter((m) => m.role === "tool").pop();
			const text = toolMsg ? `TOOL_RESULT=${toolMsg.content}` : "NO_TOOL_CALLED";
			res.write(chunk({ ...base, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }));
			res.write(chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }));
		}
		res.write("data: [DONE]\n\n");
		res.end();
	});
});

server.listen(PORT, "127.0.0.1", () => console.log(`probe server on ${PORT}`));
