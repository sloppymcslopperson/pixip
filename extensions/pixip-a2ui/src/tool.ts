// Merged `a2ui` tool: `action: "show"` is the blocking surface path, and
// `action: "display"` dispatches to the non-blocking display-surface executor.
// The blocking path compiles the typed surface, checks that a panel transport
// exists, blocks on the shared pixip-panel client, and returns the user's A2UI
// action as JSON text plus parsed details.
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
	hasPanelTransport,
	PanelTransportError,
	PanelUnavailableError,
	requestPanel,
	type PanelContext,
	type PanelRequestOptions,
} from "pixip-panel";

import { executeA2uiDisplay, type A2uiDisplayDetails, type ExecuteA2uiDisplayOptions } from "./display.ts";
import { A2UI_PARAMS } from "./schema.ts";
import { compileSurface, MAX_COMPONENTS, MAX_DEPTH, MAX_PAYLOAD_BYTES } from "./surface.ts";

export const A2UI_TOOL_NAME = "a2ui";

export interface A2uiAction {
	name: string;
	surfaceId?: string;
	sourceComponentId?: string;
	timestamp?: string;
	context: Record<string, unknown>;
}

export type A2uiToolDetails = A2uiAction | A2uiDisplayDetails | { error: string };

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
		return errorResult("the a2ui show panel was aborted before the user answered.");
	}
	if (raw === undefined || raw === null || raw === "") {
		return errorResult("the a2ui show panel closed without an answer; the user dismissed it.");
	}

	let value: unknown = raw;
	if (typeof value === "string") {
		const text = value.trim();
		if (!text) return errorResult("the a2ui show panel closed without an answer; the user dismissed it.");
		try {
			value = JSON.parse(text);
		} catch {
			return errorResult("the a2ui show panel sent an unreadable action.");
		}
	}
	if (!isPlainObject(value)) {
		return errorResult("the a2ui show panel sent an unsupported action.");
	}
	if (value["cancelled"] === true) {
		return errorResult("the a2ui show panel was cancelled by the user.");
	}
	const rawName = value["name"];
	if (typeof rawName !== "string" || !rawName.trim()) {
		return errorResult("the a2ui show panel sent an action without a name.");
	}
	const name = rawName.trim();
	if (name === "cancel") {
		return errorResult("the a2ui show panel was cancelled by the user (cancel action).");
	}
	if (value["surfaceId"] !== undefined && typeof value["surfaceId"] !== "string") {
		return errorResult("the a2ui show panel sent an action with an invalid surfaceId.");
	}
	if (value["sourceComponentId"] !== undefined && typeof value["sourceComponentId"] !== "string") {
		return errorResult("the a2ui show panel sent an action with an invalid sourceComponentId.");
	}
	if (value["timestamp"] !== undefined && typeof value["timestamp"] !== "string") {
		return errorResult("the a2ui show panel sent an action with an invalid timestamp.");
	}
	const rawContext = value["context"];
	if (rawContext !== undefined && !isPlainObject(rawContext)) {
		return errorResult("the a2ui show panel sent an action with an invalid context.");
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
			'a2ui action "show" is unavailable in this host: no panel transport is available. Use questionnaire for structured questions or ask in plain text instead.',
		);
	}
	if (signal?.aborted) {
		return errorResult("the a2ui show panel was aborted before it opened.");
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
				'a2ui action "show" is unavailable in this host: no panel transport is available. Use questionnaire for structured questions or ask in plain text instead.',
			);
		}
		if (error instanceof PanelTransportError) {
			return errorResult(`the a2ui show panel transport failed (${error.kind}): ${error.message}`);
		}
		return errorResult(`the a2ui show panel failed: ${error instanceof Error ? error.message : String(error)}`);
	}
}

export interface ExecuteA2uiToolOptions {
	panel?: ExecuteA2uiShowOptions;
	surface?: ExecuteA2uiDisplayOptions;
}

