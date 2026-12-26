// Durable hub-owned cache for non-blocking display surfaces. One file per
// logical session under `<data-dir>/display-surfaces/`, written atomically like
// the queue and pending-UI stores. Surfaces are never written to session history.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { PendingWrites } from "./pendingReask.ts";

/** Hard cap on live display surfaces per session. */
export const MAX_DISPLAY_SURFACES = 16;
/** Hard cap on one serialized surface payload (mirrors the A2UI compiler limit). */
export const MAX_DISPLAY_PAYLOAD_BYTES = 256 * 1024;

export interface DisplaySurface {
	surfaceId: string;
	/** Opaque panel payload, forwarded verbatim to the browser. */
	payload: unknown;
	/** Latest browser-reported data-model draft, restored on replay. */
	state?: unknown;
	updatedAt: string;
}

/** `surfaces` is most-recently-active first; index 0 is the fallback active id. */
export interface DisplaySurfaceState {
	surfaces: DisplaySurface[];
	activeId: string | null;
}

export function displaySurfaceKey(session: { logicalId?: string; id: string }): string {
	return safeKey(session.logicalId ?? session.id);
}

export function displaySurfaceDir(dataDir: string): string {
	return join(dataDir, "display-surfaces");
}

export function displaySurfaceFile(dataDir: string, key: string): string {
	return join(displaySurfaceDir(dataDir), `${safeKey(key)}.json`);
}

export function emptyDisplaySurfaceState(): DisplaySurfaceState {
	return { surfaces: [], activeId: null };
}

function isSurface(value: unknown): value is DisplaySurface {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const record = value as Record<string, unknown>;
	return (
		typeof record["surfaceId"] === "string" &&
		record["surfaceId"].length > 0 &&
		Object.prototype.hasOwnProperty.call(record, "payload")
	);
}

function normalize(raw: unknown): DisplaySurfaceState {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyDisplaySurfaceState();
	const record = raw as Record<string, unknown>;
	const list = Array.isArray(record["surfaces"]) ? record["surfaces"] : [];
	const seen = new Set<string>();
	const surfaces: DisplaySurface[] = [];
	for (const item of list) {
		if (!isSurface(item) || seen.has(item.surfaceId)) continue;
		seen.add(item.surfaceId);
		surfaces.push({
			surfaceId: item.surfaceId,
			payload: item.payload,
			...(item.state !== undefined ? { state: item.state } : {}),
			updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : new Date(0).toISOString(),
		});
		if (surfaces.length >= MAX_DISPLAY_SURFACES) break;
	}
	const requested = typeof record["activeId"] === "string" ? record["activeId"] : null;
	const activeId = requested && seen.has(requested) ? requested : (surfaces[0]?.surfaceId ?? null);
	return { surfaces, activeId };
}

/** Read one persisted cache. A missing, unreadable or malformed file is empty. */
export async function readStoredDisplaySurfaces(dataDir: string, key: string): Promise<DisplaySurfaceState> {
	let text: string;
	try {
		text = await readFile(displaySurfaceFile(dataDir, key), "utf8");
	} catch {
		return emptyDisplaySurfaceState();
	}
	try {
		return normalize(JSON.parse(text));
	} catch {
		return emptyDisplaySurfaceState();
	}
}

/** Replace the cache for one logical session; an empty cache removes the file. */
export function writeStoredDisplaySurfaces(
	writes: PendingWrites,
	dataDir: string,
	key: string,
	state: DisplaySurfaceState,
): Promise<void> {
	return serialized(writes, dataDir, key, async () => {
		if (state.surfaces.length === 0) {
			await rm(displaySurfaceFile(dataDir, key), { force: true });
			return;
		}
		await mkdir(displaySurfaceDir(dataDir), { recursive: true });
		const target = displaySurfaceFile(dataDir, key);
		const temp = `${target}.${process.pid}.tmp`;
		await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`);
		await rename(temp, target);
	});
}

/** Remove the cache for one logical session. */
export function clearStoredDisplaySurfaces(writes: PendingWrites, dataDir: string, key: string): Promise<void> {
	return serialized(writes, dataDir, key, async () => {
		await rm(displaySurfaceFile(dataDir, key), { force: true });
	});
}

/** Wait for an in-flight write before an attach reads the cache. */
export function settledDisplaySurfaceWrite(writes: PendingWrites, dataDir: string, key: string): Promise<void> {
	const current = writes.get(writeId(dataDir, key));
	return current ? current.catch(() => {}) : Promise.resolve();
}

function writeId(dataDir: string, key: string): string {
	// Namespaced so display-surface writes never share a chain with queue/re-ask writes.
	return `${dataDir}\u0000display\u0000${safeKey(key)}`;
}

function serialized(writes: PendingWrites, dataDir: string, key: string, task: () => Promise<void>): Promise<void> {
	const id = writeId(dataDir, key);
	const previous = writes.get(id) ?? Promise.resolve();
	const next = previous.catch(() => {}).then(task);
	writes.set(id, next);
	void next.finally(() => {
		if (writes.get(id) === next) writes.delete(id);
	});
	return next;
}

function safeKey(value: string): string {
	const clean = value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
	return clean || "session";
}

/**
 * Human-readable prompt for a display-surface action: a summary line plus the
 * action JSON in a fenced block. The extension may send a JSON string or an
 * already-parsed value.
 */
export function formatDisplayActionPrompt(surfaceId: string, value: unknown): string {
	let parsed: unknown = value;
	if (typeof value === "string") {
		const text = value.trim();
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = value;
		}
	}
	const record =
		parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
	const name = typeof record?.["name"] === "string" && record["name"].trim() ? record["name"].trim() : undefined;
	const source =
		typeof record?.["sourceComponentId"] === "string" && record["sourceComponentId"].trim()
			? record["sourceComponentId"].trim()
			: undefined;
	const summary = name
		? `A2UI action "${name}" on surface "${surfaceId}"${source ? ` (from ${source})` : ""}`
		: `A2UI action on surface "${surfaceId}"${source ? ` (from ${source})` : ""}`;
	let json: string;
	try {
		json = JSON.stringify(parsed ?? null, null, 2);
	} catch {
		json = JSON.stringify(String(value));
	}
	return `${summary}:\n\`\`\`json\n${json}\n\`\`\``;
}
