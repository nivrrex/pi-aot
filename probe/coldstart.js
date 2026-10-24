// 冷启动到「第一轮对话完成」：spawn → get_state 响应 → prompt → agent_settled。
// 用途：跨 Pi 版本比较启动（get_state 的返回时机在不同版本里含义不同，不能直接用）。
// 模型是 127.0.0.1 上的假服务，不含外网延迟。
// 用法: node probe/coldstart.js <binary> [runs]
const { spawn } = require("node:child_process");
const path = require("node:path");

const BIN = process.argv[2];
const RUNS = Number(process.argv[3] || 5);
const AGENT = process.env.PROBE_AGENT_DIR || path.resolve(__dirname, "agent");

function once() {
	return new Promise((resolve, reject) => {
		const t0 = process.hrtime.bigint();
		const child = spawn(BIN, ["--mode", "rpc", "--no-session", "--provider", "probe", "--model", "probe-model", "--tools", "probe_direct"], {
			env: { ...process.env, PI_CODING_AGENT_DIR: AGENT },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let buf = "";
		let err = "";
		let tReady = null;
		const ms = (t) => Number(process.hrtime.bigint() - t) / 1e6;
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`timeout ready=${tReady} stderr=${err.slice(-400)}`));
		}, 180000);
		child.stderr.on("data", (d) => (err += d));
		child.stdout.on("data", (d) => {
			buf += d;
			let i;
			while ((i = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, i);
				buf = buf.slice(i + 1);
				let rec;
				try { rec = JSON.parse(line); } catch { continue; }
				if (!tReady && rec.type === "response" && rec.command === "get_state") {
					tReady = ms(t0);
					child.stdin.write(JSON.stringify({ id: "p1", type: "prompt", message: "use the probe tool" }) + "\n");
				}
				if (rec.type === "agent_settled" && tReady) {
					clearTimeout(timer);
					child.kill("SIGKILL");
					resolve({ readyMs: tReady, firstTurnMs: ms(t0) });
					return;
				}
			}
		});
		child.on("error", reject);
		child.stdin.write('{"id":"1","type":"get_state"}\n');
	});
}

(async () => {
	const rows = [];
	for (let i = 0; i < RUNS; i++) rows.push(await once());
	const med = (k) => {
		const a = rows.map((r) => r[k]).sort((x, y) => x - y);
		return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
	};
	console.log(JSON.stringify({ bin: BIN, runs: RUNS, readyMedian: med("readyMs"), firstTurnMedian: med("firstTurnMs"), rows }));
})().catch((e) => { console.error(e.message); process.exit(1); });
