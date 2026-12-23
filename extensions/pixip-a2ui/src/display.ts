// Non-blocking a2ui_display tool execution. It compiles the typed surface,
// resolves the non-blocking display-surface transport, sends show/update/delete
// by surfaceId, and returns as soon as the hub accepts the operation.
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
	deleteSurface,
	hasSurfaceTransport,
	PanelTransportError,
	PanelUnavailableError,
	showSurface,
	updateSurface,
	type SurfaceRequestOptions,
} from "pixip-panel";

import { A2UI_DISPLAY_PARAMS } from "./schema.ts";
import { compileSurface, MAX_COMPONENTS, MAX_DEPTH, MAX_PAYLOAD_BYTES } from "./surface.ts";

export const A2UI_DISPLAY_TOOL_NAME = "a2ui_display";

export type A2uiDisplayOperation = "show" | "update" | "delete";

export interface A2uiDisplaySuccess {
	ok: true;
	operation: A2uiDisplayOperation;
	surfaceId: string;
}

export type A2uiDisplayDetails = A2uiDisplaySuccess | { error: string };

type ToolResult = AgentToolResult<A2uiDisplayDetails>;

const MAX_SURFACE_ID_LENGTH = 128;
const MAX_DISPLAY_SURFACES = 16;

function errorResult(message: string): ToolResult {
	const text = message.startsWith("Error:") ? message : `Error: ${message}`;
	return {
		content: [{ type: "text", text }],
		details: { error: text },
		isError: true,
	};
}

function successResult(operation: A2uiDisplayOperation, surfaceId: string): ToolResult {
	const result: A2uiDisplaySuccess = { ok: true, operation, surfaceId };
	return {
		content: [{ type: "text", text: JSON.stringify(result) }],
		details: result,
	};
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value) as object | null;
	return proto === Object.prototype || proto === null;
}

