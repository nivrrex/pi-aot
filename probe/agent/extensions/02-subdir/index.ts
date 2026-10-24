import * as fs from "node:fs";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { helperValue } from "../lib/helper.ts";

const LOG = process.env.PROBE_LOG || require("node:path").join(require("node:os").tmpdir(), "pi-bolt-probe-marker.log");
function mark(tag: string) { fs.appendFileSync(LOG, `${new Date().toISOString()} ${tag} ${helperValue()}\n`); }
mark("02-subdir:module");

export default function probeSubdir(pi: ExtensionAPI) {
	mark("02-subdir:factory");
	pi.registerTool({
		name: "probe_subdir",
		label: "Probe Subdir",
		description: "probe tool from subdir index extension",
		parameters: Type.Object({ n: Type.Number() }),
		async execute(_id, params) {
			return { content: [{ type: "text", text: `subdir:${params.n}` }], details: {} };
		},
	});
	mark("02-subdir:tool-registered");
	pi.on("session_start", () => { mark("02-subdir:session_start"); });
}
