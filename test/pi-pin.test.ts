import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

import { parsePiVersion, parseVersionOutput, probePiCommandVersion, probePiVersion } from "../src/backend.ts";
import { stopDaemon, fetchSessions, readLogTail, startDaemon, readDaemonState } from "../src/daemon.ts";
import { optionsFilePath } from "../src/optionsFile.ts";
import { PiPinMonitor, comparePiPin, sha256File } from "../src/piPin.ts";
import { FIXTURE, cleanupRoots, tempRoot, waitFor } from "./helpers/harness.ts";

const CLI = fileURLToPath(new URL("../bin/pixip.ts", import.meta.url));
const PI_BOLT_VERSION = "Pi-Bolt 1.6.0, Pi 1.10.0, linux-x64-baseline, JIT off";

function cli(
	args: string[],
	env: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		execFile(
			process.execPath,
			[CLI, ...args],
			{ env: { ...process.env, ...env }, timeout: 60_000 },
			(error, stdout, stderr) => {
				resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr });
			},
		);
	});
}

async function copyExecutable(dir: string, name = "pi-bolt"): Promise<string> {
	await mkdir(dir, { recursive: true });
	const target = join(dir, name);
	await copyFile(FIXTURE, target);
	await chmod(target, 0o755);
	return target;
}

after(async () => {
	await cleanupRoots();
});

describe("Pi version parsing and diagnostics", () => {
	it("reports the embedded Pi version and distribution for Pi-Bolt --version", () => {
		assert.deepEqual(parseVersionOutput(PI_BOLT_VERSION), {
			piVersion: "1.10.0",
			distribution: { name: "Pi-Bolt", version: "1.6.0" },
		});
		assert.equal(parsePiVersion(PI_BOLT_VERSION), "1.10.0");
	});

	it("keeps the old token behavior for stock Pi and host versions", () => {
		assert.deepEqual(parseVersionOutput("1.11.0\n"), { piVersion: "1.11.0" });
		assert.deepEqual(parseVersionOutput("fake-host"), { piVersion: "fake-host" });
		assert.equal(parsePiVersion(""), undefined);
	});

	it("resolves undefined instead of rejecting when the probe cannot run", async () => {
		const missing = join(await tempRoot("pixip-probe-missing-"), "no-such-pi");
		assert.equal(await probePiVersion({ command: missing }), undefined);
		assert.equal(await probePiCommandVersion({ command: missing }), undefined);
		assert.equal(await probePiVersion({ command: FIXTURE, env: { FAKE_PI_VERSION_FAIL: "1" } }), undefined);
		assert.equal(await probePiCommandVersion({ command: FIXTURE, env: { FAKE_PI_VERSION_FAIL: "1" } }), undefined);

		assert.equal(await probePiVersion({ command: FIXTURE, env: { FAKE_PI_VERSION: "1.10.0" } }), "1.10.0");
		assert.deepEqual(await probePiCommandVersion({ command: FIXTURE, env: { FAKE_PI_VERSION: PI_BOLT_VERSION } }), {
			piVersion: "1.10.0",
			distribution: { name: "Pi-Bolt", version: "1.6.0" },
		});
	});
});

describe("Pi binary pin monitor", () => {
	it("accepts a matching path, distribution version, Pi version and sha256", async () => {
		const dir = await tempRoot("pixip-pin-match-");
		const bin = await copyExecutable(dir);
		const logs: string[] = [];
		const monitor = new PiPinMonitor({
			pin: { bin, version: "1.6.0", piVersion: "1.10.0", sha256: await sha256File(bin) },
			env: { FAKE_PI_VERSION: PI_BOLT_VERSION },
			log: (line) => logs.push(line),
		});
		const snapshot = await monitor.start(bin);
		assert.deepEqual(logs, []);
		assert.equal(snapshot.version?.piVersion, "1.10.0");
		assert.equal(snapshot.version?.distribution?.version, "1.6.0");
	});

	it("warns clearly but continues on every configured mismatch", async () => {
		const dir = await tempRoot("pixip-pin-mismatch-");
		const bin = await copyExecutable(dir);
		const warnings = comparePiPin(
			{
				bin: FIXTURE,
				version: "9.9.9",
				piVersion: "1.11.0",
				sha256: "0".repeat(64),
			},
			{
				command: bin,
				version: parseVersionOutput(PI_BOLT_VERSION),
				sha256: await sha256File(bin),
			},
		);
		assert.equal(warnings.length, 4);
		assert.ok(warnings.some((line) => /configured bin .*spawns/.test(line)));
		assert.ok(warnings.some((line) => /expected distribution version 9\.9\.9, got Pi-Bolt 1\.6\.0/.test(line)));
		assert.ok(warnings.some((line) => /expected Pi version 1\.11\.0, got 1\.10\.0/.test(line)));
		assert.ok(warnings.some((line) => /expected sha256 0{64}/.test(line)));

		const logs: string[] = [];
		const monitor = new PiPinMonitor({
			pin: { bin, version: "9.9.9", piVersion: "1.11.0" },
			env: { FAKE_PI_VERSION: PI_BOLT_VERSION },
			log: (line) => logs.push(line),
		});
		await monitor.start(bin);
		assert.equal(logs.length, 2);
	});

	it("refuses a missing pinned binary", async () => {
		const dir = await tempRoot("pixip-pin-missing-");
		const monitor = new PiPinMonitor({
			pin: { bin: join(dir, "missing-pi") },
			log: () => {},
		});
		await assert.rejects(monitor.start(FIXTURE), /Pinned Pi executable not found/);
	});

	it("detects and warns once when the executable is replaced after startup", async () => {
		const dir = await tempRoot("pixip-pin-replace-");
		const bin = await copyExecutable(dir);
		const logs: string[] = [];
		const monitor = new PiPinMonitor({
			pin: { bin },
			log: (line) => logs.push(line),
		});
		await monitor.start(bin);
		assert.deepEqual(logs, []);
		await monitor.beforeSpawn(bin);
		assert.deepEqual(logs, []);

		const original = await readFile(bin, "utf8");
		await writeFile(bin, `${original}\n// replaced in place\n`);
		await monitor.beforeSpawn(bin);
		await monitor.beforeSpawn(bin);
		assert.equal(logs.length, 1);
		assert.match(logs[0] ?? "", /changed since daemon start.*pi-bolt update\/compile.*Restart the daemon/);
	});
});