/** Dispatch one `a2ui` tool call on its required `action`. */
export async function executeA2ui(
	params: unknown,
	ctx: PanelContext | undefined,
	signal: AbortSignal | undefined,
	options: ExecuteA2uiToolOptions = {},
): Promise<ToolResult> {
	if (!isPlainObject(params)) {
		return errorResult('input must be an object with action "show" or "display".');
	}
	const action = params["action"];
	if (action === "show") {
		const surface: Record<string, unknown> = { ...params };
		delete surface["action"];
		return await executeA2uiShow(surface, ctx, signal, options.panel ?? {});
	}
	if (action === "display") {
		return await executeA2uiDisplay(params, signal, options.surface ?? {});
	}
	return errorResult('action is required and must be "show" or "display".');
}

const DESCRIPTION =
	'Choose action:"show" (blocking) to show one custom interactive A2UI v1.0 Basic-catalog surface and block ' +
	"until the user triggers a Button action, cancels, or dismisses the panel, returning the action JSON/context " +
	'as this call\'s result; show surfaces are live-only and not persisted. Choose action:"display" (non-blocking) ' +
	'to create/replace ("operation":"show"), fully replace ("operation":"update"), or remove ("operation":"delete") ' +
	"a persistent display surface by required surfaceId and return immediately after the hub accepts it; Button " +
	"actions on display surfaces arrive later as prompt/steer messages, not as this tool result. Both actions accept " +
	'format:"tree" with a nested root component or format:"a2ui" with a flat components array, plus title, dataModel, ' +
	'all 18 Basic components, {path}/{"@path"} bindings, and Button event actions ({name,context?} or {event:{name,context?}}). ' +
	`Limits: ${MAX_COMPONENTS} components, depth ${MAX_DEPTH}, ${MAX_PAYLOAD_BYTES / 1024} KiB serialized payload, ` +
	'and 16 display surfaces per session. Use questionnaire for structured question sets; use action:"show" when ' +
	'you need the user\'s action in the same call and action:"display" for long-lived status, draft, or dashboard surfaces.';

const PROMPT_GUIDELINES = [
	'Use a2ui action:"show" (blocking) for a custom interactive surface whose Button action you need in the same tool call; use a2ui action:"display" (non-blocking) for a long-lived status, draft, or dashboard surface that stays visible while you keep working.',
	'Use action:"show" when the next step depends on the user\'s choice or confirmation; use questionnaire for structured question sets.',
	'a2ui action:"show" blocks until the user triggers a Button action or dismisses the panel; its result is the action JSON/details or an error for cancel, closed, validation, unavailable or transport failure.',
	'a2ui action:"display" returns immediately after the hub accepts operation "show", "update", or "delete"; it never waits for the user.',
	'Display surfaces are identified by a required surfaceId: operation "show" upserts and activates, "update" fully replaces an existing surface (missing id is an error), and "delete" is idempotent.',
	'Button actions on a display surface reach you later through the normal prompt/steer delivery path, not as the a2ui action:"display" result.',
	"A2UI show surfaces are live-only: they are not written to session history and are not replayed after they are answered.",
	`Display surfaces are persisted for the session and replayed on attach; the hub keeps up to 16 numbered surfaces. The limits are ${MAX_COMPONENTS} components, depth ${MAX_DEPTH}, and ${MAX_PAYLOAD_BYTES / 1024} KiB serialized payload.`,
];

/** Build the merged `a2ui` tool, optionally with injected panel/surface transports for tests. */
export function createA2uiTool(
	options: ExecuteA2uiToolOptions = {},
): ToolDefinition<typeof A2UI_PARAMS, A2uiToolDetails> {
	return {
		name: A2UI_TOOL_NAME,
		label: "A2UI surface",
		description: DESCRIPTION,
		promptSnippet: "Show a blocking or non-blocking A2UI surface in the pixip panel",
		promptGuidelines: PROMPT_GUIDELINES,
		parameters: A2UI_PARAMS,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			return await executeA2ui(params, ctx as unknown as PanelContext, signal, options);
		},
	};
}
