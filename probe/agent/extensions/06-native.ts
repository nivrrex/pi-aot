import * as fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getNativeClipboard } from "@earendil-works/pi-tui";

const LOG = process.env.PROBE_LOG || require("node:path").join(require("node:os").tmpdir(), "pi-bolt-probe-marker.log");
function mark(t: string) { fs.appendFileSync(LOG, `${new Date().toISOString()} ${t}\n`); }

export default function probeNative(pi: ExtensionAPI) {
	pi.on("session_start", async () => {
		try {
			const helper = getNativeClipboard();
			if (!helper) { mark("06-native:no-helper"); return; }
			const img = await helper.getImage();
			const txt = await helper.getText();
			mark(`06-native:helper image=${img === undefined ? "unavailable" : img === null ? "null" : `bytes:${img.length}`} text=${txt === undefined ? "unavailable" : txt === null ? "null" : `len:${txt.length}`}`);
		} catch (error) {
			mark(`06-native:error ${String(error).slice(0, 120)}`);
		}
	});
}
