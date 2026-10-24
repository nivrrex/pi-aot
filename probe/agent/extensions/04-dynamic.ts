import * as fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const LOG = process.env.PROBE_LOG || require("node:path").join(require("node:os").tmpdir(), "pi-bolt-probe-marker.log");
function mark(tag: string) { fs.appendFileSync(LOG, `${new Date().toISOString()} ${tag}\n`); }

export default function probeDynamic(pi: ExtensionAPI) {
	pi.on("session_start", async () => {
		try {
			const mod = await import("./lib/dyn.ts");
			mark(`04-dynamic:session_start ${mod.dynValue}`);
		} catch (error) {
			mark(`04-dynamic:import_error ${String(error)}`);
		}
	});
}
