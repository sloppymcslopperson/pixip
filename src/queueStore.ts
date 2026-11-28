// Durable copy of the hub-owned pending steering/follow-up queue. Kept free of
// Hub state so the data-dir rules (keying, atomic replace, removal) can be
// tested on their own, mirroring `pendingReask.ts`.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { PendingWrites } from "./pendingReask.ts";
import type { QueueState } from "./wire.ts";

/** `logicalId` first: a reattach gets a fresh Pi id but keeps the same queue. */
export function queueKey(session: { logicalId?: string; id: string }): string {
	return safeKey(session.logicalId ?? session.id);
}

export function queueDir(dataDir: string): string {
	return join(dataDir, "queue");
}

export function queueFile(dataDir: string, key: string): string {
	return join(queueDir(dataDir), `${safeKey(key)}.json`);
}

/** Text-only record; an empty queue means "no persisted record". */
export function queueEmpty(queue: QueueState): boolean {
	return queue.steering.length === 0 && queue.followUp.length === 0;
}

/**
 * Read one persisted queue. A missing, unreadable or malformed file is treated
 * as absent: a broken record must never keep a session from attaching.
 */
export async function readStoredQueue(dataDir: string, key: string): Promise<QueueState | undefined> {
	let text: string;
	try {
		text = await readFile(queueFile(dataDir, key), "utf8");
	} catch {
		return undefined;
	}
	try {
		const raw = JSON.parse(text) as { steering?: unknown; followUp?: unknown };
		if (!raw || typeof raw !== "object") return undefined;
		return {
			steering: texts(raw.steering),
			followUp: texts(raw.followUp),
		};
	} catch {
		return undefined;
	}
}

/**
 * Replace the record for one logical session. The complete `queue_update` is the
 * unit: empty removes the file instead of storing an empty record.
 */
export function writeStoredQueue(
	writes: PendingWrites,
	dataDir: string,
	key: string,
	queue: QueueState,
): Promise<void> {
	return serialized(writes, dataDir, key, async () => {
		if (queueEmpty(queue)) {
			await rm(queueFile(dataDir, key), { force: true });
			return;
		}
		await mkdir(queueDir(dataDir), { recursive: true });
		const target = queueFile(dataDir, key);
		const temp = `${target}.${process.pid}.tmp`;
		await writeFile(
			temp,
			`${JSON.stringify({ steering: [...queue.steering], followUp: [...queue.followUp] }, null, 2)}\n`,
		);
		await rename(temp, target);
	});
}

/** Remove the record (clear, archive, delete, or an empty `queue_update`). */
export function removeStoredQueue(writes: PendingWrites, dataDir: string, key: string): Promise<void> {
	return serialized(writes, dataDir, key, async () => {
		await rm(queueFile(dataDir, key), { force: true });
	});
}

/**
 * Wait for an in-flight write for this key. `queueFrames` reads the record right
 * after Pi's `queue_update`, so an unattached read must not race the write.
 */
export function settledQueueWrite(writes: PendingWrites, dataDir: string, key: string): Promise<void> {
	const current = writes.get(writeId(dataDir, key));
	return current ? current.catch(() => {}) : Promise.resolve();
}

function writeId(dataDir: string, key: string): string {
	// Namespaced so queue writes never share a chain with pending-ui re-asks.
	return `${dataDir}\u0000queue\u0000${safeKey(key)}`;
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

function texts(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string" && item.length > 0)
		: [];
}

function safeKey(value: string): string {
	const clean = value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
	return clean || "session";
}
