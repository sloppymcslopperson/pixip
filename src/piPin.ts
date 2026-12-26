/**
 * Optional pinning and replacement guard for a configured system Pi binary.
 *
 * The user configures `[pi]` in `<data-dir>/pixip.toml` with a path and any of
 * the distribution version, embedded Pi version, and SHA-256 they expect. A
 * missing/non-executable binary is fatal; a mismatch is a clear warning so an
 * experimental Pi-Bolt upgrade never looks like an unexplained behavior change.
 *
 * Once started, the monitor remembers the binary's mtime/size (and hash when
 * pinned). If `pi-bolt update` or `pi-bolt compile` replaces the executable
 * while the daemon is running, the next child spawn logs a clear warning to
 * restart the daemon deliberately instead of silently changing runtimes.
 */
import { createHash } from "node:crypto";
import { createReadStream, accessSync, constants, statSync } from "node:fs";
import { resolve } from "node:path";

import { probePiCommandVersion, type PiVersionInfo } from "./backend.ts";

export interface PiPinConfig {
	/** Expected executable path (relative paths are resolved against the data dir). */
	bin?: string;
	/** Expected distribution version, e.g. Pi-Bolt 1.6.0. */
	version?: string;
	/** Expected embedded Pi version, e.g. Pi 1.10.0. */
	piVersion?: string;
	/** Expected lowercase hex SHA-256 of the executable. */
	sha256?: string;
}

export interface PiPinOptions {
	pin: PiPinConfig;
	dataDir?: string;
	env?: Record<string, string | undefined>;
	timeoutMs?: number;
	log: (message: string) => void;
}

export interface PiBinarySnapshot {
	command: string;
	mtimeMs: number;
	size: number;
	sha256?: string;
	version?: PiVersionInfo;
}

/** Fail startup clearly when a configured executable is missing or not runnable. */
export function assertExecutable(path: string, label = "Pi executable"): void {
	let stat;
	try {
		stat = statSync(path);
	} catch {
		throw new Error(`${label} not found: ${path}`);
	}
	if (!stat.isFile()) throw new Error(`${label} is not a file: ${path}`);
	try {
		accessSync(path, constants.X_OK);
	} catch {
		throw new Error(`${label} is not executable: ${path}`);
	}
}

export function sha256File(path: string): Promise<string> {
	return new Promise((resolveHash, reject) => {
		const hash = createHash("sha256");
		const stream = createReadStream(path);
		stream.on("data", (chunk) => hash.update(chunk));
		stream.on("error", reject);
		stream.on("end", () => resolveHash(hash.digest("hex")));
	});
}

function normalizeSha(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/^sha256:/, "");
}

/** Compare the configured expectation with what the binary actually reports. */
export function comparePiPin(
	pin: PiPinConfig,
	actual: { command: string; version?: PiVersionInfo; sha256?: string },
	dataDir?: string,
): string[] {
	const warnings: string[] = [];
	const expectedBin = pin.bin ? resolve(dataDir ?? process.cwd(), pin.bin) : undefined;
	const actualBin = resolve(actual.command);
	if (expectedBin && expectedBin !== actualBin) {
		warnings.push(`pi pin mismatch: configured bin ${expectedBin} but the daemon spawns ${actualBin}; continuing`);
	}
	if (pin.version && actual.version?.distribution?.version !== pin.version) {
		const got = actual.version?.distribution
			? `${actual.version.distribution.name} ${actual.version.distribution.version}`
			: "no distribution version";
		warnings.push(`pi pin mismatch: expected distribution version ${pin.version}, got ${got}; continuing`);
	}
	if (pin.piVersion && actual.version?.piVersion !== pin.piVersion) {
		const got = actual.version?.piVersion ?? "unknown";
		warnings.push(`pi pin mismatch: expected Pi version ${pin.piVersion}, got ${got}; continuing`);
	}
	if (pin.sha256) {
		const expected = normalizeSha(pin.sha256);
		const got = actual.sha256 ? normalizeSha(actual.sha256) : "unknown";
		if (expected !== got) {
			warnings.push(`pi pin mismatch: expected sha256 ${expected}, got ${got}; continuing`);
		}
	}
	return warnings;
}

export class PiPinMonitor {
	private readonly pin: PiPinConfig;
	private readonly dataDir?: string;
	private readonly env?: Record<string, string | undefined>;
	private readonly timeoutMs?: number;
	private readonly log: (message: string) => void;
	private snapshot?: PiBinarySnapshot;
	private readonly warnedFingerprints = new Set<string>();

	constructor(options: PiPinOptions) {
		this.pin = options.pin;
		this.dataDir = options.dataDir;
		this.env = options.env;
		this.timeoutMs = options.timeoutMs;
		this.log = options.log;
	}

	/** Validate the configured paths and log every pin/version/hash mismatch. */
	async start(command: string): Promise<PiBinarySnapshot> {
		if (this.pin.bin) {
			const expectedBin = resolve(this.dataDir ?? process.cwd(), this.pin.bin);
			assertExecutable(expectedBin, "Pinned Pi executable");
		}
		assertExecutable(command, "System Pi executable");
		const stat = statSync(command);
		const wantsVersion = Boolean(this.pin.version || this.pin.piVersion);
		let version: PiVersionInfo | undefined;
		if (wantsVersion) {
			try {
				version = await probePiCommandVersion({
					command,
					env: this.env,
					dataDir: this.dataDir,
					timeoutMs: this.timeoutMs ?? 2000,
				});
			} catch (error) {
				this.log(`pi pin warning: version probe failed for ${command}: ${(error as Error).message}`);
			}
		}
		const sha256 = this.pin.sha256 ? await sha256File(command) : undefined;
		const snapshot: PiBinarySnapshot = {
			command: resolve(command),
			mtimeMs: stat.mtimeMs,
			size: stat.size,
			...(sha256 ? { sha256 } : {}),
			...(version ? { version } : {}),
		};
		this.snapshot = snapshot;
		for (const warning of comparePiPin(this.pin, { command, version, sha256 }, this.dataDir)) {
			this.log(warning);
		}
		return snapshot;
	}

	/**
	 * Called before every system-child spawn. A changed binary is warned about
	 * once per fingerprint; the spawn then continues with the new executable.
	 */
	async beforeSpawn(command: string): Promise<void> {
		assertExecutable(command, "System Pi executable");
		if (!this.snapshot) return;
		const stat = statSync(command);
		const fingerprint = `${resolve(command)}:${stat.mtimeMs}:${stat.size}`;
		const statChanged =
			resolve(command) !== this.snapshot.command ||
			stat.mtimeMs !== this.snapshot.mtimeMs ||
			stat.size !== this.snapshot.size;
		let changed = statChanged;
		if (changed && this.pin.sha256) {
			const currentHash = await sha256File(command);
			if (
				resolve(command) === this.snapshot.command &&
				currentHash === this.snapshot.sha256 &&
				this.snapshot.sha256 !== undefined
			) {
				changed = false;
			}
		}
		if (!changed || this.warnedFingerprints.has(fingerprint)) return;
		this.warnedFingerprints.add(fingerprint);
		const previous = this.snapshot;
		this.log(
			`pi pin warning: ${resolve(command)} changed since daemon start ` +
				`(mtime/size ${previous.mtimeMs}/${previous.size} -> ${stat.mtimeMs}/${stat.size}); ` +
				"possible in-place pi-bolt update/compile. Restart the daemon to adopt it deliberately; continuing",
		);
	}
}
