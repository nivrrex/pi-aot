import * as fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
export default function localExtension(_pi: ExtensionAPI) {
	fs.appendFileSync(process.env.PROBE_LOG || require("node:path").join(require("node:os").tmpdir(), "pi-bolt-probe-marker.log"), `${new Date().toISOString()} project-local:factory\n`);
}
