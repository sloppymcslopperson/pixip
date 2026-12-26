import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import type { PiBackend } from "../src/backend.ts";
import type { RpcChild, RpcChildOptions } from "../src/rpc.ts";
import { FIXTURE, cleanupRoots, fixtureRoot, hubFor, sessionFile, waitFor } from "./helpers/harness.ts";

after(async () => {
	await cleanupRoots();
});

describe("spawn backend seam", () => {
	it("creates the child through the injected backend with the RPC arguments", async () => {
		const paths = await fixtureRoot("pixip-backend-");
		const calls: RpcChildOptions[] = [];
		const backend: PiBackend = {
			create(options) {
				calls.push(options);
				const child = {
					command(command: { type?: string }) {
						return Promise.resolve(
							command.type === "get_state"
								? { sessionId: "01a1fb3f-aaaa-7664-b952-f6673a2c7a8c", sessionFile: "memory" }
								: {},
						);
					},
					async close() {},
					send() {},
				};
				return child as unknown as RpcChild;
			},
		};

		const hub = hubFor(paths, { backend });
		const created = await hub.create(paths.dir, "backend session");
		assert.equal(created.id, "01a1fb3f-aaaa-7664-b952-f6673a2c7a8c");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.command, FIXTURE);
		assert.deepEqual(calls[0]?.args.slice(0, 3), ["--mode", "rpc", "--session-dir"]);
		assert.deepEqual(calls[0]?.args.slice(-2), ["--name", "backend session"]);
		await hub.shutdown();
	});

	it("passes --session-dir when attaching by --session so new/fork/clone stay in the data dir", async () => {
		const paths = await fixtureRoot("pixip-backend-");
		const file = await sessionFile(paths, []);
		const calls: RpcChildOptions[] = [];
		const backend: PiBackend = {
			create(options) {
				calls.push(options);
				const child = {
					command(command: { type?: string }) {
						return Promise.resolve(command.type === "get_state" ? { sessionId: file.id, sessionFile: file.path } : {});
					},
					async close() {},
					send() {},
				};
				return child as unknown as RpcChild;
			},
		};

		const hub = hubFor(paths, { backend });
		await hub.attach(file.id);
		assert.deepEqual(calls[0]?.args, ["--mode", "rpc", "--session-dir", paths.sessionsDir, "--session", file.path]);
		await hub.shutdown();
	});

	it("gives the spawned child its own PIXIP session key and no inherited Pi identity", async () => {
		const paths = await fixtureRoot("pixip-backend-");
		const calls: RpcChildOptions[] = [];
		const backend: PiBackend = {
			create(options) {
				calls.push(options);
				const child = {
					command(command: { type?: string }) {
						return Promise.resolve(
							command.type === "get_state"
								? { sessionId: "01a1fb3f-bbbb-7664-b952-f6673a2c7a8c", sessionFile: "memory" }
								: {},
						);
					},
					async close() {},
					send() {},
				};
				return child as unknown as RpcChild;
			},
		};

		const hub = hubFor(paths, { backend });
		const created = await hub.create(paths.dir, "env session");
		const env = calls[0]?.env ?? {};
		assert.equal(env["PIXIP_SESSION_ID"], created.logicalId);
		assert.equal(env["PIXIP_INSIDE"], "1");
		assert.equal("PI_SESSION_ID" in env, false);
		assert.equal("PI_SESSION_FILE" in env, false);
		await hub.shutdown();
	});
});

interface ControlledSpawn {
	options: RpcChildOptions;
	resolveState: (state: Record<string, unknown>) => void;
	rejectState: (error: Error) => void;
	closed: boolean;
}

function controlledBackend(): { backend: PiBackend; entries: ControlledSpawn[] } {
	const entries: ControlledSpawn[] = [];
	const backend: PiBackend = {
		create(options) {
			let resolveCommand: ((value: unknown) => void) | undefined;
			let rejectCommand: ((error: Error) => void) | undefined;
			const entry: ControlledSpawn = {
				options,
				resolveState(state) {
					if (!resolveCommand) throw new Error("get_state was not sent yet");
					resolveCommand(state);
				},
				rejectState(error) {
					if (!rejectCommand) throw new Error("get_state was not sent yet");
					rejectCommand(error);
				},
				closed: false,
			};
			const child = {
				command(command: { type?: string }) {
					if (command.type === "get_state") {
						return new Promise((resolve, reject) => {
							resolveCommand = resolve;
							rejectCommand = reject;
						});
					}
					return Promise.resolve({});
				},
				close() {
					entry.closed = true;
					return Promise.resolve();
				},
				send() {},
			};
			entries.push(entry);
			return child as unknown as RpcChild;
		},
	};
	return { backend, entries };
}

