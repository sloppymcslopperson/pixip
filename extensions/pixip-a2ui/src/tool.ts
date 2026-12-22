// Blocking a2ui_show tool execution. The tool compiles the typed surface,
// checks that a panel transport exists, blocks on the shared pixip-panel
// client, and returns the user's A2UI action as JSON text plus parsed details.
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
	hasPanelTransport,
	PanelTransportError,
	PanelUnavailableError,
	requestPanel,
	type PanelContext,
	type PanelRequestOptions,
} from "pixip-panel";

import { A2UI_SHOW_PARAMS } from "./schema.ts";
import { compileSurface, MAX_COMPONENTS, MAX_DEPTH, MAX_PAYLOAD_BYTES } from "./surface.ts";

export const A2UI_TOOL_NAME = "a2ui_show";

export interface A2uiAction {
	name: string;
	surfaceId?: string;
	sourceComponentId?: string;
	timestamp?: string;
	context: Record<string, unknown>;
}

export type A2uiToolDetails = A2uiAction | { error: string };

type ToolResult = AgentToolResult<A2uiToolDetails>;

function errorResult(message: string): ToolResult {
	const text = message.startsWith("Error:") ? message : `Error: ${message}`;
	return {
		content: [{ type: "text", text }],
		details: { error: text },
		isError: true,
	};
}

function successResult(action: A2uiAction): ToolResult {
	return {
		content: [{ type: "text", text: JSON.stringify(action) }],
		details: action,
	};
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value) as object | null;
	return proto === Object.prototype || proto === null;
}

/** Decode the panel's raw action value into a tool result. */
export function decodeActionValue(raw: unknown, signal?: AbortSignal): ToolResult {
	if (signal?.aborted) {
		return errorResult("the a2ui_show panel was aborted before the user answered.");
	}
	if (raw === undefined || raw === null || raw === "") {
		return errorResult("the a2ui_show panel closed without an answer; the user dismissed it.");
	}

	let value: unknown = raw;
	if (typeof value === "string") {
		const text = value.trim();
		if (!text) return errorResult("the a2ui_show panel closed without an answer; the user dismissed it.");
		try {
			value = JSON.parse(text);
		} catch {
			return errorResult("the a2ui_show panel sent an unreadable action.");
		}
	}
	if (!isPlainObject(value)) {
		return errorResult("the a2ui_show panel sent an unsupported action.");
	}
	if (value["cancelled"] === true) {
		return errorResult("the a2ui_show panel was cancelled by the user.");
	}
	const rawName = value["name"];
	if (typeof rawName !== "string" || !rawName.trim()) {
		return errorResult("the a2ui_show panel sent an action without a name.");
	}
	const name = rawName.trim();
	if (name === "cancel") {
		return errorResult("the a2ui_show panel was cancelled by the user (cancel action).");
	}
	if (value["surfaceId"] !== undefined && typeof value["surfaceId"] !== "string") {
		return errorResult("the a2ui_show panel sent an action with an invalid surfaceId.");
	}
	if (value["sourceComponentId"] !== undefined && typeof value["sourceComponentId"] !== "string") {
		return errorResult("the a2ui_show panel sent an action with an invalid sourceComponentId.");
	}
	if (value["timestamp"] !== undefined && typeof value["timestamp"] !== "string") {
		return errorResult("the a2ui_show panel sent an action with an invalid timestamp.");
	}
	const rawContext = value["context"];
	if (rawContext !== undefined && !isPlainObject(rawContext)) {
		return errorResult("the a2ui_show panel sent an action with an invalid context.");
	}
	const action: A2uiAction = {
		name,
		...(typeof value["surfaceId"] === "string" ? { surfaceId: value["surfaceId"] } : {}),
		...(typeof value["sourceComponentId"] === "string" ? { sourceComponentId: value["sourceComponentId"] } : {}),
		...(typeof value["timestamp"] === "string" ? { timestamp: value["timestamp"] } : {}),
		context: isPlainObject(rawContext) ? rawContext : {},
	};
	return successResult(action);
}

export type ExecuteA2uiShowOptions = Omit<PanelRequestOptions, "signal">;

/**
 * Compile and show one surface, blocking until the user triggers an action,
 * cancels, dismisses the panel, aborts, or the transport fails.
 */
export async function executeA2uiShow(
	params: unknown,
	ctx: PanelContext | undefined,
	signal: AbortSignal | undefined,
	panelOptions: ExecuteA2uiShowOptions = {},
): Promise<ToolResult> {
	const compiled = compileSurface(params);
	if (!compiled.ok) return errorResult(compiled.error);

	if (!hasPanelTransport(ctx, panelOptions)) {
		return errorResult(
			"a2ui_show is unavailable in this host: no panel transport is available. Use questionnaire for structured questions or ask in plain text instead.",
		);
	}
	if (signal?.aborted) {
		return errorResult("the a2ui_show panel was aborted before it opened.");
	}

	try {
		const raw = await requestPanel(ctx, compiled.surface.payload, {
			...panelOptions,
			...(signal ? { signal } : {}),
		});
		return decodeActionValue(raw, signal);
	} catch (error) {
		if (error instanceof PanelUnavailableError) {
			return errorResult(
				"a2ui_show is unavailable in this host: no panel transport is available. Use questionnaire for structured questions or ask in plain text instead.",
			);
		}
		if (error instanceof PanelTransportError) {
			return errorResult(`the a2ui_show panel transport failed (${error.kind}): ${error.message}`);
		}
		return errorResult(`the a2ui_show panel failed: ${error instanceof Error ? error.message : String(error)}`);
	}
}

const DESCRIPTION =
	"Show a custom interactive A2UI v1.0 Basic-catalog surface to the user and block until they " +
	"trigger a Button action, cancel, or dismiss the panel. " +
	'Pass format:"tree" with a nested root component, or format:"a2ui" with a flat components array. ' +
	'Both accept title, optional surfaceId, dataModel, all 18 Basic components, {path}/{"@path"} ' +
	"bindings, and Button event actions ({name,context?} or {event:{name,context?}}). " +
	`Limits: ${MAX_COMPONENTS} components, depth ${MAX_DEPTH}, ${MAX_PAYLOAD_BYTES / 1024} KiB serialized payload. ` +
	"Use questionnaire for structured question sets; use a2ui_show for custom interactive surfaces. " +
	"Surfaces are live-only and are not persisted in session history.";

const PROMPT_GUIDELINES = [
	"Use a2ui_show for a custom interactive surface built from typed Basic-catalog A2UI components; use questionnaire for structured question sets.",
	"a2ui_show blocks until the user triggers a Button action or dismisses the panel; its result is the action JSON/details or an error for cancel, closed, validation, unavailable or transport failure.",
	"A2UI surfaces are live-only: they are not written to session history and are not replayed after they are answered.",
];

/** Build the tool definition, optionally with an injected panel transport for tests. */
export function createA2uiTool(
	panelOptions: ExecuteA2uiShowOptions = {},
): ToolDefinition<typeof A2UI_SHOW_PARAMS, A2uiToolDetails> {
	return {
		name: A2UI_TOOL_NAME,
		label: "A2UI surface",
		description: DESCRIPTION,
		promptSnippet: "Show a custom interactive A2UI surface in the pixip panel",
		promptGuidelines: PROMPT_GUIDELINES,
		parameters: A2UI_SHOW_PARAMS,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			return await executeA2uiShow(params, ctx as unknown as PanelContext, signal, panelOptions);
		},
	};
}
