import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import type { Hub } from "../src/hub.ts";
import { DAY_MS, STALE_RANGES } from "../src/client/staleArchive.js";
import { startServer, type RunningServer } from "../src/server.ts";
import {
	cleanupRoots,
	exists,
	fixtureRoot,
	hubFor as harnessHubFor,
	infoEntry,
	records,
	sessionFile,
	waitFor,
	type TestPaths,
} from "./helpers/harness.ts";

function hubFor(paths: TestPaths, env: Record<string, string> = {}, trashGraceMs?: number): Hub {
	return harnessHubFor(paths, { trashGraceMs }, env);
}

async function writeSession(paths: TestPaths, id: string, name: string, timestamp?: string): Promise<string> {
	const { path } = await sessionFile(paths, [infoEntry(name)], {
		id,
		cwd: paths.dir,
		...(timestamp ? { timestamp } : {}),
	});
	return path;
}

async function writeTimestamplessSession(paths: TestPaths, id: string, name: string): Promise<string> {
	const path = join(paths.sessionsDir, `2026-11-21T00-00-00-000Z_${id}.jsonl`);
	// An unparseable header timestamp becomes lastActivity 0 in the hub list,
	// the same missing-activity value the client sees for an undated session.
	const header = { type: "session", version: 3, id, cwd: paths.dir, timestamp: "not-a-date" };
	await writeFile(path, `${JSON.stringify(header)}\n${infoEntry(name)}\n`);
	return path;
}

/** Create a stopped session whose JSONL header is `ageMs` behind now. */
async function writeStoppedAged(
	paths: TestPaths,
	hub: Hub,
	name: string,
	ageMs: number,
): Promise<{ id: string; logicalId?: string }> {
	const created = await hub.create(paths.dir, name);
	await writeSession(paths, created.id, name, new Date(Date.now() - ageMs).toISOString());
	await hub.stop(created.id);
	return created;
}

after(async () => {
	await cleanupRoots();
});