function hasControlCharacters(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

function normalizeDeleteSurfaceId(value: unknown): { ok: true; surfaceId: string } | { ok: false; error: string } {
	if (typeof value !== "string" || !value.trim()) {
		return { ok: false, error: "Error: surfaceId is required and must be a non-empty string." };
	}
	const surfaceId = value.trim();
	if (surfaceId.length > MAX_SURFACE_ID_LENGTH) {
		return { ok: false, error: `Error: surfaceId is too long (max ${MAX_SURFACE_ID_LENGTH} characters).` };
	}
	if (hasControlCharacters(surfaceId)) {
		return { ok: false, error: "Error: surfaceId must not contain control characters." };
	}
	return { ok: true, surfaceId };
}

function unavailableMessage(): string {
	return (
		"a2ui_display is unavailable in this host: no non-blocking surface transport is available. " +
		"Use a2ui_show for a blocking panel or questionnaire for structured questions instead."
	);
}

export type ExecuteA2uiDisplayOptions = SurfaceRequestOptions;

/**
 * Execute one non-blocking display-surface operation. Resolves as soon as the
 * hub accepts the operation; it never waits for a user action.
 */
export async function executeA2uiDisplay(
	params: unknown,
	signal: AbortSignal | undefined,
	options: ExecuteA2uiDisplayOptions = {},
): Promise<ToolResult> {
	if (!isPlainObject(params)) return errorResult("input must be an object with an operation and surfaceId.");

	const operation = params["operation"];
	if (operation !== "show" && operation !== "update" && operation !== "delete") {
		return errorResult('operation is required and must be "show", "update", or "delete".');
	}
	if (!hasSurfaceTransport(options)) return errorResult(unavailableMessage());
	if (signal?.aborted) return errorResult("a2ui_display was aborted before the surface operation was sent.");

	const requestOptions: ExecuteA2uiDisplayOptions = { ...options, ...(signal ? { signal } : {}) };

	if (operation === "delete") {
		const id = normalizeDeleteSurfaceId(params["surfaceId"]);
		if (!id.ok) return errorResult(id.error);
		try {
			await deleteSurface(id.surfaceId, requestOptions);
			return successResult("delete", id.surfaceId);
		} catch (error) {
			if (error instanceof PanelUnavailableError) return errorResult(unavailableMessage());
			if (error instanceof PanelTransportError) {
				const status = error.status !== undefined ? ` status ${error.status}` : "";
				return errorResult(`a2ui_display delete failed (${error.kind}${status}): ${error.message}`);
			}
			return errorResult(`a2ui_display delete failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	if (typeof params["surfaceId"] !== "string" || !params["surfaceId"].trim()) {
		return errorResult("surfaceId is required and must be a non-empty string.");
	}
	const surface: Record<string, unknown> = { ...params };
	delete surface["operation"];
	const compiled = compileSurface(surface);
	if (!compiled.ok) return errorResult(compiled.error);

	const surfaceId = compiled.surface.surfaceId;
	try {
		if (operation === "show") {
			await showSurface(surfaceId, compiled.surface.payload, requestOptions);
		} else {
			await updateSurface(surfaceId, compiled.surface.payload, requestOptions);
		}
		return successResult(operation, surfaceId);
	} catch (error) {
		if (error instanceof PanelUnavailableError) return errorResult(unavailableMessage());
		if (error instanceof PanelTransportError) {
			const status = error.status !== undefined ? ` status ${error.status}` : "";
			const hint = operation === "update" && error.status === 404 ? "; use show to create a new surface first" : "";
			return errorResult(`a2ui_display ${operation} failed (${error.kind}${status}): ${error.message}${hint}`);
		}
		return errorResult(`a2ui_display ${operation} failed: ${error instanceof Error ? error.message : String(error)}`);
	}
}

const DESCRIPTION =
	"Show, update, or delete a non-blocking A2UI v1.0 Basic-catalog display surface by surfaceId. " +
	"Returns immediately after the hub accepts the surface and never waits for a user action. " +
	'"show" creates or replaces and activates the surface, "update" fully replaces an existing surface ' +
	'(missing id is an error), and "delete" removes one (missing id is an idempotent success). ' +
	'For show/update, pass format:"tree" with root or format:"a2ui" with components, plus title, ' +
	"required surfaceId, optional dataModel, and all 18 Basic components with bindings and Button actions. " +
	`Limits: ${MAX_COMPONENTS} components, depth ${MAX_DEPTH}, ${MAX_PAYLOAD_BYTES / 1024} KiB payload, ` +
	`${MAX_DISPLAY_SURFACES} display surfaces per session. ` +
	"Button actions on a display surface are delivered to you later as a prompt or steer message, " +
	"not as this tool's result. Use a2ui_show for a blocking surface whose action answers the current call, " +
	"and questionnaire for structured question sets.";

const PROMPT_GUIDELINES = [
	"Use a2ui_display for a non-blocking, long-lived display surface (status, draft, dashboard) that should stay visible while you keep working.",
	"a2ui_display returns immediately after the hub accepts show/update/delete; it never waits for the user. Use a2ui_show when you need the user's action in the same tool call.",
	"Display surfaces are identified by a required surfaceId: show upserts and activates, update fully replaces an existing surface (missing id is an error), delete is idempotent.",
	"Button actions on a display surface reach you later through the normal prompt/steer delivery path, not as the a2ui_display result.",
	`Display surfaces are persisted for the session and replayed on attach; the hub keeps up to ${MAX_DISPLAY_SURFACES} numbered surfaces.`,
];

/** Build the display tool definition, optionally with an injected surface transport for tests. */
export function createA2uiDisplayTool(
	options: ExecuteA2uiDisplayOptions = {},
): ToolDefinition<typeof A2UI_DISPLAY_PARAMS, A2uiDisplayDetails> {
	return {
		name: A2UI_DISPLAY_TOOL_NAME,
		label: "A2UI display surface",
		description: DESCRIPTION,
		promptSnippet: "Show, update, or delete a non-blocking A2UI display surface in pixip",
		promptGuidelines: PROMPT_GUIDELINES,
		parameters: A2UI_DISPLAY_PARAMS,
		async execute(_toolCallId, params, signal) {
			return await executeA2uiDisplay(params, signal, options);
		},
	};
}
