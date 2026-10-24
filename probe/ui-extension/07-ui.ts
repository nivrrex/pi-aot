import * as fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
const LOG = process.env.PROBE_LOG || require("node:path").join(require("node:os").tmpdir(), "pi-bolt-probe-marker.log");
function mark(t: string) { fs.appendFileSync(LOG, `${new Date().toISOString()} ${t}\n`); }
export default function probeUi(pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		ctx.ui.notify("probe-ui notify", "info");
		try {
			const ok = await ctx.ui.confirm("probe-ui", "confirm?", { timeout: 15000 });
			mark(`07-ui:confirm=${ok}`);
		} catch (error) {
			mark(`07-ui:error ${String(error).slice(0, 120)}`);
		}
	});
}
