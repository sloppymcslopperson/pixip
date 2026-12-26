import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import WebSocket from "ws";

import type { Hub, HubOptions } from "../src/hub.ts";
import { startServer, type RunningServer } from "../src/server.ts";
import {
	MAX_DISPLAY_PAYLOAD_BYTES,
	MAX_DISPLAY_SURFACES,
	displaySurfaceFile,
	readStoredDisplaySurfaces,
	writeStoredDisplaySurfaces,
} from "../src/displaySurfaces.ts";
import { cleanupRoots, exists, fixtureRoot, hubFor, spawns, waitFor, type TestPaths } from "./helpers/harness.ts";

interface Inbox {
	frames: Array<Record<string, unknown>>;
	send: (frame: Record<string, unknown>) => void;
	close: () => void;
}

async function connect(url: string, id: string): Promise<Inbox> {
	const ws = new WebSocket(`${url}ws?session=${encodeURIComponent(id)}`);
	const frames: Array<Record<string, unknown>> = [];
	ws.on("message", (raw) => {
		try {
			frames.push(JSON.parse(String(raw)) as Record<string, unknown>);
		} catch {
			// assertions fail on a malformed frame anyway
		}
	});
	await new Promise<void>((resolve, reject) => {
		ws.once("open", () => resolve());
		ws.once("error", reject);
	});
	return {
		frames,
		send: (frame) => ws.send(JSON.stringify(frame)),
		close: () => ws.close(),
	};
}

function framesOf(inbox: Inbox, t: string): Array<Record<string, unknown>> {
	return inbox.frames.filter((frame) => frame["t"] === t);
}

async function latestToken(paths: TestPaths): Promise<string> {
	const records = (await spawns(paths)).filter(
		(record) => record["type"] === "spawn" && typeof record["pixipSessionToken"] === "string",
	);
	const token = records.at(-1)?.["pixipSessionToken"];
	assert.equal(typeof token, "string");
	return token as string;
}

