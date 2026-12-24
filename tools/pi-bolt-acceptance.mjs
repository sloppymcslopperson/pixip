#!/usr/bin/env node
/**
 * Live acceptance run for stock Pi-Bolt as the system Pi backend.
 *
 *   PIXIP_PI_BOLT=/path/to/pi-bolt/pi node tools/pi-bolt-acceptance.mjs
 *   node tools/pi-bolt-acceptance.mjs --bin /path/to/pi-bolt/pi
 *
 * Gated on an explicit binary path, so `npm run check` stays green without a
 * Pi-Bolt install. The run creates a scratch `--data-dir`, uses the real user
 * Pi agent/extension config, and never touches `~/.pi/agent/sessions`.
 *
 * It exercises new/attach/fork/clone/new-session/resume, auto-title + manual
 * rename, reload-respawn, crash recovery, shutdown, and v3 session loading,
 * then measures cold spawn-to-get_state and daemon create/attach times. Exits
 * non-zero on any failed check.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import WebSocket from "ws";

import { parseVersionOutput } from "../src/backend.ts";
import { readLogTail, runningDaemon, startDaemon, stopDaemon } from "../src/daemon.ts";
import { optionsFilePath } from "../src/optionsFile.ts";
import { sha256File } from "../src/piPin.ts";
import { spawnEnv } from "../src/spawnEnv.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "bin/pixip.ts");
const run = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function argValue(name) {
	const at = process.argv.indexOf(name);
	return at >= 0 ? process.argv[at + 1] : undefined;
}

const rawBin = argValue("--bin") ?? process.env["PIXIP_PI_BOLT"]?.trim();
if (!rawBin) {
	console.log("pi-bolt-acceptance: PIXIP_PI_BOLT is not set (or pass --bin <path>), skipping");
	process.exit(0);
}
const piBoltBin = resolve(rawBin);

function cleanEnv(extra = {}) {
	const env = { ...process.env };
	for (const key of [
		"PIXIP_INSIDE",
		"PIXIP_SESSION_ID",
		"PIXIP_SESSION_FILE",
		"PIXIP_PI",
		"PIXIP_PI_BOLT",
		"PIXIP_DATA_DIR",
		"PIXIP_DAEMON_URL",
		"PIXIP_INBOX_TOKEN",
	]) {
		delete env[key];
	}
	return { ...env, ...extra };
}

async function waitUntil(check, timeoutMs, label) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await check().catch(() => undefined);
		if (value) return value;
		if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
		await sleep(100);
	}
}

async function jsonFetch(url, path, init = {}) {
	const response = await fetch(new URL(path, url), {
		...init,
		headers: { "content-type": "application/json", ...(init.headers ?? {}) },
		signal: AbortSignal.timeout(init.timeoutMs ?? 90_000),
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path} -> ${response.status}: ${text}`);
	return text ? JSON.parse(text) : null;
}

class SessionSocket {
	constructor(ws) {
		this.ws = ws;
		this.frames = [];
		ws.on("message", (data) => {
			try {
				this.frames.push(JSON.parse(String(data)));
			} catch {
				// Ignore non-JSON frames (none are expected in this protocol).
			}
		});
	}

	static async open(url, sessionId) {
		const wsUrl = new URL("/ws", url);
		wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
		wsUrl.searchParams.set("session", sessionId);
		const ws = new WebSocket(wsUrl);
		const socket = new SessionSocket(ws);
		await new Promise((resolve, reject) => {
			ws.once("open", resolve);
			ws.once("error", reject);
			ws.once("close", () => reject(new Error("session socket closed before open")));
		});
		return socket;
	}

	async waitFrom(start, predicate, timeoutMs, label) {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			for (let index = start; index < this.frames.length; index += 1) {
				if (predicate(this.frames[index])) return this.frames[index];
			}
			if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
			await sleep(50);
		}
	}

	async wait(predicate, timeoutMs, label) {
		return this.waitFrom(0, predicate, timeoutMs, label);
	}

	send(frame) {
		this.ws.send(JSON.stringify(frame));
	}

	close() {
		try {
			this.ws.close();
		} catch {
			// already closed
		}
	}
}

function childPidsOf(parentPid) {
	return new Promise((resolvePids, reject) => {
		execFile("ps", ["-eo", "pid=,ppid=,args="], (error, stdout) => {
			if (error) return reject(error);
			const pids = [];
			for (const line of stdout.split("\n")) {
				const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
				if (!match) continue;
				if (Number(match[2]) !== parentPid) continue;
				if (match[3].includes("--mode rpc")) pids.push({ pid: Number(match[1]), args: match[3] });
			}
			resolvePids(pids);
		});
	});
}

function waitForSocketSnapshot(socket, label) {
	return socket.wait((frame) => frame.t === "snapshot", 45_000, label);
}

function waitForIdleSnapshot(socket, label) {
	return socket.wait((frame) => frame.t === "snapshot" && frame.session?.state === "idle", 45_000, label);
}

async function spawnToGetState(command, dataDir, sessionsDir, cwd, timeoutMs = 30_000) {
	const started = process.hrtime.bigint();
	const child = spawn(command, ["--mode", "rpc", "--session-dir", sessionsDir], {
		cwd,
		stdio: ["pipe", "pipe", "pipe"],
		env: spawnEnv({}, process.env, dataDir),
	});
	let stderr = "";
	child.stderr.on("data", (chunk) => {
		stderr += String(chunk);
	});
	const result = await new Promise((resolveResult, reject) => {
		let buffer = "";
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			child.kill("SIGKILL");
			reject(new Error(`get_state timed out for ${command}: ${stderr.slice(-500)}`));
		}, timeoutMs);
		const done = (value) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolveResult(value);
		};
		child.stdout.on("data", (chunk) => {
			buffer += String(chunk);
			for (let at = buffer.indexOf("\n"); at !== -1; at = buffer.indexOf("\n")) {
				const line = buffer.slice(0, at).replace(/\r$/, "");
				buffer = buffer.slice(at + 1);
				if (!line) continue;
				let record;
				try {
					record = JSON.parse(line);
				} catch {
					continue;
				}
				if (record.type === "response" && record.id === "accept-probe") {
					if (!record.success) return done({ error: record.error ?? "get_state failed" });
					done({ data: record.data, ms: Number(process.hrtime.bigint() - started) / 1e6 });
					return;
				}
			}
		});
		child.once("error", (error) => done({ error: error.message }));
		child.once("exit", (code) => {
			if (!settled) done({ error: `exited ${code} before get_state response: ${stderr.slice(-500)}` });
		});
		child.stdin.write(`${JSON.stringify({ type: "get_state", id: "accept-probe" })}\n`);
	});
	child.stdin.end();
	child.kill("SIGTERM");
	await sleep(20);
	if (result.error) throw new Error(`spawn-to-get_state failed for ${command}: ${result.error}`);
	return result;
}

function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
}

async function measureDirect(label, command, tempRoot, count = 3) {
	const dataDir = join(tempRoot, `measure-${label}`);
	const sessionsDir = join(dataDir, "sessions");
	const cwd = join(dataDir, "work");
	await mkdir(sessionsDir, { recursive: true });
	await mkdir(cwd, { recursive: true });
	const runs = [];
	for (let i = 0; i < count; i += 1) runs.push((await spawnToGetState(command, dataDir, sessionsDir, cwd)).ms);
	return { runs, median: median(runs) };
}

async function stopAllLive(url) {
	const sessions = await jsonFetch(url, "/api/sessions");
	for (const session of sessions) {
		if (session.state === "idle" || session.state === "busy" || session.state === "starting") {
			await fetch(new URL(`/api/sessions/${encodeURIComponent(session.id)}/stop`, url), { method: "POST" }).catch(
				() => {},
			);
		}
	}
	await waitUntil(
		async () => (await jsonFetch(url, "/api/sessions")).every((s) => s.state === "stopped" || s.state === "error"),
		30_000,
		"all sessions stopped",
	);
}

async function main() {
	const startedAt = Date.now();
	assert.ok((await stat(piBoltBin)).isFile(), `Pi-Bolt binary not found: ${piBoltBin}`);
	const versionText = (await run(piBoltBin, ["--version"], { env: cleanEnv(), timeout: 10_000 })).stdout.trim();
	const version = parseVersionOutput(versionText);
	assert.ok(version.piVersion, `could not parse Pi version from: ${versionText}`);
	assert.ok(version.distribution, `expected a Pi-Bolt distribution version from: ${versionText}`);

	const settingsPath = join(homedir(), ".pi/agent/settings.json");
	const settings = JSON.parse(await readFile(settingsPath, "utf8").catch(() => "{}"));
	const configuredPackages = Array.isArray(settings.packages) ? settings.packages : [];
	const extensionCheck = {
		settingsPath,
		configuredPackages,
		hasLlama: configuredPackages.some((entry) => String(entry).toLowerCase().includes("llama")),
		hasMcp: configuredPackages.some((entry) => String(entry).toLowerCase().includes("mcp")),
	};

	const tempRoot = await mkdtemp(join(tmpdir(), "pixip-pi-bolt-accept-"));
	const keep = process.env["KEEP_ACCEPTANCE_TMP"] === "1";
	const checks = [];
	const check = async (name, fn) => {
		const at = Date.now();
		const value = await fn();
		checks.push({ name, ok: true, ms: Date.now() - at });
		console.log(`ok - ${name} (${Date.now() - at} ms)`);
		return value;
	};

	let daemonState;
	let url;
	try {
		const dataDir = join(tempRoot, "daemon");
		const sessionsDir = join(dataDir, "sessions");
		const workDir = join(tempRoot, "work");
		await mkdir(sessionsDir, { recursive: true });
		await mkdir(workDir, { recursive: true });

		// A synthetic v3 session file lets us prove Pi-Bolt 1.10 loads Pi 1.11's
		// v3 JSONL format through the real daemon without touching user sessions.
		const v3Id = "01a1fb3f-aaaa-7664-b952-f6673a2c7a8c";
		const v3File = join(sessionsDir, `2026-11-21T00-00-00-000Z_${v3Id}.jsonl`);
		await writeFile(
			v3File,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: v3Id,
					cwd: workDir,
					timestamp: "2026-11-21T00:00:00.000Z",
				}),
				JSON.stringify({
					type: "message",
					id: "v3m1",
					parentId: null,
					timestamp: "2026-11-21T00:00:01.000Z",
					message: {
						role: "user",
						content: [{ type: "text", text: "v3 compatibility probe" }],
						timestamp: 1763683201000,
					},
				}),
			].join("\n") + "\n",
		);

		const sha256 = await sha256File(piBoltBin);
		await writeFile(
			optionsFilePath(dataDir),
			[
				"[pi]",
				`bin = ${JSON.stringify(piBoltBin)}`,
				`version = ${JSON.stringify(version.distribution.version)}`,
				`pi_version = ${JSON.stringify(version.piVersion)}`,
				`sha256 = "${sha256}"`,
				"",
			].join("\n"),
		);
		daemonState = await startDaemon({
			dataDir,
			args: ["--host", "127.0.0.1", "--port", "0", "--data-dir", dataDir],
			env: cleanEnv(),
		});
		url = daemonState.url;

		await check("daemon starts with pinned Pi-Bolt and no pin warnings", async () => {
			const logs = await readLogTail(dataDir, 100);
			assert.doesNotMatch(logs, /pi pin mismatch/);
			assert.match(logs, /listening on/);
		});

		let session;
		const createTimes = [];
		await check("new session uses Pi-Bolt and reports distribution/Pi versions", async () => {
			const before = Date.now();
			session = await jsonFetch(url, "/api/sessions", {
				method: "POST",
				body: JSON.stringify({ cwd: workDir, name: "acceptance-root" }),
			});
			createTimes.push(Date.now() - before);
			assert.equal(session.backend?.kind, "rpc");
			assert.equal(resolve(session.backend?.command ?? ""), piBoltBin);
			assert.deepEqual(session.backend?.capabilities, ["rpc-v1", "print-titles"]);
			const live = await waitUntil(
				async () => {
					const list = await jsonFetch(url, "/api/sessions");
					const found = list.find((entry) => entry.logicalId === session.logicalId);
					return found?.backend?.piVersion ? found : undefined;
				},
				20_000,
				"version probe",
			);
			assert.equal(live.backend.piVersion, version.piVersion);
			assert.equal(live.backend.distribution?.name, "Pi-Bolt");
			assert.equal(live.backend.distribution?.version, version.distribution.version);
			assert.equal(live.backend.versionSource, "probe");
			return live;
		});
		const logicalId = session.logicalId;

		let socket;
		await check("attach path sends snapshot over the real session socket", async () => {
			socket = await SessionSocket.open(url, session.id);
			const snapshot = await waitForSocketSnapshot(socket, "initial attach snapshot");
			assert.equal(snapshot.session.id, session.id);
			assert.equal(snapshot.session.backend?.piVersion, version.piVersion);
		});

		await check("prompt, auto title, manual rename and v3 session file under --data-dir", async () => {
			const start = socket.frames.length;
			socket.send({
				t: "prompt",
				text: "Reply with exactly OK and nothing else.",
				requestId: "accept-prompt-1",
			});
			await socket.waitFrom(
				start,
				(frame) => frame.t === "event" && (frame.ev?.type === "agent_settled" || frame.ev?.type === "agent_end"),
				90_000,
				"agent settle after prompt",
			);
			const named = await waitUntil(
				async () => {
					const list = await jsonFetch(url, "/api/sessions");
					const found = list.find((entry) => entry.logicalId === logicalId);
					return found?.name ? found : undefined;
				},
				30_000,
				"automatic session title",
			);
			assert.ok(named.name);
			const afterPrompt = await waitUntil(
				async () => {
					const list = await jsonFetch(url, "/api/sessions");
					const found = list.find((entry) => entry.logicalId === logicalId);
					return found?.state === "idle" ? found : undefined;
				},
				30_000,
				"idle after prompt",
			);
			const file = afterPrompt.sessionFile;
			assert.ok(file?.startsWith(sessionsDir), `session file outside data dir: ${file}`);
			const header = JSON.parse((await readFile(file, "utf8")).split("\n")[0]);
			assert.equal(header.version, 3);
			const renameStart = socket.frames.length;
			socket.send({ t: "set_session_name", name: "Acceptance manual rename" });
			await socket.waitFrom(
				renameStart,
				(frame) =>
					(frame.t === "status" && frame.session?.name === "Acceptance manual rename") ||
					(frame.t === "sessions" &&
						frame.sessions?.some(
							(entry) => entry.logicalId === logicalId && entry.name === "Acceptance manual rename",
						)),
				10_000,
				"manual rename",
			);
		});

		await check("fork, clone and /new re-key the live session", async () => {
			const list = await jsonFetch(url, "/api/sessions");
			const original = list.find((entry) => entry.logicalId === logicalId);

			const cloneStart = socket.frames.length;
			socket.send({ t: "clone" });
			const clone = await socket.waitFrom(
				cloneStart,
				(frame) => frame.t === "clone" || frame.t === "error",
				30_000,
				"clone result",
			);
			assert.equal(clone.t, "clone", JSON.stringify(clone));
			assert.equal(clone.cancelled, false);
			const afterClone = await waitUntil(
				async () => {
					const all = await jsonFetch(url, "/api/sessions");
					const found = all.find((entry) => entry.logicalId === logicalId);
					return found && found.id !== original.id ? found : undefined;
				},
				30_000,
				"clone rekey",
			);

			const lines = (await readFile(afterClone.sessionFile, "utf8"))
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line));
			const userEntry = lines.find(
				(entry) => entry.type === "message" && entry.message?.role === "user" && typeof entry.id === "string",
			);
			assert.ok(userEntry, "found a user entry to fork from");
			const forkStart = socket.frames.length;
			socket.send({ t: "fork", entryId: userEntry.id });
			const fork = await socket.waitFrom(
				forkStart,
				(frame) => frame.t === "fork" || frame.t === "error",
				30_000,
				"fork result",
			);
			assert.equal(fork.t, "fork", JSON.stringify(fork));
			assert.equal(fork.cancelled, false);
			const afterFork = await waitUntil(
				async () => {
					const all = await jsonFetch(url, "/api/sessions");
					const found = all.find((entry) => entry.logicalId === logicalId);
					return found && found.id !== afterClone.id ? found : undefined;
				},
				30_000,
				"fork rekey",
			);

			const newStart = socket.frames.length;
			socket.send({ t: "new_session" });
			await socket.waitFrom(
				newStart,
				(frame) => frame.t === "opened" && frame.rekey === true,
				30_000,
				"new_session rekey",
			);
			const afterNew = await waitUntil(
				async () => {
					const all = await jsonFetch(url, "/api/sessions");
					const found = all.find((entry) => entry.logicalId === logicalId);
					return found && found.id !== afterFork.id ? found : undefined;
				},
				30_000,
				"new session id",
			);
			assert.equal(afterNew.messageCount ?? 0, 0);
		});

		const piBoltReattachMs = await check("stop, resume/reattach and title/name persistence", async () => {
			const renameStart = socket.frames.length;
			socket.send({ t: "set_session_name", name: "Acceptance resume name" });
			await socket.waitFrom(
				renameStart,
				(frame) =>
					(frame.t === "status" && frame.session?.name === "Acceptance resume name") ||
					(frame.t === "sessions" &&
						frame.sessions?.some((entry) => entry.logicalId === logicalId && entry.name === "Acceptance resume name")),
				10_000,
				"rename before stop",
			);
			socket.close();
			const list = await jsonFetch(url, "/api/sessions");
			const current = list.find((entry) => entry.logicalId === logicalId);
			await jsonFetch(url, `/api/sessions/${encodeURIComponent(current.id)}/stop`, { method: "POST" });
			await waitUntil(
				async () => {
					const all = await jsonFetch(url, "/api/sessions");
					const found = all.find((entry) => entry.logicalId === logicalId);
					return found?.state === "stopped" ? found : undefined;
				},
				20_000,
				"session stopped",
			);
			const resumeStart = Date.now();
			socket = await SessionSocket.open(url, logicalId);
			const snapshot = await waitForSocketSnapshot(socket, "resume snapshot");
			const resumeMs = Date.now() - resumeStart;
			assert.equal(snapshot.session.logicalId, logicalId);
			assert.equal(snapshot.session.name, "Acceptance resume name");
			return resumeMs;
		});

		await check("v3 session created by Pi 1.11 loads under Pi-Bolt", async () => {
			const list = await jsonFetch(url, "/api/sessions");
			assert.ok(
				list.some((entry) => entry.id === v3Id),
				"v3 session is listed from disk",
			);
			const v3Socket = await SessionSocket.open(url, v3Id);
			try {
				const snapshot = await waitForSocketSnapshot(v3Socket, "v3 attach snapshot");
				const hasProbe = snapshot.entries.some((entry) => JSON.stringify(entry).includes("v3 compatibility probe"));
				assert.equal(hasProbe, true, "v3 entries loaded");
			} finally {
				v3Socket.close();
			}
		});

		await check("reload respawns the no-reload Pi-Bolt child from JSONL", async () => {
			const list = await jsonFetch(url, "/api/sessions");
			for (const entry of list) {
				if (entry.state === "busy" || entry.state === "starting") {
					await waitUntil(
						async () => {
							const all = await jsonFetch(url, "/api/sessions");
							return all.find((s) => s.id === entry.id)?.state === "idle";
						},
						30_000,
						"session idle before reload",
					);
				}
			}
			await jsonFetch(url, "/api/refresh", { method: "POST" });
			const result = await run(process.execPath, [CLI, "reload", "--data-dir", dataDir], {
				env: cleanEnv(),
				timeout: 40_000,
			});
			assert.match(result.stdout, /reloaded assets/);
			const report = JSON.parse(await readFile(join(dataDir, "pixip.reload.json"), "utf8"));
			assert.equal(report.ok, true, JSON.stringify(report));
			assert.ok(report.children.length > 0, "reload reported children");
			for (const child of report.children) {
				assert.equal(child.ok, true, JSON.stringify(child));
			}
		});

		await check("crash recovery respawns after killing the Pi-Bolt child", async () => {
			// Leave one live child so the process lookup is unambiguous.
			socket.close();
			await stopAllLive(url);
			const list = await jsonFetch(url, "/api/sessions");
			const target = list.find((entry) => entry.id === v3Id && entry.sessionFile);
			assert.ok(target, `saved v3 session to recover (saw ${list.map((e) => e.id).join(", ")})`);
			socket = await SessionSocket.open(url, target.id);
			const snapshot = await waitForIdleSnapshot(socket, "pre-crash attach");
			const activeId = snapshot.session.id;
			const before = await childPidsOf(daemonState.pid);
			assert.equal(before.length, 1, `one Pi-Bolt child before crash: ${JSON.stringify(before)}`);
			const oldPid = before[0].pid;
			process.kill(oldPid, "SIGKILL");
			const recovered = await waitUntil(
				async () => {
					const all = await jsonFetch(url, "/api/sessions");
					const found = all.find((entry) => entry.id === activeId || entry.logicalId === target.logicalId);
					if (!found || found.state !== "idle") return undefined;
					const children = await childPidsOf(daemonState.pid);
					if (!children.some((child) => child.pid !== oldPid)) return undefined;
					return found;
				},
				20_000,
				"automatic crash recovery",
			);
			assert.equal(recovered.state, "idle");
			const logs = await readLogTail(dataDir, 100);
			assert.match(logs, /attached|recover/i);
		});

		await check("clean shutdown and child cleanup", async () => {
			socket?.close();
			await stopDaemon(dataDir);
			assert.equal(await runningDaemon(dataDir), undefined);
			const after = await childPidsOf(daemonState.pid).catch(() => []);
			assert.equal(after.length, 0, "no Pi-Bolt children left after shutdown");
			daemonState = undefined;
		});

		const piBoltSpawn = await check("measure Pi-Bolt spawn-to-get_state", async () => {
			return measureDirect("pi-bolt", piBoltBin, tempRoot, 3);
		});
		console.log("\nPi-Bolt acceptance summary");
		console.log(
			JSON.stringify(
				{
					binary: piBoltBin,
					versionText,
					parsedVersion: version,
					extensionCheck,
					checks,
					measurements: {
						piBoltSpawnToGetStateMs: piBoltSpawn,
						piBoltDaemonCreateMs: createTimes,
						piBoltDaemonReattachMs: piBoltReattachMs,
					},
					elapsedMs: Date.now() - startedAt,
				},
				null,
				2,
			),
		);
	} finally {
		if (daemonState) await stopDaemon(daemonState.dataDir).catch(() => {});
		if (!keep) await rm(tempRoot, { recursive: true, force: true });
		else console.log(`kept scratch dir: ${tempRoot}`);
	}
}

main().catch((error) => {
	console.error(`pi-bolt-acceptance failed: ${error?.stack ?? error}`);
	process.exitCode = 1;
});
