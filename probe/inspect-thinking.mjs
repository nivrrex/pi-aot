#!/usr/bin/env node
// inspect-thinking.mjs —— 体检会话里的 thinking 块形态，定位「Thought 标签异常」的来源。
//
// 用法：
//   node probe/inspect-thinking.mjs                 # 默认扫 $PI_CODING_AGENT_DIR/sessions
//   node probe/inspect-thinking.mjs <dir> [--json]  # 指定目录；--json 输出机器可读汇总
//
// 判定口径：
//   空白块（无可见字符）→ 标签会退化为 `+ Thought`，属正常
//   引号块（'" "' / '""' / "''"）→ 标签会显示 `+ Thought: " "`，来源是模型输出，不是渲染
//   首行不可见字符（零宽、全角空格）→ firstVisibleLine 会跳过，标签同样退化为 `+ Thought`
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const target = args.find((a) => !a.startsWith("--")) ?? join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), "sessions");

const QUOTE_ONLY = new Set(['"', "'", '""', "''", '" "', "' '"]);

function walk(dir, out = []) {
	let entries;
	try { entries = readdirSync(dir); } catch { return out; }
	for (const name of entries) {
		const p = join(dir, name);
		let st;
		try { st = statSync(p); } catch { continue; }
		if (st.isDirectory()) walk(p, out);
		else if (name.endsWith(".jsonl")) out.push(p);
	}
	return out;
}

const stats = { files: 0, blocks: 0, blank: 0, quoteOnly: 0, normal: 0, invisibleFirst: 0 };
const samples = [];
for (const file of walk(target)) {
	stats.files++;
	let text;
	try { text = readFileSync(file, "utf8"); } catch { continue; }
	for (const line of text.split("\n")) {
		if (!line.includes('"thinking"')) continue;
		let rec;
		try { rec = JSON.parse(line); } catch { continue; }
		const content = rec?.message?.content;
		if (!Array.isArray(content)) continue;
		for (const block of content) {
			if (!block || block.type !== "thinking" || typeof block.thinking !== "string") continue;
			stats.blocks++;
			const t = block.thinking;
			const first = t.split("\n").map((s) => s.replace(/[\u200b-\u200f\ufeff]/g, "").trim()).find((s) => s.length > 0);
			if (QUOTE_ONLY.has((first ?? "").trim()) || QUOTE_ONLY.has(t.trim())) {
				stats.quoteOnly++;
				if (samples.length < 5) samples.push({ file: file.split("/").slice(-1)[0], text: t.slice(0, 24) });
			} else if (first === undefined) {
				stats.blank++;
				if (t.length > 0) stats.invisibleFirst++;
			} else stats.normal++;
		}
	}
}

if (asJson) {
	console.log(JSON.stringify({ target, ...stats, samples }, null, 1));
	process.exit(0);
}
console.log(`扫描目录: ${target}`);
console.log(`会话文件 ${stats.files} 个，thinking 块 ${stats.blocks} 个`);
console.log(`  正常        ${stats.normal}`);
console.log(`  空白块      ${stats.blank}（其中含不可见字符 ${stats.invisibleFirst}）→ 标签显示 "+ Thought"`);
console.log(`  引号块      ${stats.quoteOnly} → 标签显示 "+ Thought: <引号内容>"，来源是模型输出`);
for (const s of samples) console.log(`    样例 ${s.file}: ${JSON.stringify(s.text)}`);
console.log(stats.quoteOnly === 0 ? "结论：没有引号型 thinking，标签异常不来自本机会话数据。" : "结论：存在引号型 thinking，检查对应模型的输出格式。");
