import type { JsonObject, JsonValue, Tool, ToolCall } from "../types.ts";
import { uuidv7 } from "./uuid.ts";

export interface RecoveredXmlToolCalls {
	text: string;
	toolCalls: ToolCall[];
}

function maskLine(line: string): string {
	return line.replace(/[^\r]/g, " ");
}

/**
 * Hide fenced and inline code so XML examples are never treated as executable calls.
 * The masked text has the same length as the input, which lets callers map matches back.
 */
function maskCode(text: string): string {
	const lines = text.split("\n");
	let fence: { char: string; length: number } | undefined;
	return lines
		.map((line) => {
			const content = line.replace(/^\s{0,3}/, "");
			if (!fence) {
				const match = /^(`{3,}|~{3,})/.exec(content);
				if (match) {
					fence = { char: match[1][0], length: match[1].length };
					return maskLine(line);
				}
				return line.replace(/`[^`]*`/g, (span) => " ".repeat(span.length));
			}
			const match = /^(`{3,}|~{3,})/.exec(content);
			if (match && match[1][0] === fence.char && match[1].length >= fence.length) {
				fence = undefined;
			}
			return maskLine(line);
		})
		.join("\n");
}

function getAttribute(attributes: string, name: string): string | undefined {
	const match = new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i").exec(attributes);
	return match?.[2];
}

function decodeXmlEntities(value: string): string {
	const entities: Record<string, string> = {
		lt: "<",
		gt: ">",
		amp: "&",
		quot: '"',
		apos: "'",
	};
	return value.replace(/&(lt|gt|amp|quot|apos);/g, (_match, entity: string) => entities[entity] ?? _match);
}

interface JsonSchema {
	type?: string | string[];
	properties?: Record<string, JsonSchema>;
	anyOf?: JsonSchema[];
	oneOf?: JsonSchema[];
	allOf?: JsonSchema[];
}

function getSchemaTypes(schema: JsonSchema | undefined): string[] {
	if (!schema) return [];
	if (typeof schema.type === "string") return [schema.type];
	if (Array.isArray(schema.type)) return schema.type;
	const nested = [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])];
	return nested.flatMap(getSchemaTypes);
}

function getParameterSchema(tool: Tool | undefined, name: string): JsonSchema | undefined {
	const schema = tool?.parameters as unknown as JsonSchema | undefined;
	return schema?.properties?.[name];
}

function parseParameterValue(raw: string, schema: JsonSchema | undefined): JsonValue | undefined {
	const value = decodeXmlEntities(raw);
	const trimmed = value.trim();
	const types = getSchemaTypes(schema);
	if (types.includes("string")) return value;
	if (types.includes("object") || types.includes("array")) {
		try {
			return JSON.parse(trimmed) as JsonValue;
		} catch {
			return undefined;
		}
	}
	if (types.includes("number") || types.includes("integer") || types.includes("boolean") || types.includes("null")) {
		if (trimmed === "true" || trimmed === "false" || trimmed === "null") {
			return JSON.parse(trimmed) as JsonValue;
		}
		if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) {
			const number = Number(trimmed);
			if (Number.isFinite(number)) return number;
		}
	}
	return value;
}

/**
 * Recover complete XML tool calls emitted as plain assistant text.
 *
 * This is intentionally fail-closed: unknown tools, malformed JSON parameters,
 * incomplete invokes, and XML inside code fences leave the text untouched.
 */
export function recoverXmlToolCalls(text: string, tools: readonly Tool[]): RecoveredXmlToolCalls | undefined {
	if (!/<invoke\b/i.test(text)) return undefined;
	const normalized = text.replace(/([<>]\/?)([｜|]DSML[｜|])(?=\/?[a-z])/gi, "$1");
	const searchable = maskCode(normalized);
	const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));
	const invokePattern = /<invoke\b([^>]*)>([\s\S]*?)<\/invoke\s*>/gi;
	const parameterPattern = /<parameter\b([^>]*)>([\s\S]*?)<\/parameter\s*>/gi;
	const selfClosingParameterPattern = /<parameter\b([^>]*)\/\s*>/gi;
	const ranges: Array<{ start: number; end: number }> = [];
	const toolCalls: ToolCall[] = [];

	for (const match of searchable.matchAll(invokePattern)) {
		const start = match.index;
		if (start === undefined) return undefined;
		const end = start + match[0].length;
		const toolName = getAttribute(match[1], "name");
		const tool = toolName ? toolsByName.get(toolName) : undefined;
		if (!toolName || !tool) return undefined;
		const args: JsonObject = {};
		const body = match[2];
		const parameterRanges: Array<{ start: number; end: number }> = [];
		for (const parameter of body.matchAll(parameterPattern)) {
			const parameterName = getAttribute(parameter[1], "name");
			if (!parameterName || parameter.index === undefined) return undefined;
			const value = parseParameterValue(parameter[2], getParameterSchema(tool, parameterName));
			if (value === undefined) return undefined;
			args[parameterName] = value;
			parameterRanges.push({ start: parameter.index, end: parameter.index + parameter[0].length });
		}
		for (const parameter of body.matchAll(selfClosingParameterPattern)) {
			const parameterName = getAttribute(parameter[1], "name");
			if (!parameterName || parameter.index === undefined) return undefined;
			args[parameterName] = "";
			parameterRanges.push({ start: parameter.index, end: parameter.index + parameter[0].length });
		}
		parameterRanges.sort((left, right) => left.start - right.start);
		let parameterCursor = 0;
		for (const range of parameterRanges) {
			if (body.slice(parameterCursor, range.start).trim().length > 0) return undefined;
			parameterCursor = range.end;
		}
		if (body.slice(parameterCursor).trim().length > 0) return undefined;
		const openingParameters = body.match(/<parameter\b/gi)?.length ?? 0;
		if (openingParameters !== parameterRanges.length) return undefined;
		ranges.push({ start, end });
		toolCalls.push({ type: "toolCall", id: `xml_${uuidv7()}`, name: toolName, arguments: args });
	}

	const openingInvokes = searchable.match(/<invoke\b/gi)?.length ?? 0;
	if (toolCalls.length === 0 || openingInvokes !== toolCalls.length) return undefined;
	let remaining = "";
	let cursor = 0;
	for (const range of ranges) {
		remaining += normalized.slice(cursor, range.start);
		cursor = range.end;
	}
	remaining += normalized.slice(cursor);
	return { text: remaining.trim(), toolCalls };
}
