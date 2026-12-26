// Non-blocking a2ui display tool execution. It compiles the typed surface,
// resolves the non-blocking display-surface transport, sends show/update/delete
// by surfaceId, and returns as soon as the hub accepts the operation.
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import {
	deleteSurface,
	hasSurfaceTransport,
	PanelTransportError,
	PanelUnavailableError,
	showSurface,
	updateSurface,
	type SurfaceRequestOptions,
} from "pixip-panel";

import { compileSurface } from "./surface.ts";

export type A2uiDisplayOperation = "show" | "update" | "delete";

export interface A2uiDisplaySuccess {
	ok: true;
	operation: A2uiDisplayOperation;
	surfaceId: string;
}

export type A2uiDisplayDetails = A2uiDisplaySuccess | { error: string };

type ToolResult = AgentToolResult<A2uiDisplayDetails>;

const MAX_SURFACE_ID_LENGTH = 128;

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
		'a2ui action "display" is unavailable in this host: no non-blocking surface transport is available. ' +
		'Use action "show" for a blocking panel or questionnaire for structured questions instead.'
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
	if (!isPlainObject(params)) {
		return errorResult('input must be an object with action "display", operation and surfaceId.');
	}

	const operation = params["operation"];
	if (operation !== "show" && operation !== "update" && operation !== "delete") {
		return errorResult('operation is required for action "display" and must be "show", "update", or "delete".');
	}
	if (!hasSurfaceTransport(options)) return errorResult(unavailableMessage());
	if (signal?.aborted) {
		return errorResult('a2ui action "display" was aborted before the surface operation was sent.');
	}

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
				return errorResult(`a2ui action "display" delete failed (${error.kind}${status}): ${error.message}`);
			}
			return errorResult(
				`a2ui action "display" delete failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	if (typeof params["surfaceId"] !== "string" || !params["surfaceId"].trim()) {
		return errorResult("surfaceId is required and must be a non-empty string.");
	}
	const surface: Record<string, unknown> = { ...params };
	delete surface["action"];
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
			const hint =
				operation === "update" && error.status === 404 ? '; use operation "show" to create a new surface first' : "";
			return errorResult(`a2ui action "display" ${operation} failed (${error.kind}${status}): ${error.message}${hint}`);
		}
		return errorResult(
			`a2ui action "display" ${operation} failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}