describe("archive and trash", () => {
	it("archives a stopped session out of the active store and restores it", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = hubFor(paths);
		const created = await hub.create(paths.dir, "keep me");
		const file = await writeSession(paths, created.id, "keep me");
		await hub.stop(created.id);

		const archived = await hub.archive(created.id);
		assert.equal(archived.state, "stopped");
		assert.equal(
			(await hub.list()).some((session) => session.id === created.id),
			false,
		);
		assert.equal(await exists(file), false);

		const items = await hub.listArchived();
		assert.equal(items.length, 1);
		assert.equal(items[0]?.logicalId, created.logicalId);
		assert.equal(items[0]?.name, "keep me");

		const restored = await hub.restoreArchived(created.logicalId ?? created.id);
		assert.equal(restored.logicalId, created.logicalId);
		assert.equal(
			(await hub.list()).some((session) => session.logicalId === created.logicalId),
			true,
		);
		assert.equal(await exists(file), true);
		assert.deepEqual(await hub.listArchived(), []);
		await hub.shutdown();
	});

	it("deletes into trash, restores from the undo token and purges explicitly", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = hubFor(paths);
		const created = await hub.create(paths.dir, "delete me");
		const file = await writeSession(paths, created.id, "delete me");
		await hub.stop(created.id);

		const deleted = await hub.deleteSession(created.id);
		assert.equal(deleted.token, created.logicalId);
		assert.equal(
			(await hub.list()).some((session) => session.id === created.id),
			false,
		);
		assert.equal(await exists(file), false);
		const trash = await hub.listTrash();
		assert.equal(trash.length, 1);
		assert.ok((trash[0]?.expiresAt ?? 0) > Date.now());

		const restored = await hub.restoreTrash(deleted.token);
		assert.equal(
			(await hub.list()).some((session) => session.id === restored.id),
			true,
		);
		assert.equal(await exists(file), true);
		assert.deepEqual(await hub.listTrash(), []);

		const again = await hub.deleteSession(restored.id);
		await hub.purgeTrash(again.token);
		assert.deepEqual(await hub.listTrash(), []);
		await hub.shutdown();
	});

	it("auto-purges trash after the grace period", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = hubFor(paths, {}, 25);
		const created = await hub.create(paths.dir, "short lived");
		await writeSession(paths, created.id, "short lived");
		await hub.stop(created.id);
		await hub.deleteSession(created.id);
		await waitFor(async () => (await hub.listTrash()).length === 0);
		await hub.shutdown();
	});

	it("archives only stopped sessions and refuses a busy one", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = hubFor(paths);
		const first = await hub.create(paths.dir, "one");
		const second = await hub.create(paths.dir, "two");
		await writeSession(paths, first.id, "one");
		await writeSession(paths, second.id, "two");
		await hub.stop(first.id);
		await hub.stop(second.id);
		const live = await hub.create(paths.dir, "live");

		const result = await hub.archiveInactive();
		assert.equal(result.archived.length, 2);
		assert.deepEqual(result.failed, []);
		const listed = await hub.list();
		assert.equal(
			listed.some((session) => session.id === first.id),
			false,
		);
		assert.equal(
			listed.some((session) => session.id === second.id),
			false,
		);
		assert.equal(
			listed.some((session) => session.id === live.id),
			true,
		);
		await hub.shutdown();

		const busyPaths = await fixtureRoot("pixip-archive-");
		const busyHub = hubFor(busyPaths, { FAKE_PI_IS_STREAMING: "1" });
		const busy = await busyHub.create(busyPaths.dir, "busy");
		assert.equal(busy.state, "busy");
		await assert.rejects(busyHub.archive(busy.id), /busy/);
		await assert.rejects(busyHub.deleteSession(busy.id), /busy/);
		await busyHub.shutdown();
	});

	it("never bulk-archives a protected session, and keeps the flag across archive/restore", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = hubFor(paths);
		const keep = await hub.create(paths.dir, "keep");
		const gone = await hub.create(paths.dir, "gone");
		await writeSession(paths, keep.id, "keep");
		await writeSession(paths, gone.id, "gone");
		await hub.stop(keep.id);
		await hub.stop(gone.id);

		const protectedInfo = await hub.setProtected(keep.id, true);
		assert.equal(protectedInfo.protected, true);
		assert.equal((await hub.list()).find((session) => session.id === keep.id)?.protected, true);

		const bulk = await hub.archiveInactive([keep.id, gone.id]);
		assert.deepEqual(
			bulk.archived.map((session) => session.id),
			[gone.id],
		);
		const listed = await hub.list();
		assert.equal(
			listed.some((session) => session.id === keep.id),
			true,
		);
		assert.equal(
			listed.some((session) => session.id === gone.id),
			false,
		);

		// A manual archive is still explicit; the flag rides along and comes back.
		await hub.archive(keep.id);
		const archived = (await hub.listArchived()).find((session) => session.logicalId === keep.logicalId);
		assert.equal(archived?.protected, true);
		const restored = await hub.restoreArchived(keep.logicalId ?? keep.id);
		assert.equal(restored.protected, true);

		await hub.setProtected(restored.id, false);
		assert.equal((await hub.list()).find((session) => session.id === restored.id)?.protected, undefined);
		assert.equal((await hub.archiveInactive()).archived.length, 1);
		await hub.shutdown();
	});

	it("archives only the requested ids for a bulk call", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = hubFor(paths);
		const first = await hub.create(paths.dir, "one");
		const second = await hub.create(paths.dir, "two");
		await writeSession(paths, first.id, "one");
		await writeSession(paths, second.id, "two");
		await hub.stop(first.id);
		await hub.stop(second.id);

		const result = await hub.archiveInactive([first.id]);
		assert.equal(result.archived.length, 1);
		assert.equal(result.archived[0]?.id, first.id);
		assert.deepEqual(result.failed, []);
		const listed = await hub.list();
		assert.equal(
			listed.some((session) => session.id === first.id),
			false,
		);
		assert.equal(
			listed.some((session) => session.id === second.id),
			true,
		);
		await hub.shutdown();
	});
});

