import * as fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getNativeClipboard } from "@earendil-works/pi-tui";

// 剪贴板端到端探针：走 Pi 自己的原生插件代码路径（getNativeClipboard），
// 把结果写到 CLIP_OUT 指定的 JSON 文件，供外部脚本做字节级比对。
// 只用于 AOT 验证，不属于日常扩展集。
const OUT = process.env.CLIP_OUT || "/tmp/clip-probe.json";
const enc = (b: Uint8Array) => Buffer.from(b).toString("base64");

export default function clipboardProbe(pi: ExtensionAPI) {
	void pi;
	pi.on("session_start", async () => {
		const result: Record<string, unknown> = { at: new Date().toISOString(), display: process.env.DISPLAY ?? null, arch: process.arch, platform: process.platform };
		try {
			const helper = getNativeClipboard();
			result.helper = helper ? "loaded" : "undefined";
			if (helper) {
				try {
					const text = await helper.getText();
					result.text =
						text === undefined
							? { kind: "unavailable" }
							: text === null
								? { kind: "null" }
								: { kind: "value", base64: enc(Buffer.from(text, "utf8")), length: text.length };
				} catch (error) {
					result.text = { kind: "error", message: String(error).slice(0, 200) };
				}
				try {
					const image = await helper.getImage();
					result.image =
						image === undefined
							? { kind: "unavailable" }
							: image === null
								? { kind: "null" }
								: { kind: "value", sha256: await hash(image), length: image.length };
				} catch (error) {
					result.image = { kind: "error", message: String(error).slice(0, 200) };
				}
			}
		} catch (error) {
			result.fatal = String(error).slice(0, 300);
		}
		fs.writeFileSync(OUT, JSON.stringify(result));
	});
}

async function hash(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
