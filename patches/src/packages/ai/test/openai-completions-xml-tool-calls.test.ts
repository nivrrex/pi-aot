import { Type } from "typebox";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { streamSimple } from "../src/api/openai-completions.ts";
import type { Model, Tool } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const mockState = vi.hoisted(() => ({ chunks: [] as unknown[] }));

vi.mock("openai", () => {
	class FakeOpenAI {
		chat = {
			completions: {
				create: () => {
					const chunks = mockState.chunks;
					const stream = {
						async *[Symbol.asyncIterator]() {
							for (const chunk of chunks) yield chunk;
						},
					};
					const promise = Promise.resolve(stream) as Promise<typeof stream> & {
						withResponse: () => Promise<{
							data: typeof stream;
							response: { status: number; headers: Headers };
						}>;
					};
					promise.withResponse = async () => ({ data: stream, response: { status: 200, headers: new Headers() } });
					return promise;
				},
			},
		};
	}
	return { default: FakeOpenAI };
});

const model: Model<"openai-completions"> = {
	id: "test-model",
	name: "Test Model",
	api: "openai-completions",
	provider: "local-vllm",
	baseUrl: "http://localhost:8000/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128_000,
	maxTokens: 4096,
};

const bashTool: Tool = {
	name: "bash",
	description: "Run a command",
	parameters: Type.Object({ command: Type.String(), timeout: Type.Optional(Type.Number()) }),
};

const invoke = (name: string, body: string) => `\x3cinvoke name="${name}"\x3e${body}\x3c/invoke\x3e`;
const param = (name: string, value: string) => `\x3cparameter name="${name}"\x3e${value}\x3c/parameter\x3e`;

function textChunks(text: string): unknown[] {
	return [
		{ id: "chatcmpl-xml", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] },
		{ id: "chatcmpl-xml", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
	];
}

describe("openai-completions XML tool-call recovery", () => {
	beforeEach(() => {
		mockState.chunks = [];
	});

	it("converts complete XML tool calls into native tool calls", async () => {
		const xml = invoke("bash", param("command", "echo ok") + param("timeout", "400"));
		mockState.chunks = textChunks(`Run this:\n${xml}`);
		const context = normalizeContext({
			messages: [{ role: "user", content: "Run echo ok", timestamp: 1 }],
			tools: [bashTool],
		});
		const stream = streamSimple(model, context, { apiKey: "test" });
		const events: string[] = [];
		for await (const event of stream) events.push(event.type);
		const message = await stream.result();

		expect(message.stopReason).toBe("toolUse");
		expect(message.content).toEqual([
			{ type: "text", text: "Run this:" },
			expect.objectContaining({ type: "toolCall", name: "bash", arguments: { command: "echo ok", timeout: 400 } }),
		]);
		expect(events).toContain("toolcall_start");
		expect(events).toContain("toolcall_delta");
		expect(events).toContain("toolcall_end");
	});

	it("leaves XML examples in code fences as text", async () => {
		const xml = invoke("bash", param("command", "echo nope"));
		mockState.chunks = textChunks(`Example:\n\`\`\`xml\n${xml}\n\`\`\``);
		const context = normalizeContext({
			messages: [{ role: "user", content: "Show an example", timestamp: 1 }],
			tools: [bashTool],
		});
		const message = await streamSimple(model, context, { apiKey: "test" }).result();

		expect(message.stopReason).toBe("stop");
		expect(message.content).toEqual([{ type: "text", text: `Example:\n\`\`\`xml\n${xml}\n\`\`\`` }]);
	});

	it("does not recover XML when no tools are declared", async () => {
		const xml = invoke("bash", param("command", "echo ok"));
		mockState.chunks = textChunks(xml);
		const context = normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 1 }] });
		const message = await streamSimple(model, context, { apiKey: "test" }).result();

		expect(message.stopReason).toBe("stop");
		expect(message.content).toEqual([{ type: "text", text: xml }]);
	});

	it("prefers native tool calls over XML recovery", async () => {
		const xml = invoke("bash", param("command", "echo xml"));
		mockState.chunks = [
			{
				id: "chatcmpl-native",
				choices: [
					{
						index: 0,
						delta: {
							content: xml,
							tool_calls: [
								{
									index: 0,
									id: "call_native",
									type: "function",
									function: { name: "bash", arguments: '{"command":"echo native"}' },
								},
							],
						},
						finish_reason: "tool_calls",
					},
				],
			},
		];
		const context = normalizeContext({
			messages: [{ role: "user", content: "Run echo native", timestamp: 1 }],
			tools: [bashTool],
		});
		const message = await streamSimple(model, context, { apiKey: "test" }).result();

		expect(message.stopReason).toBe("toolUse");
		expect(message.content.filter((block) => block.type === "toolCall")).toEqual([
			{ type: "toolCall", id: "call_native", name: "bash", arguments: { command: "echo native" } },
		]);
	});
});