describe("archive stale age filter", () => {
	it("archives only sessions at or past each age threshold", async () => {
		for (const range of STALE_RANGES) {
			if (range.olderThanMs === null) continue;
			const threshold = range.olderThanMs;
			const paths = await fixtureRoot("pixip-archive-age-");
			const hub = hubFor(paths);
			const fresh = await writeStoppedAged(paths, hub, `fresh ${range.label}`, threshold - 60_000);
			const stale = await writeStoppedAged(paths, hub, `stale ${range.label}`, threshold + 60_000);
			const result = await hub.archiveInactive(undefined, threshold);
			assert.deepEqual(
				result.archived.map((session) => session.id),
				[stale.id],
				`${range.label} keeps a session just newer than the boundary`,
			);
			const listed = await hub.list();
			assert.equal(
				listed.some((session) => session.id === fresh.id),
				true,
			);
			assert.equal(
				listed.some((session) => session.id === stale.id),
				false,
			);
			await hub.shutdown();
		}
	});

	it("treats a missing header timestamp as stale for a finite range", async () => {
		const paths = await fixtureRoot("pixip-archive-age-");
		const hub = hubFor(paths);
		const created = await hub.create(paths.dir, "no timestamp");
		const missingId = created.id;
		await writeTimestamplessSession(paths, missingId, "no timestamp");
		await hub.stop(missingId);
		const fresh = await writeStoppedAged(paths, hub, "fresh", 60_000);

		const bounded = await hub.archiveInactive(undefined, 30 * DAY_MS);
		assert.deepEqual(
			bounded.archived.map((session) => session.id),
			[missingId],
		);
		assert.equal(
			(await hub.list()).some((session) => session.id === fresh.id),
			true,
		);
		await hub.shutdown();
	});

	it("keeps protected and active sessions out of a filtered archive", async () => {
		const paths = await fixtureRoot("pixip-archive-age-");
		const hub = hubFor(paths);
		const live = await hub.create(paths.dir, "live");
		const pinned = await writeStoppedAged(paths, hub, "pinned", 90 * DAY_MS);
		await hub.setProtected(pinned.id, true);
		const target = await writeStoppedAged(paths, hub, "target", 90 * DAY_MS);
		const fresh = await writeStoppedAged(paths, hub, "fresh", 60_000);

		const result = await hub.archiveInactive(undefined, DAY_MS);
		assert.deepEqual(
			result.archived.map((session) => session.id),
			[target.id],
		);
		const listed = await hub.list();
		for (const kept of [live.id, pinned.id, fresh.id]) {
			assert.equal(
				listed.some((session) => session.id === kept),
				true,
			);
		}
		await hub.shutdown();
	});

	it("protects a raw-JSONL indexless session and excludes it from every archive range", async () => {
		for (const range of STALE_RANGES) {
			const paths = await fixtureRoot("pixip-archive-protected-");
			const hub = hubFor(paths);
			const protectedRawId = "05a1fb3f-1111-7664-b952-f6673a2c7a8c";
			const otherRawId = "05a1fb3f-2222-7664-b952-f6673a2c7a8c";
			const timestamp = new Date(Date.now() - 40 * DAY_MS).toISOString();
			await sessionFile(paths, [infoEntry("protected raw")], {
				id: protectedRawId,
				cwd: paths.dir,
				timestamp,
			});

			// An indexless raw JSONL session has no persisted record yet; toggling
			// protection resolves the synthetic record and writes protected into it.
			const protectedInfo = await hub.setProtected(protectedRawId, true);
			assert.equal(protectedInfo.protected, true);
			assert.equal((await hub.list()).find((session) => session.id === protectedRawId)?.protected, true);
			const index = await records(paths);
			assert.equal(
				index.find((record) => record["piId"] === protectedRawId)?.["protected"],
				true,
				"protected flag is stored on the raw session's index record",
			);

			await sessionFile(paths, [infoEntry("other raw")], {
				id: otherRawId,
				cwd: paths.dir,
				timestamp,
			});
			const result =
				range.olderThanMs === null
					? await hub.archiveInactive()
					: await hub.archiveInactive(undefined, range.olderThanMs);
			assert.deepEqual(
				result.archived.map((session) => session.id),
				[otherRawId],
				`${range.label} archives the unprotected raw session only`,
			);
			const listed = await hub.list();
			assert.equal(
				listed.some((session) => session.id === protectedRawId),
				true,
				`${range.label} keeps the protected raw session`,
			);
			assert.equal(
				listed.some((session) => session.id === otherRawId),
				false,
			);
			await hub.shutdown();
		}
	});

	it("keeps the old all behavior when no threshold is given", async () => {
		const paths = await fixtureRoot("pixip-archive-age-");
		const hub = hubFor(paths);
		const fresh = await writeStoppedAged(paths, hub, "fresh", 1_000);
		const result = await hub.archiveInactive();
		assert.deepEqual(
			result.archived.map((session) => session.id),
			[fresh.id],
		);
		await assert.rejects(hub.archiveInactive(undefined, -1), /olderThanMs/);
		await hub.shutdown();
	});
});

