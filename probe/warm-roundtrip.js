// 纯本地段往返：进程常驻（不含启动），测「prompt 写入 → agent_settled」耗时。
// 模型是 127.0.0.1 上的假 OpenAI 服务（probe/fake-openai.js），每轮两次流式 HTTP 请求，
// 工具是真实执行的扩展工具 probe_direct（结果回传后再走第二轮）。
// 用法: node probe/warm-roundtrip.js <binary> [rounds]
const { spawn } = require("node:child_process");

const BIN = process.argv[2];
const ROUNDS = Number(process.argv[3] || 8);
const AGENT = process.env.PROBE_AGENT_DIR || require("node:path").resolve(__dirname, "agent");

const child = spawn(BIN, ["--mode", "rpc", "--no-session", "--provider", "probe", "--model", "probe-model", "--tools", "probe_direct"], {
	env: { ...process.env, PI_CODING_AGENT_DIR: AGENT },
	stdio: ["pipe", "pipe", "inherit"],
});

const waiters = new Map();
let settledWaiter = null;
let toolCalls = 0;
let buf = "";
child.stdout.on("data", (d) => {
	buf += d;
	let i;
	while ((i = buf.indexOf("\n")) >= 0) {
		const line = buf.slice(0, i);
		buf = buf.slice(i + 1);
		let rec;
		try { rec = JSON.parse(line); } catch { continue; }
		if (rec.type === "tool_execution_start") toolCalls++;
		if (rec.type === "agent_settled" && settledWaiter) { const w = settledWaiter; settledWaiter = null; w(); }
		if (rec.type === "response" && waiters.has(rec.id)) { waiters.get(rec.id)(rec); waiters.delete(rec.id); }
	}
});

let seq = 0;
const call = (type, extra = {}) => {
	const id = `w${++seq}`;
	return new Promise((resolve) => { waiters.set(id, resolve); child.stdin.write(JSON.stringify({ id, type, ...extra }) + "\n"); });
};
const waitSettled = () => new Promise((resolve) => { settledWaiter = resolve; });

(async () => {
	await call("get_state");
	// 预热：排除首次加载扩展工具描述、HTTP 连接建立等一次性开销
	for (let i = 0; i < 2; i++) {
		const s = waitSettled();
		await call("prompt", { message: "warmup" });
		await s;
	}
	const t0Tool = toolCalls;
	const samples = [];
	const errors = [];
	for (let i = 0; i < ROUNDS; i++) {
		const s = waitSettled();
		const start = process.hrtime.bigint();
		const r = await call("prompt", { message: `measure ${i}` });
		if (!r.success) errors.push(String(r.error).slice(0, 100));
		await s;
		samples.push(Number(process.hrtime.bigint() - start) / 1e6);
	}
	const sorted = [...samples].sort((a, b) => a - b);
	const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
	console.log(JSON.stringify({
		bin: BIN, rounds: ROUNDS, median, min: sorted[0], max: sorted[sorted.length - 1],
		samples, toolCalls: toolCalls - t0Tool, errors,
		note: "不含进程启动；含 2 次 127.0.0.1 上的假模型流式 HTTP 请求与 1 次真实工具执行",
	}));
	child.kill("SIGKILL");
	process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error(e); child.kill("SIGKILL"); process.exit(1); });