async function postUi(url: string, token: string, body: unknown): Promise<Response> {
	return await fetch(new URL("api/extension/ui", url), {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

async function show(url: string, token: string, surfaceId: string, payload: unknown): Promise<Response> {
	return await postUi(url, token, { method: "surface.show", surfaceId, payload });
}

async function update(url: string, token: string, surfaceId: string, payload: unknown): Promise<Response> {
	return await postUi(url, token, { method: "surface.update", surfaceId, payload });
}

async function remove(url: string, token: string, surfaceId: string): Promise<Response> {
	return await postUi(url, token, { method: "surface.delete", surfaceId });
}

async function boot(
	paths: TestPaths,
	env: Record<string, string> = {},
	extra: Partial<HubOptions> = {},
): Promise<{ hub: Hub; server: RunningServer; id: string; logicalId: string; url: string; token: string }> {
	const hub = hubFor(paths, { pendingUiGraceMs: 1000, reaskReplyMs: 1000, ...extra }, env);
	const server = await startServer({
		host: "127.0.0.1",
		port: 0,
		hub,
		clientDir: paths.clientDir,
		log: () => {},
	});
	const created = await hub.create(paths.dir);
	return {
		hub,
		server,
		id: created.id,
		logicalId: created.logicalId as string,
		url: server.url,
		token: await latestToken(paths),
	};
}

function a2ui(title: string, text = "hello") {
	return {
		title,
		mode: "a2ui",
		surfaceId: "ignored-by-hub",
		messages: [
			{
				version: "1.0",
				createSurface: {
					surfaceId: "s",
					catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
					components: [{ id: "root", component: "Text", text }],
				},
			},
		],
	};
}

after(async () => {
	await cleanupRoots();
});

describe("non-blocking display surfaces", () => {
	it("validates auth, body shape and limits, and show/update/delete round-trip immediately", async () => {
		const paths = await fixtureRoot("pixip-display-api-", { logName: "rpc.jsonl" });
		const { hub, server, id, url, token } = await boot(paths);
		const inbox = await connect(url, id);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "snapshot"));
			const endpoint = new URL("api/extension/ui", url);
			assert.equal((await fetch(endpoint, { method: "POST", body: "{}" })).status, 401);
			assert.equal((await postUi(url, "nope", { method: "surface.show", surfaceId: "a", payload: {} })).status, 401);
			const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
			assert.equal((await fetch(endpoint, { method: "POST", headers: auth, body: "{}" })).status, 400);
			assert.equal((await postUi(url, token, { method: "surface.show", payload: {} })).status, 400);
			assert.equal((await postUi(url, token, { method: "surface.show", surfaceId: "a" })).status, 400);
			assert.equal((await postUi(url, token, { method: "nope" })).status, 400);

			const oversized = await show(url, token, "huge", { blob: "x".repeat(MAX_DISPLAY_PAYLOAD_BYTES + 1) });
			assert.equal(oversized.status, 413);

			const first = await show(url, token, "alpha", a2ui("Alpha"));
			assert.equal(first.status, 200);
			assert.deepEqual(await first.json(), { ok: true, surfaceId: "alpha" });
			await waitFor(() => framesOf(inbox, "display_show").length === 1);
			const shown = framesOf(inbox, "display_show")[0] as Record<string, unknown>;
			assert.equal(shown["activeId"], "alpha");
			assert.deepEqual((shown["surface"] as Record<string, unknown>)["payload"], a2ui("Alpha"));

			const second = await show(url, token, "beta", a2ui("Beta"));
			assert.equal(second.status, 200);
			await waitFor(() => framesOf(inbox, "display_show").length === 2);
			assert.equal(framesOf(inbox, "display_show")[1]?.["activeId"], "beta");

			// Show with an existing id replaces it and activates it again.
			const replace = await show(url, token, "alpha", a2ui("Alpha v2"));
			assert.equal(replace.status, 200);
			await waitFor(() => framesOf(inbox, "display_show").length === 3);
			const replaced = framesOf(inbox, "display_show")[2] as Record<string, unknown>;
			assert.equal(replaced["activeId"], "alpha");
			assert.deepEqual((replaced["surface"] as Record<string, unknown>)["payload"], a2ui("Alpha v2"));

			// Update is full replacement; missing ids error, delete missing is idempotent.
			const updated = await update(url, token, "alpha", a2ui("Alpha v3"));
			assert.equal(updated.status, 200);
			await waitFor(() => framesOf(inbox, "display_show").length === 4);
			assert.deepEqual(
				((framesOf(inbox, "display_show")[3] as Record<string, unknown>)["surface"] as Record<string, unknown>)[
					"payload"
				],
				a2ui("Alpha v3"),
			);
			assert.equal((await update(url, token, "missing", a2ui("Nope"))).status, 404);
			assert.equal((await remove(url, token, "missing")).status, 200);

			const deleted = await remove(url, token, "alpha");
			assert.equal(deleted.status, 200);
			await waitFor(() => framesOf(inbox, "display_delete").length === 1);
			const deletion = framesOf(inbox, "display_delete")[0] as Record<string, unknown>;
			assert.equal(deletion["surfaceId"], "alpha");
			assert.equal(deletion["activeId"], "beta");

			// Delete active reveals the most recently remaining surface.
			assert.equal((await remove(url, token, "beta")).status, 200);
			await waitFor(() => framesOf(inbox, "display_delete").length === 2);
			assert.equal(framesOf(inbox, "display_delete")[1]?.["activeId"], null);

			for (let index = 0; index < MAX_DISPLAY_SURFACES; index += 1) {
				assert.equal((await show(url, token, `s${index}`, a2ui(`S${index}`))).status, 200);
			}
			assert.equal((await show(url, token, "one-too-many", a2ui("Over"))).status, 409);
			// Replacing an existing id at the cap is still allowed.
			assert.equal((await show(url, token, "s0", a2ui("S0 again"))).status, 200);
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("replays the cache on attach, persists across stop/restart, and clears on session end", async () => {
		const paths = await fixtureRoot("pixip-display-replay-", { logName: "rpc.jsonl" });
		const first = await boot(paths);
		const payloadA = a2ui("Alpha");
		const payloadB = a2ui("Beta");
		try {
			assert.equal((await show(first.url, first.token, "alpha", payloadA)).status, 200);
			assert.equal((await show(first.url, first.token, "beta", payloadB)).status, 200);
			const draft = { note: "kept" };
			await first.hub.displayDraft(first.id, "alpha", draft);
			await waitFor(async () => {
				const state = await readStoredDisplaySurfaces(paths.dataDir, first.logicalId);
				return state.surfaces.find((surface) => surface.surfaceId === "alpha")?.state !== undefined;
			});

			const inbox = await connect(first.url, first.id);
			try {
				await waitFor(() => framesOf(inbox, "display_reset").length === 1);
				const reset = framesOf(inbox, "display_reset")[0] as Record<string, unknown>;
				assert.equal(reset["activeId"], "beta");
				const surfaces = reset["surfaces"] as Array<Record<string, unknown>>;
				assert.deepEqual(
					surfaces.map((surface) => surface["surfaceId"]),
					["beta", "alpha"],
				);
				assert.deepEqual(surfaces.find((surface) => surface["surfaceId"] === "alpha")?.["state"], draft);

				// Switcher selection moves the chosen surface to MRU front.
				inbox.send({ t: "display_select", surfaceId: "alpha" });
				await waitFor(() => framesOf(inbox, "display_active").length === 1);
				assert.equal(framesOf(inbox, "display_active")[0]?.["surfaceId"], "alpha");

				// Draft state syncs and broadcasts to other tabs.
				inbox.send({ t: "display_draft", surfaceId: "beta", draft: { note: "from-browser" } });
				await waitFor(() => framesOf(inbox, "display_state").length === 1);
				assert.deepEqual(framesOf(inbox, "display_state")[0]?.["state"], { note: "from-browser" });
			} finally {
				inbox.close();
			}
		} finally {
			await first.server.close();
			await first.hub.shutdown();
		}

		// A fresh hub over the same data dir replays all live surfaces and state.
		const second = hubFor(paths, { pendingUiGraceMs: 1000, reaskReplyMs: 1000 });
		const server = await startServer({
			host: "127.0.0.1",
			port: 0,
			hub: second,
			clientDir: paths.clientDir,
			log: () => {},
		});
		const reconnected = await connect(server.url, first.logicalId);
		try {
			await waitFor(() => framesOf(reconnected, "display_reset").length === 1);
			const reset = framesOf(reconnected, "display_reset")[0] as Record<string, unknown>;
			assert.equal(reset["activeId"], "alpha");
			const surfaces = reset["surfaces"] as Array<Record<string, unknown>>;
			assert.deepEqual(
				surfaces.map((surface) => surface["surfaceId"]),
				["alpha", "beta"],
			);
			assert.deepEqual(surfaces.find((surface) => surface["surfaceId"] === "beta")?.["state"], {
				note: "from-browser",
			});
		} finally {
			reconnected.close();
		}

		// Archiving (leaving the active board) clears the persisted cache.
		try {
			await second.archive(first.logicalId);
			const state = await readStoredDisplaySurfaces(paths.dataDir, first.logicalId);
			assert.deepEqual(state, { surfaces: [], activeId: null });
			const exists = await import("node:fs/promises")
				.then(() => displaySurfaceFile(paths.dataDir, first.logicalId))
				.then((file) => import("node:fs/promises").then((fs) => fs.stat(file)))
				.then(
					() => true,
					() => false,
				);
			assert.equal(exists, false);
		} finally {
			await server.close();
			await second.shutdown();
		}
	});

	it("delivers display actions as a prompt when idle and a steer when busy", async () => {
		const paths = await fixtureRoot("pixip-display-action-", { logName: "rpc.jsonl" });
		const { hub, server, id, url, token } = await boot(paths, {
			FAKE_PI_ON_PROMPT: JSON.stringify([{ type: "agent_start" }]),
		});
		const inbox = await connect(url, id);
		try {
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "snapshot"));
			assert.equal((await show(url, token, "deploy", a2ui("Deploy"))).status, 200);
			await waitFor(() => framesOf(inbox, "display_show").length === 1);

			const action = {
				name: "approve",
				surfaceId: "deploy",
				sourceComponentId: "submit",
				context: { user: "Ada", choice: ["a"] },
			};
			// First action while idle starts a prompt; the fake child emits agent_start,
			// leaving the session busy for the next action.
			inbox.send({ t: "display_action", surfaceId: "deploy", value: JSON.stringify(action) });
			await waitFor(async () =>
				(await spawns(paths)).some(
					(record) =>
						record["type"] === "prompt" &&
						String(record["text"] ?? "").includes('A2UI action "approve" on surface "deploy"'),
				),
			);
			const idlePrompt = (await spawns(paths)).find(
				(record) =>
					record["type"] === "prompt" &&
					String(record["text"] ?? "").includes('A2UI action "approve" on surface "deploy"'),
			) as Record<string, unknown>;
			assert.equal(idlePrompt["streamingBehavior"], null);
			const text = String(idlePrompt["text"] ?? "");
			assert.match(text, /```json/);
			assert.match(text, /"user": "Ada"/);
			assert.match(text, /"choice": \[\n\s+"a"\n\s+\]/);
			// The surface stays live after the action.
			assert.equal(framesOf(inbox, "display_delete").length, 0);

			await waitFor(() => hub.liveState(id) === "busy");
			inbox.send({ t: "display_action", surfaceId: "deploy", value: JSON.stringify(action) });
			await waitFor(async () =>
				(await spawns(paths)).some(
					(record) =>
						record["type"] === "prompt" &&
						record["streamingBehavior"] === "steer" &&
						String(record["text"] ?? "").includes('A2UI action "approve" on surface "deploy"'),
				),
			);

			// An action for an unknown surface is refused and never reaches Pi.
			const before = (await spawns(paths)).filter((record) => record["type"] === "prompt").length;
			inbox.send({ t: "display_action", surfaceId: "missing", value: JSON.stringify(action) });
			await waitFor(() => inbox.frames.some((frame) => frame["t"] === "error"));
			assert.equal((await spawns(paths)).filter((record) => record["type"] === "prompt").length, before);
		} finally {
			inbox.close();
			await server.close();
			await hub.shutdown();
		}
	});

	it("clears the old logical-id cache when an import moves the session to a new key", async () => {
		const paths = await fixtureRoot("pixip-display-import-", { logName: "rpc.jsonl" });
		const { hub, server, id, logicalId, url, token } = await boot(paths);
		try {
			assert.equal((await show(url, token, "alpha", a2ui("Alpha"))).status, 200);
			await waitFor(async () => await exists(displaySurfaceFile(paths.dataDir, logicalId)));

			const IMPORTED_ID = "03c3fd5f-cccc-7664-b952-f6673a2c7a8e";
			const source = join(paths.dir, "foreign.jsonl");
			await writeFile(
				source,
				`${JSON.stringify({
					type: "session",
					version: 3,
					id: IMPORTED_ID,
					cwd: paths.dir,
					timestamp: "2026-11-21T00:00:00.000Z",
				})}
${JSON.stringify({ type: "message", id: "m1", parentId: null, message: { role: "user", content: "hi" } })}
`,
			);

			const result = await hub.importSession(id, source);
			assert.equal(result.cancelled, false);
			assert.notEqual(result.info.logicalId, logicalId);
			assert.equal(await exists(displaySurfaceFile(paths.dataDir, logicalId)), false);
			const newKey = result.info.logicalId as string;
			assert.equal(await exists(displaySurfaceFile(paths.dataDir, newKey)), false);
			assert.deepEqual(await readStoredDisplaySurfaces(paths.dataDir, newKey), { surfaces: [], activeId: null });

			// The new key owns subsequent surfaces.
			assert.equal((await show(url, token, "beta", a2ui("Beta"))).status, 200);
			await waitFor(async () => await exists(displaySurfaceFile(paths.dataDir, newKey)));
			const stored = await readStoredDisplaySurfaces(paths.dataDir, newKey);
			assert.deepEqual(
				stored.surfaces.map((surface) => surface.surfaceId),
				["beta"],
			);
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("preserves an existing logical record's display cache when importing into it", async () => {
		const paths = await fixtureRoot("pixip-display-import-existing-", { logName: "rpc.jsonl" });
		const IMPORTED_ID = "04d4ae6f-dddd-7664-b952-f6673a2c7a8f";
		const TARGET_LOGICAL = "existing-logical-record";
		await writeFile(
			paths.indexPath,
			`${JSON.stringify([
				{
					logicalId: TARGET_LOGICAL,
					piId: IMPORTED_ID,
					piIds: [IMPORTED_ID],
					cwd: paths.dir,
					createdAt: "2026-11-21T00:00:00.000Z",
				},
			])}
`,
		);
		const targetState = {
			surfaces: [
				{
					surfaceId: "kept",
					payload: a2ui("Kept"),
					updatedAt: "2026-11-21T00:00:00.000Z",
				},
			],
			activeId: "kept",
		};
		await writeStoredDisplaySurfaces(new Map(), paths.dataDir, TARGET_LOGICAL, targetState);

		const { hub, server, id, logicalId, url, token } = await boot(paths);
		try {
			assert.equal((await show(url, token, "old", a2ui("Old"))).status, 200);
			await waitFor(async () => await exists(displaySurfaceFile(paths.dataDir, logicalId)));

			const source = join(paths.dir, "foreign.jsonl");
			await writeFile(
				source,
				`${JSON.stringify({
					type: "session",
					version: 3,
					id: IMPORTED_ID,
					cwd: paths.dir,
					timestamp: "2026-11-21T00:00:00.000Z",
				})}
${JSON.stringify({ type: "message", id: "m1", parentId: null, message: { role: "user", content: "hi" } })}
`,
			);
			const result = await hub.importSession(id, source);
			assert.equal(result.cancelled, false);
			assert.equal(result.info.logicalId, TARGET_LOGICAL);
			assert.equal(await exists(displaySurfaceFile(paths.dataDir, logicalId)), false);
			assert.deepEqual(await readStoredDisplaySurfaces(paths.dataDir, TARGET_LOGICAL), targetState);
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});
});
