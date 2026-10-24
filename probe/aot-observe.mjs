#!/usr/bin/env node
// aot-observe.mjs —— 观察期采集与汇总
//
// 记录的是一次「启动」的事件：退出码、信号（含 SIGSEGV）、持续时间、峰值 RSS、
// stderr 末尾若干行，追加到 JSONL。汇总按天给出会话数、未处理错误、RSS 波动。
//
// 用法：
//   node aot-observe.mjs run -- <bin> [args...]     # 包一层运行并记录
//   node aot-observe.mjs summary [--days N]         # 按天汇总并按标准判定
//
// 数据文件：$AOT_OBS_LOG 或 ~/.local/state/pi-aot/observe.jsonl
// 退出码（summary）：0 达标；1 未达标；2 数据不足

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const LOG = process.env.AOT_OBS_LOG ?? join(homedir(), ".local/state/pi-aot/observe.jsonl");
const TAIL_LINES = 15;
const SAMPLE_MS = 2000;

function rssKb(pid) {
	try {
		const s = readFileSync(`/proc/${pid}/status`, "utf8");
		const m = /VmRSS:\s+(\d+) kB/.exec(s);
		return m ? Number(m[1]) : undefined;
	} catch {
		return undefined;
	}
}

function cmdRun(argv) {
	if (argv.length === 0) {
		console.error("用法: aot-observe.mjs run -- <bin> [args...]");
		process.exit(64);
	}
	const [bin, ...args] = argv;
	const started = Date.now();
	const child = spawn(bin, args, { stdio: ["inherit", "inherit", "pipe"] });

	const tail = [];
	let buffered = "";
	const onChunk = (chunk) => {
		process.stderr.write(chunk);
		buffered += chunk.toString();
		const lines = buffered.split(/\r?\n/);
		buffered = lines.pop() ?? "";
		for (const line of lines) {
			tail.push(line);
			if (tail.length > TAIL_LINES) tail.shift();
		}
	};
	child.stderr.on("data", onChunk);

	let rssMax = 0;
	const sample = () => {
		const kb = rssKb(child.pid);
		if (kb && kb > rssMax) rssMax = kb;
	};
	// 短命进程也要有读数：先密后疏
	const early = [50, 100, 200, 400, 800].map((ms) => setTimeout(sample, ms));
	const timer = setInterval(sample, SAMPLE_MS);
	if (timer.unref) timer.unref();
	child.on("spawn", sample);

	child.on("close", (code, signal) => {
		clearInterval(timer);
		for (const t of early) clearTimeout(t);
		if (buffered) tail.push(buffered);
		const record = {
			ts: new Date(started).toISOString(),
			bin,
			argv: args,
			exitCode: code,
			signal: signal ?? null,
			durationMs: Date.now() - started,
			rssMaxKb: rssMax || null,
			stderrTail: tail.slice(-TAIL_LINES),
		};
		mkdirSync(dirname(LOG), { recursive: true });
		appendFileSync(LOG, JSON.stringify(record) + "\n");
		// 与子进程保持一致的退出状态：信号用 128+n
		process.exit(signal ? 128 + (signalNumber(signal) ?? 0) : (code ?? 0));
	});
}

function signalNumber(name) {
	return { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGSEGV: 11, SIGABRT: 6, SIGKILL: 9, SIGTERM: 15 }[name];
}