describe("Pi pin daemon integration", () => {
	it("selects the system backend from [pi].bin, resolves relative paths and keeps auto-update off", async () => {
		const dir = await tempRoot("pixip-pin-daemon-");
		const bin = await copyExecutable(join(dir, "bin"));
		await writeFile(
			optionsFilePath(dir),
			[
				"[pi]",
				'bin = "bin/pi-bolt"',
				'version = "1.6.0"',
				'pi_version = "1.10.0"',
				`sha256 = "${await sha256File(bin)}"`,
				"",
			].join("\n"),
		);
		const spawnLog = join(dir, "spawns.jsonl");
		const state = await startDaemon({
			dataDir: dir,
			args: ["--host", "127.0.0.1", "--port", "0", "--data-dir", dir],
			env: { FAKE_PI_VERSION: PI_BOLT_VERSION, FAKE_PI_LOG: spawnLog },
		});
		try {
			const response = await fetch(new URL("api/sessions", state.url), {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ cwd: dir }),
			});
			assert.equal(response.status, 200, await response.text());
			await waitFor(async () => (await readFile(spawnLog, "utf8").catch(() => "")).includes('"type":"spawn"'));
			const records = (await readFile(spawnLog, "utf8"))
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as Record<string, unknown>);
			const spawned = records.find((record) => record["type"] === "spawn");
			assert.ok(spawned, "the child spawned");
			assert.equal(spawned["piboltNoAutoUpdate"], "1");

			await waitFor(async () => {
				const sessions = await fetchSessions(state.url);
				const backend = sessions[0]?.backend;
				return backend?.piVersion === "1.10.0" && backend?.distribution?.version === "1.6.0";
			});
			const logs = await readLogTail(dir, 50);
			assert.doesNotMatch(logs, /pi pin mismatch/);
		} finally {
			await stopDaemon(dir);
		}
	});

	it("warns but starts on configured version/hash mismatches", async () => {
		const dir = await tempRoot("pixip-pin-warn-");
		const bin = await copyExecutable(join(dir, "bin"));
		await writeFile(
			optionsFilePath(dir),
			[
				"[pi]",
				`bin = ${JSON.stringify(bin)}`,
				'version = "9.9.9"',
				'pi_version = "1.11.0"',
				`sha256 = "${"0".repeat(64)}"`,
				"",
			].join("\n"),
		);
		await startDaemon({
			dataDir: dir,
			args: ["--host", "127.0.0.1", "--port", "0", "--data-dir", dir],
			env: { FAKE_PI_VERSION: PI_BOLT_VERSION },
		});
		try {
			await waitFor(async () => {
				const logs = await readLogTail(dir, 100);
				return /expected distribution version 9\.9\.9/.test(logs) && /expected sha256 0{64}/.test(logs);
			});
		} finally {
			await stopDaemon(dir);
		}
	});

	it("refuses startup when the pinned bin is missing", async () => {
		const dir = await tempRoot("pixip-pin-missing-daemon-");
		await writeFile(optionsFilePath(dir), '[pi]\nbin = "missing-pi"\n');
		const result = await cli(["daemon", "--data-dir", dir, "--port", "0"]);
		assert.equal(result.code, 1, result.stderr);
		assert.match(result.stderr, /Pinned Pi executable not found/);
		assert.equal(await readDaemonState(dir), undefined);
	});
});
