// Durable "this turn was interrupted" marker. A crash is detected from the live
// child state, which only the hub has; this record carries that verdict across a
// daemon restart so a recovered session can still offer the one Continue action.
// Kept free of Hub state so the data-dir rules can be tested on their own.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { PendingWrites } from "./pendingReask.ts";

/** One interrupted turn; `at` is when the child exited, `reason` is the exit. */
export interface InterruptedRecord {
	at: string;
	reason?: string;
}

/** `logicalId` first: a recovery reattach gets a fresh Pi id but keeps the marker. */
export function interruptedKey(session: { logicalId?: string; id: string }): string {
	return safeKey(session.logicalId ?? session.id);
}

export function interruptedDir(dataDir: string): string {
	return join(dataDir, "interrupted");
}

export function interruptedFile(dataDir: string, key: string): string {
	return join(interruptedDir(dataDir), `${safeKey(key)}.json`);
}

/**
 * Read one marker. A missing, unreadable or malformed record is absent: a broken
 * marker must never keep a session from attaching.
 */
export async function readInterrupted(dataDir: string, key: string): Promise<InterruptedRecord | undefined> {
	let text: string;
	try {
		text = await readFile(interruptedFile(dataDir, key), "utf8");
	} catch {
		return undefined;
	}
	try {
		const raw = JSON.parse(text) as { at?: unknown; reason?: unknown };
		if (!raw || typeof raw !== "object" || typeof raw.at !== "string" || raw.at.length === 0) return undefined;
		return { at: raw.at, ...(typeof raw.reason === "string" && raw.reason ? { reason: raw.reason } : {}) };
	} catch {
		return undefined;
	}
}

/** Replace the marker for one logical session (atomic temp + rename). */
export function writeInterrupted(writes: PendingWrites, dataDir: string, key: string, reason?: string): Promise<void> {
	return serialized(writes, dataDir, key, async () => {
		await mkdir(interruptedDir(dataDir), { recursive: true });
		const target = interruptedFile(dataDir, key);
		const temp = `${target}.${process.pid}.tmp`;
		const record: InterruptedRecord = {
			at: new Date().toISOString(),
			...(reason ? { reason } : {}),
		};
		await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`);
		await rename(temp, target);
	});
}

/** Remove the marker: a Continue was sent, a new prompt started, or the session left the board. */
export function removeInterrupted(writes: PendingWrites, dataDir: string, key: string): Promise<void> {
	return serialized(writes, dataDir, key, async () => {
		await rm(interruptedFile(dataDir, key), { force: true });
	});
}

/** Wait for an in-flight write before an attach reads the marker. */
export function settledInterruptedWrite(writes: PendingWrites, dataDir: string, key: string): Promise<void> {
	const current = writes.get(writeId(dataDir, key));
	return current ? current.catch(() => {}) : Promise.resolve();
}

function writeId(dataDir: string, key: string): string {
	// Namespaced so recovery writes never share a chain with queue or re-ask writes.
	return `${dataDir}\u0000interrupted\u0000${safeKey(key)}`;
}

function serialized(writes: PendingWrites, dataDir: string, key: string, task: () => Promise<void>): Promise<void> {
	const id = writeId(dataDir, key);
	const previous = writes.get(id) ?? Promise.resolve();
	const next = previous.catch(() => {}).then(task);
	writes.set(id, next);
	next
		.catch(() => {})
		.finally(() => {
			if (writes.get(id) === next) writes.delete(id);
		});
	return next;
}

function safeKey(value: string): string {
	const clean = value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
	return clean || "session";
}