describe("archive REST routes", () => {
	it("toggles bulk-archive protection over HTTP", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = hubFor(paths);
		let server: RunningServer | undefined;
		try {
			server = await startServer({
				host: "127.0.0.1",
				port: 0,
				hub,
				clientDir: paths.clientDir,
				log: () => {},
			});
			const base = server.url;
			const create = await hub.create(paths.dir, "pinned");
			await writeSession(paths, create.id, "pinned");
			await hub.stop(create.id);
			const protect = (value: boolean) =>
				fetch(new URL(`api/sessions/${create.id}/protect`, base), {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ protected: value }),
				});

			assert.equal((await protect(true)).status, 200);
			const listed = (await (await fetch(new URL("api/sessions", base))).json()) as Array<{
				id: string;
				protected?: boolean;
			}>;
			assert.equal(listed.find((session) => session.id === create.id)?.protected, true);

			const bulk = (await (await fetch(new URL("api/sessions/archive-inactive", base), { method: "POST" })).json()) as {
				archived: number;
			};
			assert.equal(bulk.archived, 0);

			assert.equal((await protect(false)).status, 200);
			const again = (await (
				await fetch(new URL("api/sessions/archive-inactive", base), { method: "POST" })
			).json()) as { archived: number };
			assert.equal(again.archived, 1);
		} finally {
			await server?.close();
			await hub.shutdown();
		}
	});

	it("serves archive, restore, delete, trash restore and bulk archive", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = hubFor(paths);
		let server: RunningServer | undefined;
		try {
			server = await startServer({
				host: "127.0.0.1",
				port: 0,
				hub,
				clientDir: paths.clientDir,
				log: () => {},
			});
			const base = server.url;
			const post = (path: string, method = "POST") => fetch(new URL(path, base), { method });
			const get = async (path: string) => (await fetch(new URL(path, base))).json();

			const one = await hub.create(paths.dir, "one");
			await writeSession(paths, one.id, "one");
			await hub.stop(one.id);
			assert.equal((await post(`api/sessions/${one.id}/archive`)).status, 200);
			assert.deepEqual(await get("api/sessions"), []);
			assert.equal(((await get("api/archived")) as unknown[]).length, 1);
			assert.equal((await post(`api/archived/${one.logicalId}/restore`)).status, 200);
			assert.equal(((await get("api/sessions")) as unknown[]).length, 1);

			const deletedResponse = await post(`api/sessions/${one.id}`, "DELETE");
			assert.equal(deletedResponse.status, 200);
			const deleted = (await deletedResponse.json()) as { undo: { token: string } };
			assert.equal(((await get("api/trash")) as unknown[]).length, 1);
			assert.equal((await post(`api/trash/${deleted.undo.token}/restore`)).status, 200);
			assert.equal(((await get("api/trash")) as unknown[]).length, 0);

			// Two stopped sessions for the bulk route; the restored one is stopped too.
			const two = await hub.create(paths.dir, "two");
			await writeSession(paths, two.id, "two");
			await hub.stop(two.id);
			const selective = (await (
				await fetch(new URL("api/sessions/archive-inactive", base), {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ ids: [two.id] }),
				})
			).json()) as { archived: number };
			assert.equal(selective.archived, 1);
			assert.equal(((await get("api/sessions")) as unknown[]).length, 1);
			const bulk = (await (await post("api/sessions/archive-inactive")).json()) as { archived: number };
			assert.equal(bulk.archived, 1);
			assert.equal(((await get("api/sessions")) as unknown[]).length, 0);
			assert.equal(((await get("api/archived")) as unknown[]).length, 2);
		} finally {
			await server?.close();
			await hub.shutdown();
		}
	});

	it("filters by olderThanMs and rejects invalid parameters", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = hubFor(paths);
		let server: RunningServer | undefined;
		try {
			server = await startServer({
				host: "127.0.0.1",
				port: 0,
				hub,
				clientDir: paths.clientDir,
				log: () => {},
			});
			const base = server.url;
			const fresh = await writeStoppedAged(paths, hub, "fresh", 60_000);
			const stale = await writeStoppedAged(paths, hub, "stale", 40 * DAY_MS);
			const endpoint = new URL("api/sessions/archive-inactive", base);
			const send = (body: string) =>
				fetch(endpoint, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body,
				});

			const invalid = [
				"{",
				"[]",
				JSON.stringify({ olderThanMs: "3600000" }),
				JSON.stringify({ olderThanMs: -1 }),
				JSON.stringify({ olderThanMs: null }),
				JSON.stringify({ olderThanMs: true }),
				JSON.stringify({ olderThanMs: {} }),
				JSON.stringify({ ids: "not-an-array" }),
				JSON.stringify({ ids: [1] }),
			];
			for (const body of invalid) {
				const response = await send(body);
				assert.equal(response.status, 400, `rejects ${body}`);
				const parsed = (await response.json()) as { error?: string };
				assert.equal(typeof parsed.error, "string");
			}
			assert.equal((await hub.list()).length, 2, "invalid requests archive nothing");

			const filtered = (await (await send(JSON.stringify({ olderThanMs: DAY_MS }))).json()) as { archived: number };
			assert.equal(filtered.archived, 1);
			const remaining = await hub.list();
			assert.deepEqual(
				remaining.map((session) => session.id),
				[fresh.id],
			);
			assert.equal(
				remaining.some((session) => session.id === stale.id),
				false,
			);

			const all = (await (await fetch(endpoint, { method: "POST" })).json()) as { archived: number };
			assert.equal(all.archived, 1, "a no-body request still archives the rest");
		} finally {
			await server?.close();
			await hub.shutdown();
		}
	});
});

