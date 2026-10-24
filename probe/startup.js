// 启动耗时采样：spawn 到 RPC `get_state` 响应（判定点 = 收到响应记录，不是固定 sleep）。
// 用法: node probe/startup.js <binary> [runs] [agentDir]
const { spawn } = require("node:child_process");

const BIN = process.argv[2];
const RUNS = Number(process.argv[3] || 5);
const AGENT = process.argv[4] || `${process.env.HOME}/.pi/agent`;

function once() {
	return new Promise((resolve, reject) => {
		const t0 = process.hrtime.bigint();
		const child = spawn(BIN, ["--mode", "rpc", "--no-session"], {
			env: { ...process.env, PI_CODING_AGENT_DIR: AGENT },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let out = "";
		let err = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`timeout: ${err.slice(-300)}`));
		}, 120000);
		child.stdout.on("data", (d) => {
			out += d;
			if (!out.includes('"command":"get_state"')) return;
			clearTimeout(timer);
			child.kill("SIGKILL");
			resolve(Number(process.hrtime.bigint() - t0) / 1e6);
		});
		child.stderr.on("data", (d) => (err += d));
		child.on("error", reject);
		child.stdin.write('{"id":"1","type":"get_state"}\n');
	});
}

(async () => {
	const samples = [];
	for (let i = 0; i < RUNS; i++) samples.push(await once());
	const sorted = [...samples].sort((a, b) => a - b);
	const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
	console.log(JSON.stringify({ bin: BIN, runs: RUNS, median, min: sorted[0], max: sorted[sorted.length - 1], samples }));
})().catch((e) => {
	console.error(e.message);
	process.exit(1);
});
