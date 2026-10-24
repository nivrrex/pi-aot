const { spawn } = require("node:child_process");
const bin = process.argv[2];
const child = spawn(bin, ["--mode", "rpc", "--no-session", "-e", require("node:path").resolve(__dirname, "ui-extension/07-ui.ts")], {
	env: { ...process.env, PI_CODING_AGENT_DIR: process.env.PROBE_AGENT_DIR || require("node:path").resolve(__dirname, "agent") },
	stdio: ["pipe", "pipe", "inherit"],
});
let buf = "", seen = [], replied = 0;
child.stdout.on("data", (d) => {
	buf += d;
	let i;
	while ((i = buf.indexOf("\n")) >= 0) {
		const line = buf.slice(0, i); buf = buf.slice(i + 1);
		let rec; try { rec = JSON.parse(line); } catch { continue; }
		if (rec.type === "extension_ui_request") {
			seen.push(rec.method);
			if (rec.method === "confirm") {
				child.stdin.write(JSON.stringify({ type: "extension_ui_response", id: rec.id, confirmed: true }) + "\n");
				replied++;
			}
		}
		if (rec.type === "response" && rec.command === "get_state") {
			setTimeout(() => { child.kill("SIGKILL"); console.log(JSON.stringify({ seen, replied })); process.exit(0); }, 500);
		}
	}
});
child.stdin.write('{"id":"1","type":"get_state"}\n');
setTimeout(() => { child.kill("SIGKILL"); console.log(JSON.stringify({ seen, replied, timeout: true })); process.exit(1); }, 30000);
