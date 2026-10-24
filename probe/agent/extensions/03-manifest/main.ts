import * as fs from "node:fs";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const LOG = process.env.PROBE_LOG || require("node:path").join(require("node:os").tmpdir(), "pi-bolt-probe-marker.log");
function mark(tag: string) { fs.appendFileSync(LOG, `${new Date().toISOString()} ${tag}\n`); }
mark("03-manifest:module");

export default function probeManifest(pi: ExtensionAPI) {
	mark("03-manifest:factory");
	pi.registerTool({
		name: "probe_manifest",
		label: "Probe Manifest",
		description: "probe tool from package.json manifest extension",
		parameters: Type.Object({}),
		async execute() { return { content: [{ type: "text", text: "manifest-ok" }], details: {} }; },
	});
	mark("03-manifest:tool-registered");
	pi.on("session_start", () => { mark("03-manifest:session_start"); });
}
