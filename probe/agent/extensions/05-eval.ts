import * as fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
const LOG = process.env.PROBE_LOG || require("node:path").join(require("node:os").tmpdir(), "pi-bolt-probe-marker.log");
function mark(t: string) { fs.appendFileSync(LOG, `${new Date().toISOString()} ${t}\n`); }
export default function probeEval(pi: ExtensionAPI) {
	pi.on("session_start", () => {
		try {
			const f = new Function("a", "b", "return a + b");
			const r = f(2, 3);
			const e = (0, eval)("1 + 1");
			mark(`05-eval:session_start function=${r} eval=${e}`);
		} catch (error) {
			mark(`05-eval:error ${String(error)}`);
		}
	});
}
