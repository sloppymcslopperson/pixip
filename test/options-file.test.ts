import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

import { readDaemonState, stopDaemon } from "../src/daemon.ts";
import {
	OPTIONS_FILE,
	loadOptionsFile,
	optionsFileExample,
	optionsFilePath,
	parseOptionsFile,
	withOptionsFile,
} from "../src/optionsFile.ts";
import { FIXTURE, cleanupRoots, tempRoot } from "./helpers/harness.ts";

const CLI = fileURLToPath(new URL("../bin/pixip.ts", import.meta.url));

after(async () => {
	await cleanupRoots();
});

interface RunResult {
	code: number;
	stdout: string;
	stderr: string;
}

function cli(args: string[]): Promise<RunResult> {
	return new Promise((resolve) => {
		execFile(process.execPath, [CLI, ...args], { timeout: 60_000 }, (error, stdout, stderr) => {
			const exit = error ? (typeof error.code === "number" ? error.code : 1) : 0;
			resolve({ code: exit, stdout, stderr });
		});
	});
}

describe("options file parsing", () => {
	it("reads every supported key", () => {
		const values = parseOptionsFile(
			[
				'host = "127.0.0.1"',
				"port = 9000",
				"idle_ms = 1234",
				'title_model = "p/cheap"',
				'public_url = "https://pixip.example/"',
				"[pi]",
				'bin = "/opt/pi-bolt/pi"',
				'version = "1.6.0"',
				'pi_version = "1.10.0"',
				'sha256 = "abc"',
				"[pending_ui]",
				"timeout_ms = 111",
				"open_timeout_ms = 222",
				"more_time_ms = 333",
				"reask_reply_ms = 444",
			].join("\n"),
			"/x/pixip.toml",
		);
		assert.deepEqual(values, {
			host: "127.0.0.1",
			port: 9000,
			idleMs: 1234,
			titleModel: "p/cheap",
			publicUrl: "https://pixip.example",
			pi: { bin: "/opt/pi-bolt/pi", version: "1.6.0", piVersion: "1.10.0", sha256: "abc" },
			pendingUiTimeoutMs: 111,
			pendingUiOpenTimeoutMs: 222,
			pendingUiMoreTimeMs: 333,
			reaskReplyMs: 444,
		});
	});

	it("accepts an empty document as no overrides", () => {
		assert.deepEqual(parseOptionsFile("", "/x/pixip.toml"), {});
		assert.deepEqual(parseOptionsFile("[pending_ui]\n", "/x/pixip.toml"), {});
	});

	it("reports malformed TOML with the file path", () => {
		assert.throws(
			() => parseOptionsFile("host =", "/x/pixip.toml"),
			(error: Error) => {
				assert.match(error.message, /\/x\/pixip\.toml/);
				assert.match(error.message, /invalid TOML/);
				return true;
			},
		);
	});

	it("reports unknown keys with the file path", () => {
		assert.throws(() => parseOptionsFile("theme = 1", "/x/pixip.toml"), /pixip\.toml: unknown key "theme"/);
		assert.throws(
			() => parseOptionsFile("[pending_ui]\ntimeout = 1", "/x/pixip.toml"),
			/pixip\.toml: unknown key "pending_ui\.timeout"/,
		);
		assert.throws(() => parseOptionsFile("[commands]\n", "/x/pixip.toml"), /unknown key "commands"/);
		assert.throws(
			() => parseOptionsFile("[pi]\nautoupdate = true\n", "/x/pixip.toml"),
			/pixip\.toml: unknown key "pi\.autoupdate"/,
		);
	});

	it("rejects wrong value types and out-of-range numbers", () => {
		assert.throws(() => parseOptionsFile("host = 5", "/x/pixip.toml"), /"host" must be a string/);
		assert.throws(() => parseOptionsFile("port = 90000", "/x/pixip.toml"), /"port" must be at most 65535/);
		assert.throws(() => parseOptionsFile("port = 1.5", "/x/pixip.toml"), /"port" must be an integer/);
		assert.throws(() => parseOptionsFile("idle_ms = -1", "/x/pixip.toml"), /"idle_ms" must be 0 or more/);
		assert.throws(
			() => parseOptionsFile('[pending_ui]\ntimeout_ms = "5h"', "/x/pixip.toml"),
			/"pending_ui\.timeout_ms" must be a number/,
		);
		assert.throws(() => parseOptionsFile("[pi]\nversion = 6\n", "/x/pixip.toml"), /"pi\.version" must be a string/);
		assert.throws(() => parseOptionsFile("public_url = 5", "/x/pixip.toml"), /"public_url" must be a string/);
		assert.throws(
			() => parseOptionsFile('public_url = "ftp://pixip.example"', "/x/pixip.toml"),
			/"public_url": must use http:\/\/ or https:\/\//,
		);
		assert.throws(
			() => parseOptionsFile('public_url = "https://pixip.example/sub"', "/x/pixip.toml"),
			/"public_url": must be an origin without a path/,
		);
	});
});

describe("options file loading", () => {
	it("writes a commented example once when the file is missing", async () => {
		const dataDir = await tempRoot("pixip-options-");
		assert.deepEqual(loadOptionsFile(dataDir), {});
		const path = optionsFilePath(dataDir);
		assert.equal(await readFile(path, "utf8"), optionsFileExample());
		// The example is inert: it parses as an empty override set.
		assert.deepEqual(loadOptionsFile(dataDir), {});
		assert.equal(path, join(dataDir, OPTIONS_FILE));
	});

	it("does not overwrite an existing file (even a bad one)", async () => {
		const dataDir = await tempRoot("pixip-options-");
		const path = optionsFilePath(dataDir);
		await writeFile(path, "nope =\n");
		assert.throws(() => loadOptionsFile(dataDir), /invalid TOML/);
		assert.equal(await readFile(path, "utf8"), "nope =\n");
	});
});

