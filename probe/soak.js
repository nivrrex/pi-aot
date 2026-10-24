// 长会话冒烟：N 轮 prompt（本地假模型）+ 进程重启后 --continue 恢复
const { spawn } = require("node:child_process");
const BIN = process.argv[2];
const ROUNDS = Number(process.argv[3] || 20);
const AGENT = process.env.PROBE_AGENT_DIR || require("node:path").resolve(__dirname, "agent");

function open(extraArgs = []) {
	const child = spawn(BIN, ["--mode", "rpc", ...extraArgs], {
		env: { ...process.env, PI_CODING_AGENT_DIR: AGENT },
		stdio: ["pipe", "pipe", "inherit"],
	});
	const waiters = new Map();
	let settledWaiter = null;
	const waitSettled = () => new Promise((resolve) => { settledWaiter = resolve; });
	const stats = { toolCalls: 0, errors: [] };
	let buf = "";
	child.stdout.on("data", (d) => {
		buf += d;
		let i;
		while ((i = buf.indexOf("\n")) >= 0) {
			const line = buf.slice(0, i);
			buf = buf.slice(i + 1);
			let rec;
			try { rec = JSON.parse(line); } catch { continue; }
			if (rec.type === "tool_execution_start") stats.toolCalls++;
			if (rec.type === "agent_settled" && settledWaiter) { const w = settledWaiter; settledWaiter = null; w(); }
			if (rec.type === "response" && rec.success === false && rec.command !== "prompt") stats.errors.push(String(rec.error).slice(0, 120));
			if (rec.type === "response" && waiters.has(rec.id)) { waiters.get(rec.id)(rec); waiters.delete(rec.id); }
		}
	});
	let seq = 0;
	const call = (type, extra = {}) => {
		const id = `r${++seq}`;
		return new Promise((resolve) => {
			waiters.set(id, resolve);
			child.stdin.write(JSON.stringify({ id, type, ...extra }) + "\n");
		});
	};
	return { child, call, stats, waitSettled };
}

(async () => {
	const t0 = Date.now();
	const a = open();
	await a.call("get_state");
	const promptErrors = [];
	for (let n = 1; n <= ROUNDS; n++) {
		const settled = a.waitSettled();
		const r = await a.call("prompt", { message: `round ${n}` });
		if (!r.success) promptErrors.push(String(r.error).slice(0, 120));
		await settled;
	}
	const stateA = await a.call("get_state");
	a.child.kill("SIGKILL");

	const b = open(["--continue"]);
	const stateB = await b.call("get_state");
	b.child.kill("SIGKILL");

	console.log(JSON.stringify({
		rounds: ROUNDS,
		firstRun: { toolCalls: a.stats.toolCalls, errors: a.stats.errors, promptErrors, messageCount: stateA.data.messageCount },
		resume: { toolCalls: b.stats.toolCalls, errors: b.stats.errors, messageCount: stateB.data.messageCount, sessionId: stateB.data.sessionId },
		sameSession: stateA.data.sessionId === stateB.data.sessionId,
		elapsedMs: Date.now() - t0,
	}));
	process.exit(0);
})().catch((e) => { console.error("soak failed:", e); process.exit(1); });
