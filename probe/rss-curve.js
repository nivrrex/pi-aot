// 长会话内存曲线：每 N 轮从 /proc/<pid>/status 采样 VmRSS，判断是平台还是斜坡。
// 用法: node probe/rss-curve.js <binary> [rounds] [step]
const { spawn } = require("node:child_process");
const fs = require("node:fs");

const BIN = process.argv[2];
const ROUNDS = Number(process.argv[3] || 50);
const STEP = Number(process.argv[4] || 5);
const AGENT = process.env.PROBE_AGENT_DIR || require("node:path").resolve(__dirname, "agent");

function rssKb(pid) {
	try {
		const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
		const m = /^VmRSS:\s+(\d+) kB$/m.exec(status);
		return m ? Number(m[1]) : null;
	} catch {
		return null;
	}
}

function open() {
	const child = spawn(BIN, ["--mode", "rpc"], { env: { ...process.env, PI_CODING_AGENT_DIR: AGENT }, stdio: ["pipe", "pipe", "inherit"] });
	const waiters = new Map();
	let settledWaiter = null;
	let buf = "";
	child.stdout.on("data", (d) => {
		buf += d;
		let i;
		while ((i = buf.indexOf("\n")) >= 0) {
			const line = buf.slice(0, i);
			buf = buf.slice(i + 1);
			let rec;
			try { rec = JSON.parse(line); } catch { continue; }
			if (rec.type === "agent_settled" && settledWaiter) { const w = settledWaiter; settledWaiter = null; w(); }
			if (rec.type === "response" && waiters.has(rec.id)) { waiters.get(rec.id)(rec); waiters.delete(rec.id); }
		}
	});
	let seq = 0;
	const call = (type, extra = {}) => {
		const id = `c${++seq}`;
		return new Promise((resolve) => { waiters.set(id, resolve); child.stdin.write(JSON.stringify({ id, type, ...extra }) + "\n"); });
	};
	const waitSettled = () => new Promise((resolve) => { settledWaiter = resolve; });
	return { child, call, waitSettled };
}

(async () => {
	const s = open();
	await s.call("get_state");
	const series = [{ round: 0, rssKb: rssKb(s.child.pid) }];
	const errors = [];
	for (let n = 1; n <= ROUNDS; n++) {
		const settled = s.waitSettled();
		const r = await s.call("prompt", { message: `rss round ${n}` });
		if (!r.success) errors.push(String(r.error).slice(0, 100));
		await settled;
		if (n % STEP === 0 || n === ROUNDS) series.push({ round: n, rssKb: rssKb(s.child.pid) });
	}
	const state = await s.call("get_state");
	s.child.kill("SIGKILL");
	const first = series[1]?.rssKb ?? 0;
	const last = series[series.length - 1].rssKb;
	console.log(JSON.stringify({ bin: BIN, rounds: ROUNDS, messageCount: state.data.messageCount, errors, series, deltaKb: last - first, growthPct: first ? ((last - first) / first) * 100 : null }));
	process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