describe("concurrent spawn tracking", () => {
	it("keeps overlapping spawns separate for tokens, early records and listing", async () => {
		const paths = await fixtureRoot("pixip-backend-concurrent-");
		const { backend, entries } = controlledBackend();
		const hub = hubFor(paths, { backend, pendingUiGraceMs: 1000, reaskReplyMs: 1000 });
		const first = hub.create(paths.dir, "first");
		await waitFor(() => entries.length === 1);
		const second = hub.create(paths.dir, "second");
		await waitFor(() => entries.length === 2);
		const token1 = String(entries[0]?.options.env?.["PIXIP_SESSION_TOKEN"] ?? "");
		const token2 = String(entries[1]?.options.env?.["PIXIP_SESSION_TOKEN"] ?? "");
		assert.notEqual(token1, token2);
		assert.equal(hub.extensionTokenStatus(token1), "live");
		assert.equal(hub.extensionTokenStatus(token2), "live");
		assert.deepEqual(await hub.list(), [], "pending spawn keys stay out of the session list");

		// An early record for the first child must reach that child while the second
		// spawn is still pending under its own key.
		const early = {
			type: "extension_ui_request",
			id: "early-select",
			method: "select",
			title: "Early",
			options: ["A", "B"],
		};
		entries[0]?.options.onRecord?.(JSON.stringify(early), early);

		const id1 = "01a1fb3f-1111-7664-b952-f6673a2c7a8c";
		const id2 = "02b2fc4f-2222-7664-b952-f6673a2c7a8d";
		entries[0]?.resolveState({
			sessionId: id1,
			sessionFile: "memory-1",
			sessionName: "one",
			messageCount: 0,
			isStreaming: false,
		});
		entries[1]?.resolveState({
			sessionId: id2,
			sessionFile: "memory-2",
			sessionName: "two",
			messageCount: 0,
			isStreaming: false,
		});
		const [one, two] = await Promise.all([first, second]);
		assert.equal(one.id, id1);
		assert.equal(two.id, id2);
		assert.equal(hub.extensionTokenStatus(token1), "live");
		assert.equal(hub.extensionTokenStatus(token2), "live");
		const listed = await hub.list();
		assert.equal(listed.find((session) => session.id === id1)?.awaitingUser, true);
		assert.notEqual(listed.find((session) => session.id === id2)?.awaitingUser, true);
		await hub.shutdown();
	});

	it("cleans up only the failing concurrent spawn on command error or missing id", async () => {
		for (const mode of ["command-error", "no-session-id"] as const) {
			const paths = await fixtureRoot(`pixip-backend-fail-${mode}-`);
			const { backend, entries } = controlledBackend();
			const hub = hubFor(paths, { backend });
			const failing = hub.create(paths.dir, "failing");
			failing.catch(() => {});
			await waitFor(() => entries.length === 1);
			const healthy = hub.create(paths.dir, "healthy");
			await waitFor(() => entries.length === 2);
			const failToken = String(entries[0]?.options.env?.["PIXIP_SESSION_TOKEN"] ?? "");
			const okToken = String(entries[1]?.options.env?.["PIXIP_SESSION_TOKEN"] ?? "");
			assert.equal(hub.extensionTokenStatus(failToken), "live");
			assert.equal(hub.extensionTokenStatus(okToken), "live");

			if (mode === "command-error") entries[0]?.rejectState(new Error("spawn command failed"));
			else entries[0]?.resolveState({});
			await assert.rejects(failing);
			assert.equal(hub.extensionTokenStatus(failToken), "gone");
			assert.equal(hub.extensionTokenStatus(okToken), "live", "the sibling pending spawn is still live");
			const id2 = "02b2fc4f-3333-7664-b952-f6673a2c7a8d";
			entries[1]?.resolveState({
				sessionId: id2,
				sessionFile: "memory-2",
				sessionName: "healthy",
				messageCount: 0,
				isStreaming: false,
			});
			const healthyInfo = await healthy;
			assert.equal(healthyInfo.id, id2);
			assert.equal(hub.extensionTokenStatus(okToken), "live");
			await hub.shutdown();
		}
	});
});