function cmdSummary(argv) {
	const daysIdx = argv.indexOf("--days");
	const days = daysIdx >= 0 ? Number(argv[daysIdx + 1]) : 0;
	if (!existsSync(LOG)) {
		console.log(`没有观测数据：${LOG}\n先运行 aot-observe run -- out/aot/pi ...`);
		process.exit(2);
	}
	const rows = readFileSync(LOG, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => {
			try {
				return JSON.parse(l);
			} catch {
				return null;
			}
		})
		.filter(Boolean)
		.sort((a, b) => a.ts.localeCompare(b.ts));
	const cutoff = days > 0 ? Date.now() - days * 86400_000 : 0;
	const kept = rows.filter((r) => Date.parse(r.ts) >= cutoff);

	const ERROR_RE = /(^|\n)\s*(Error|panic|fatal|Unhandled|TypeError|RangeError)/i;
	const byDay = new Map();
	for (const r of kept) {
		const day = r.ts.slice(0, 10);
		const d = byDay.get(day) ?? { day, runs: 0, failures: 0, signals: [], rss: [], durations: [] };
		d.runs++;
		const crashed = r.signal !== null || (r.exitCode ?? 0) !== 0;
		const stderrError = (r.stderrTail ?? []).some((l) => ERROR_RE.test(l));
		if (crashed || stderrError) {
			d.failures++;
			if (r.signal) d.signals.push(r.signal);
		}
		if (r.rssMaxKb) d.rss.push(r.rssMaxKb);
		d.durations.push(r.durationMs);
		byDay.set(day, d);
	}
	const list = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
	const median = (a) => {
		if (a.length === 0) return null;
		const s = [...a].sort((x, y) => x - y);
		return s[Math.floor(s.length / 2)];
	};

	console.log(`数据文件: ${LOG}`);
	console.log(`day         runs  fail  signal(s)        rss_med(MB)  rss_max(MB)  dur_med(ms)`);
	for (const d of list) {
		const med = median(d.rss);
		console.log(
			`${d.day}  ${String(d.runs).padStart(4)}  ${String(d.failures).padStart(4)}  ` +
				`${(d.signals.join(",") || "-").padEnd(16)}  ` +
				`${(med === null ? "-" : (med / 1024).toFixed(1)).padStart(10)}  ` +
				`${(d.rss.length ? (Math.max(...d.rss) / 1024).toFixed(1) : "-").padStart(10)}  ` +
				`${median(d.durations).toFixed(0).padStart(10)}`,
		);
	}

	// 判定：≥20 次会话、0 未处理错误、RSS 无单调爬升且日间波动 ≤ ±10%
	const totalRuns = list.reduce((n, d) => n + d.runs, 0);
	const totalFail = list.reduce((n, d) => n + d.failures, 0);
	const meds = list.map((d) => median(d.rss)).filter((x) => x !== null);
	let monotonic = meds.length >= 3;
	for (let i = 1; i < meds.length; i++) if (meds[i] <= meds[i - 1]) monotonic = false;
	const overall = median(meds);
	const drift = meds.length && overall ? Math.max(...meds.map((m) => Math.abs(m - overall) / overall)) : null;

	console.log("");
	console.log(`会话数 ≥20: ${totalRuns} → ${totalRuns >= 20 ? "达标" : "未达标"}`);
	console.log(`未处理错误 =0: ${totalFail} → ${totalFail === 0 ? "达标" : "未达标"}`);
	console.log(`RSS 单调爬升: ${monotonic ? "是（未达标）" : "否（达标）"}（按日 RSS 中位数序列 ${meds.length} 天）`);
	console.log(
		`日间波动 ≤±10%: ${drift === null ? "数据不足" : (drift * 100).toFixed(1) + "%"} → ` +
			`${drift !== null && drift <= 0.1 ? "达标" : "未达标"}`,
	);
	console.log("每次重建 verify-aot.sh 通过：本工具无法代为判定，需人工记录在 docs/AOT-NOTES.md");

	if (totalRuns < 20) process.exit(2);
	process.exit(totalFail === 0 && !monotonic && drift !== null && drift <= 0.1 ? 0 : 1);
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "run") {
	const sep = rest.indexOf("--");
	cmdRun(sep >= 0 ? rest.slice(sep + 1) : rest);
} else if (mode === "summary") {
	cmdSummary(rest);
} else {
	console.error("用法: aot-observe.mjs run -- <bin> [args...] | summary [--days N]");
	process.exit(64);
}
