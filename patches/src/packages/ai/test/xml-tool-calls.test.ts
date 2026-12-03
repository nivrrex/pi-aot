import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import type { Tool } from "../src/types.ts";
import { recoverXmlToolCalls } from "../src/utils/xml-tool-calls.ts";

const invoke = (name: string, body: string) => `\x3cinvoke name="${name}"\x3e${body}\x3c/invoke\x3e`;
const param = (name: string, value: string) => `\x3cparameter name="${name}"\x3e${value}\x3c/parameter\x3e`;
const dsml = "\uFF5CDSML\uFF5C";

const tools: Tool[] = [
	{
		name: "bash",
		description: "Run a command",
		parameters: Type.Object({ command: Type.String(), timeout: Type.Optional(Type.Number()) }),
	},
	{
		name: "write",
		description: "Write a file",
		parameters: Type.Object({ path: Type.String(), content: Type.String() }),
	},
	{
		name: "edit",
		description: "Edit a file",
		parameters: Type.Object({ edits: Type.Array(Type.Object({ oldText: Type.String(), newText: Type.String() })) }),
	},
];

describe("recoverXmlToolCalls", () => {
	it("recovers a complete invoke and keeps surrounding text", () => {
		const xml = invoke("bash", param("command", "echo ok") + param("timeout", "400"));
		const result = recoverXmlToolCalls(`Run this:\n${xml}`, tools);

		expect(result?.text).toBe("Run this:");
		expect(result?.toolCalls).toHaveLength(1);
		expect(result?.toolCalls[0]).toMatchObject({
			type: "toolCall",
			name: "bash",
			arguments: { command: "echo ok", timeout: 400 },
		});
	});

	it("normalizes DSML tag markers", () => {
		const xml = `\x3cinvoke name="bash"\x3e\x3c${dsml}parameter name="command" string="true"\x3eecho ok\x3c/${dsml}parameter\x3e\x3c/${dsml}invoke\x3e`;
		const result = recoverXmlToolCalls(xml, tools);

		expect(result?.toolCalls[0]?.arguments).toEqual({ command: "echo ok" });
	});

	it("recovers multiple invokes in order", () => {
		const xml = [invoke("bash", param("command", "echo one")), invoke("bash", param("command", "echo two"))].join(
			"\n",
		);
		const result = recoverXmlToolCalls(xml, tools);

		expect(result?.toolCalls.map((call) => call.arguments.command)).toEqual(["echo one", "echo two"]);
	});

	it("parses JSON only for object and array parameters", () => {
		const edits = JSON.stringify([{ oldText: "a", newText: "b" }]);
		const xml = invoke("edit", param("edits", edits));
		const result = recoverXmlToolCalls(xml, tools);

		expect(result?.toolCalls[0]?.arguments).toEqual({ edits: [{ oldText: "a", newText: "b" }] });
	});

	it("keeps JSON-looking string parameters as strings", () => {
		const xml = invoke("write", param("path", "out.json") + param("content", '{"ok":true}'));
		const result = recoverXmlToolCalls(xml, tools);

		expect(result?.toolCalls[0]?.arguments).toEqual({ path: "out.json", content: '{"ok":true}' });
	});

	it("ignores XML inside fenced and inline code", () => {
		const xml = invoke("bash", param("command", "echo nope"));
		const text = ["Example:", "```xml", xml, "```", `Inline \`${xml}\``].join("\n");

		expect(recoverXmlToolCalls(text, tools)).toBeUndefined();
	});

	it("rejects unknown tools", () => {
		expect(recoverXmlToolCalls(invoke("missing", param("command", "echo nope")), tools)).toBeUndefined();
	});

	it("rejects malformed JSON parameters", () => {
		const xml = invoke("edit", param("edits", "{bad json}"));
		expect(recoverXmlToolCalls(xml, tools)).toBeUndefined();
	});

	it("rejects incomplete invokes", () => {
		const xml = `\x3cinvoke name="bash"\x3e${param("command", "echo ok")}`;
		expect(recoverXmlToolCalls(xml, tools)).toBeUndefined();
	});

	it("supports self-closing parameters", () => {
		const xml = `\x3cinvoke name="bash"\x3e\x3cparameter name="command" /\x3e\x3c/invoke\x3e`;
		const result = recoverXmlToolCalls(xml, tools);

		expect(result?.toolCalls[0]?.arguments).toEqual({ command: "" });
	});
});