describe("archive and logical identity", () => {
	const NEXT_ID = "01a1fb3f-bbbb-7664-b952-f6673a2c7a8c";
	const ARCHIVED_ID = "11111111-1111-4111-8111-111111111111";
	const FRESH_ID = "22222222-2222-4222-8222-222222222222";

	it("closes the child of the whole logical session before archiving a rekeyed id", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = harnessHubFor(paths, {}, { FAKE_PI_NEW_SESSION_ID_AFTER: NEXT_ID });
		const created = await hub.create(paths.dir, "rekey me");
		// `/new` rekeys the live child to a fresh Pi id; the index still lists the
		// old id as one this logical session ran as.
		const next = await hub.newSession(created.id);
		assert.equal(next.id, NEXT_ID);
		await writeSession(paths, next.id, "rekey me");

		// Archiving by the old Pi id must still find and close the running child.
		const archived = await hub.archive(created.id);
		assert.equal(archived.state, "stopped");
		assert.equal((hub as unknown as { live: Map<string, unknown> }).live.size, 0);
		assert.deepEqual(await hub.list(), []);
		const items = await hub.listArchived();
		assert.equal(items.length, 1);
		assert.equal(items[0]?.logicalId, created.logicalId);
		await hub.shutdown();
	});

	it("allocate a fresh logical id that no archived record holds", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const queue: string[] = [ARCHIVED_ID];
		const hub = harnessHubFor(paths, { newLogicalId: () => queue.shift() ?? randomUUID() });
		const created = await hub.create(paths.dir, "first");
		assert.equal(created.logicalId, ARCHIVED_ID);
		await writeSession(paths, created.id, "first");
		await hub.stop(created.id);
		await hub.archive(created.id);
		assert.equal((await hub.listArchived())[0]?.logicalId, ARCHIVED_ID);

		// The generator tries the archived id first; allocation must skip it.
		queue.push(ARCHIVED_ID, FRESH_ID);
		const second = await hub.create(paths.dir, "second");
		assert.equal(second.logicalId, FRESH_ID);
		assert.notEqual(second.logicalId, ARCHIVED_ID);
		assert.equal((await hub.listArchived())[0]?.logicalId, ARCHIVED_ID);
		await hub.shutdown();
	});

	it("restores a reused id in parallel under a fresh logical id", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const queue: string[] = [ARCHIVED_ID];
		const hub = harnessHubFor(paths, { newLogicalId: () => queue.shift() ?? randomUUID() });
		const created = await hub.create(paths.dir, "archived");
		await writeSession(paths, created.id, "archived");
		await hub.stop(created.id);
		await hub.archive(created.id);

		// A legacy active record that reused the id without sharing its history.
		await (hub as unknown as { putRecord: (record: Record<string, unknown>) => Promise<void> }).putRecord({
			logicalId: ARCHIVED_ID,
			piId: "legacy-pi-id",
			piIds: ["legacy-pi-id"],
			cwd: paths.dir,
			createdAt: new Date().toISOString(),
		});
		queue.push(FRESH_ID);
		const restored = await hub.restoreArchived(ARCHIVED_ID);
		assert.equal(restored.logicalId, FRESH_ID);
		const listed = await hub.list();
		const logicalIds = listed.map((session) => session.logicalId).filter((id): id is string => Boolean(id));
		assert.equal(new Set(logicalIds).size, logicalIds.length);
		assert.deepEqual(new Set(logicalIds), new Set([ARCHIVED_ID, FRESH_ID]));
		assert.deepEqual(await hub.listArchived(), []);
		await hub.shutdown();
	});

	it("refuses to restore when an active session continues the same history", async () => {
		const paths = await fixtureRoot("pixip-archive-");
		const hub = harnessHubFor(paths);
		const created = await hub.create(paths.dir, "same history");
		await writeSession(paths, created.id, "same history");
		await hub.stop(created.id);
		await hub.archive(created.id);

		await (hub as unknown as { putRecord: (record: Record<string, unknown>) => Promise<void> }).putRecord({
			logicalId: created.logicalId,
			piId: created.id,
			piIds: [created.id],
			cwd: paths.dir,
			createdAt: new Date().toISOString(),
		});
		await assert.rejects(hub.restoreArchived(created.logicalId ?? created.id), /continues the same history/);
		assert.equal((await hub.listArchived()).length, 1);
		await hub.shutdown();
	});
});
