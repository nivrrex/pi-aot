#!/usr/bin/env node
// aot-patch-native.mjs —— 构建期把 Pi「计算路径 require 原生插件」静态化（fail-closed）。
//
// 背景（docs/AOT-NOTES.md 第 4 节）：Bun AOT 产物只运行编译进镜像的代码，运行期用计算
// 路径 require 的 .node 会被拒绝（Cannot load '<path>': it isn't in this executable）；
// 同一个文件以**字面量路径** require 时，AOT 会在构建期把它编入镜像并加载成功。
//
// 位置（实测）：AOT 构建读取的是 `packages/tui/dist/native-platform.js`（经
// node_modules/@earendil-works/pi-tui 解析），不是 coding-agent 的 bundle chunk。
//
// 做法（不写 Pi 源码树）：
//   1) 把 coding-agent/dist 复制到构建目录（入口从这里进）；
//   2) 在构建目录里造一份 node_modules：其余包用软链，唯独 pi-tui 用**副本**；
//   3) 只改副本里的 native-platform.js：目标平台走字面量 require，其它平台抛错。
//
// 用法：
//   node aot-patch-native.mjs --dist <pi-src/packages/coding-agent/dist> \
//        --out <构建目录> --tui <pi-src/packages/tui> \
//        --native <平台对应的 .node> [--node-modules <pi-src/node_modules>] \
//        [--platform linux|win32]
//
//   linux（默认）: --native .../native/linux/prebuilds/linux-x64/linux-platform-x11.node
//   win32        : --native .../native/win32/prebuilds/win32-x64/win32-platform.node
//
// 退出码：0 成功；1 匹配次数不为 1（或文件缺失）——绝不静默放过。

import { cpSync, readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, symlinkSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

// 必须精确命中一次。上游改动会让这里立刻失败，而不是静默生成一个没打上补丁的产物。
const SNIPPET = `    for (const modulePath of getNativeModuleCandidates(nativePath)) {
        try {
            const helper = cjsRequire(modulePath);
            if (typeof helper?.getText === "function" && typeof helper.getImage === "function") {
                helpers.set(nativePath, helper);
                return helper;
            }
        }
        catch {
            // Try the next possible packaging location.
        }
    }`;

const PLATFORMS = {
	linux: { check: `platform !== "linux" || suffix !== "-x11"`, label: "linux-x11" },
	win32: { check: `platform !== "win32"`, label: "win32" },
};

const args = process.argv.slice(2);
const arg = (name) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args[i + 1] : undefined;
};
const rawDist = arg("dist");
const rawOut = arg("out");
const rawTui = arg("tui");
const rawNative = arg("native");
const rawNodeModules = arg("node-modules");
const rawPlatform = arg("platform") ?? "linux";
const platformSpec = PLATFORMS[rawPlatform];
if (!platformSpec) {
	console.error(`--platform 只接受 ${Object.keys(PLATFORMS).join("|")}，收到: ${rawPlatform}`);
	process.exit(64);
}
if (!rawDist || !rawOut || !rawTui || !rawNative || !rawNodeModules) {
	console.error(
		"用法: aot-patch-native.mjs --dist <dist> --out <dir> --tui <tui 包> --native <.node> --node-modules <node_modules> [--platform linux|win32]",
	);
	process.exit(64);
}
const dist = resolve(rawDist);
const out = resolve(rawOut);
const tui = resolve(rawTui);
const native = rawNative;
const nodeModules = resolve(rawNodeModules);
for (const p of [dist, tui, native, nodeModules]) {
	if (!existsSync(p)) {
		console.error(`缺少路径: ${p}`);
		process.exit(1);
	}
}

// 1) 入口副本
rmSync(out, { recursive: true, force: true });
cpSync(dist, out, { recursive: true });

// 2) 构建目录私有的 node_modules：其余包软链，pi-tui 用副本
const nmOut = join(out, "node_modules");
mkdirSync(nmOut, { recursive: true });
for (const name of readdirSync(nodeModules)) {
	if (name === "@earendil-works" || name.startsWith(".")) continue;
	symlinkSync(join(nodeModules, name), join(nmOut, name));
}
const pkgName = JSON.parse(readFileSync(join(tui, "package.json"), "utf8")).name; // "@earendil-works/pi-tui"
if (!pkgName.startsWith("@earendil-works/")) {
	console.error(`FAIL(closed): 意外的包名 ${pkgName}，期望 @earendil-works/*`);
	process.exit(1);
}
const tuiDirName = pkgName.split("/")[1];
const scopeOut = join(nmOut, "@earendil-works");
mkdirSync(scopeOut, { recursive: true });
const scopeSrc = join(nodeModules, "@earendil-works");
for (const name of readdirSync(scopeSrc)) {
	if (name === tuiDirName) continue;
	symlinkSync(join(scopeSrc, name), join(scopeOut, name));
}
const tuiOut = join(scopeOut, tuiDirName);
cpSync(tui, tuiOut, { recursive: true });

// 3) 打补丁（fail-closed）
const target = join(tuiOut, "dist", "native-platform.js");
if (!existsSync(target)) {
	console.error(`FAIL(closed): 找不到 ${target}（tui 未构建？先跑 npm run build）`);
	process.exit(1);
}
const text = readFileSync(target, "utf8");
const occurrences = text.split(SNIPPET).length - 1;
if (occurrences !== 1) {
	console.error(
		`FAIL(closed): 目标片段命中 ${occurrences} 次，期望 1 次。\n` +
			`  文件: ${target}\n  上游改动后需重新核对 SNIPPET，不要放宽成模糊匹配。`,
	);
	process.exit(1);
}
// 只把"计算路径"换成字面量路径，其余语义与上游一致：
//   - 非目标平台分支抛错（避免构建期为不存在的平台文件解析失败）
//   - 加载失败仍静默降级（catch 后落到函数末尾的 helpers.set(undefined)/return undefined），
//     调用方据此继续走其它路径，而不是把异常抛给上层
const replacement =
	`    if (${platformSpec.check})\n` +
	`        throw new Error("aot: native platform " + platform + suffix + " not compiled in");\n` +
	`    try {\n` +
	`        const helper = cjsRequire(${JSON.stringify(resolve(native))});\n` +
	`        if (typeof helper?.getText === "function" && typeof helper.getImage === "function") {\n` +
	`            helpers.set(nativePath, helper);\n` +
	`            return helper;\n` +
	`        }\n` +
	`    }\n` +
	`    catch {\n` +
	`        // 与上游一致：加载失败按"无插件"处理，交给调用方的其它路径\n` +
	`    }`;
writeFileSync(target, text.replace(SNIPPET, replacement));

console.log(
	JSON.stringify({
		platform: rawPlatform,
		patched: target,
		entry: join(out, "bun", "cli.js"),
		snippetSha256: createHash("sha256").update(SNIPPET).digest("hex"),
		native: resolve(native),
	}),
);
