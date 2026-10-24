import * as fs from "node:fs";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const LOG = process.env.PROBE_LOG || require("node:path").join(require("node:os").tmpdir(), "pi-bolt-probe-marker.log");
function mark(tag: string) { fs.appendFileSync(LOG, `${new Date().toISOString()} ${tag}\n`); }

mark("01-direct:module");

export default function probeDirect(pi: ExtensionAPI) {
	mark("01-direct:factory");
	pi.registerTool({
		name: "probe_direct",
		label: "Probe Direct",
		description: "probe tool from direct-file extension",
		parameters: Type.Object({ text: Type.String() }),
		async execute(_id, params) {
			return { content: [{ type: "text", text: `direct:${params.text}` }], details: {} };
		},
	});
	mark("01-direct:tool-registered");
	pi.on("session_start", () => { mark("01-direct:session_start"); });
}