describe("precedence", () => {
	it("layers file values over defaults and leaves absent keys alone", () => {
		const defaults = { host: "127.0.0.1", port: 8137, pendingUiTimeoutMs: 1_000 };
		assert.deepEqual(withOptionsFile(defaults, {}), defaults);
		assert.deepEqual(withOptionsFile(defaults, { port: 9000 }), { ...defaults, port: 9000 });
	});

	it("file values apply and a restart re-reads the file", async () => {
		const dataDir = await tempRoot("pixip-options-");
		const path = optionsFilePath(dataDir);
		await writeFile(path, `host = "localhost"\n[pi]\nbin = ${JSON.stringify(FIXTURE)}\n`);
		const started = await cli(["daemon", "--data-dir", dataDir, "--port", "0"]);
		assert.equal(started.code, 0, started.stderr);
		try {
			const first = await readDaemonState(dataDir);
			assert.equal(first?.host, "localhost", "file value is used when no flag is given");
			assert.ok(!first.args.includes("--host"), "file-derived values are not frozen into the state args");

			await writeFile(path, `host = "127.0.0.1"\n[pi]\nbin = ${JSON.stringify(FIXTURE)}\n`);
			const restarted = await cli(["restart", "--data-dir", dataDir]);
			assert.equal(restarted.code, 0, restarted.stderr);
			const second = await readDaemonState(dataDir);
			assert.equal(second?.host, "127.0.0.1", "restart picks up an edited options file");
		} finally {
			await stopDaemon(dataDir);
		}
	});

	it("CLI flags win over the file and stay in the state args", async () => {
		const dataDir = await tempRoot("pixip-options-");
		await writeFile(optionsFilePath(dataDir), `host = "localhost"\n[pi]\nbin = ${JSON.stringify(FIXTURE)}\n`);
		const started = await cli(["daemon", "--data-dir", dataDir, "--port", "0", "--host", "127.0.0.1"]);
		assert.equal(started.code, 0, started.stderr);
		try {
			const first = await readDaemonState(dataDir);
			assert.equal(first?.host, "127.0.0.1");
			assert.ok(first.args.includes("--host"), "explicit flags stay in the state args");
		} finally {
			await stopDaemon(dataDir);
		}
	});

	it("applies public_url from pixip.toml and lets --public-url override it", async () => {
		const dataDir = await tempRoot("pixip-options-public-url-");
		await writeFile(
			optionsFilePath(dataDir),
			`public_url = "https://file.example/"\n[pi]\nbin = ${JSON.stringify(FIXTURE)}\n`,
		);
		const started = await cli(["daemon", "--data-dir", dataDir, "--port", "0"]);
		assert.equal(started.code, 0, started.stderr);
		try {
			const first = await readDaemonState(dataDir);
			assert.ok(first);
			const info = (await (await fetch(new URL("api/info", first.url))).json()) as { publicUrl?: string };
			assert.equal(info.publicUrl, "https://file.example");
		} finally {
			await stopDaemon(dataDir);
		}

		const flagged = await cli([
			"daemon",
			"--data-dir",
			dataDir,
			"--port",
			"0",
			"--public-url",
			"https://flag.example/",
		]);
		assert.equal(flagged.code, 0, flagged.stderr);
		try {
			const second = await readDaemonState(dataDir);
			assert.ok(second);
			assert.ok(second.args.includes("--public-url"));
			assert.ok(second.args.includes("https://flag.example"));
			const info = (await (await fetch(new URL("api/info", second.url))).json()) as { publicUrl?: string };
			assert.equal(info.publicUrl, "https://flag.example");
		} finally {
			await stopDaemon(dataDir);
		}
	});

	it("rejects a malformed --public-url", async () => {
		const dataDir = await tempRoot("pixip-options-public-url-bad-");
		const result = await cli(["run", "--data-dir", dataDir, "--public-url", "ftp://pixip.example"]);
		assert.equal(result.code, 1);
		assert.match(result.stderr, /--public-url: must use http:\/\/ or https:\/\//);
	});

	it("fails the daemon start on a malformed file, naming the path", async () => {
		const dataDir = await tempRoot("pixip-options-");
		await writeFile(optionsFilePath(dataDir), "[pending_ui]\ntimeout_ms = \n");
		const result = await cli(["daemon", "--data-dir", dataDir, "--port", "0"]);
		assert.equal(result.code, 1);
		assert.match(result.stderr, /pixip\.toml/);
		assert.match(result.stderr, /invalid TOML/);
		assert.equal(await readDaemonState(dataDir), undefined);
	});

	it("fails the daemon start on an unknown key", async () => {
		const dataDir = await tempRoot("pixip-options-");
		await writeFile(optionsFilePath(dataDir), "[pending_ui]\ntimeout = 1\n");
		const result = await cli(["daemon", "--data-dir", dataDir, "--port", "0"]);
		assert.equal(result.code, 1);
		assert.match(result.stderr, /pixip\.toml: unknown key "pending_ui\.timeout"/);
	});
});
