/**
 * `<data-dir>/pixip.toml`: admin program defaults for one pixip instance.
 *
 * This is not the command policy file (`pixip.json`, see `commands.ts`). The
 * file is read once at startup/restart, never hot-reloaded, and CLI flags win.
 * Parsing is delegated to `smol-toml`; only the keys below are accepted, so a
 * typo fails startup with the file path instead of silently doing nothing.
 *
 * Kept free of Hub state so the rules can be tested (and ported) on their own.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "smol-toml";

import type { PiPinConfig } from "./piPin.ts";
import { normalizePublicOrigin } from "./publicUrl.ts";

export const OPTIONS_FILE = "pixip.toml";

/** Program defaults, kept in one place so `--help` and the hub agree. */
export const OPTION_DEFAULTS = {
	host: "127.0.0.1",
	port: 8137,
	idleMs: 15 * 60_000,
	/** Blocking UI timeout with no browser attached; 0 disables. */
	pendingUiTimeoutMs: 5 * 60 * 60_000,
	/** Blocking UI timeout with a browser attached; 0 disables. */
	pendingUiOpenTimeoutMs: 10 * 60 * 60_000,
	/** How long the "more time?" card waits; 0 disables. */
	pendingUiMoreTimeMs: 2 * 60_000,
	/** How long the timeout re-ask prompt waits for YES/NO. */
	reaskReplyMs: 60_000,
	/** Empty uses the session/model default. */
	titleModel: "",
	/** Empty means no configured browser-facing origin; observed headers or bind URL apply. */
	publicUrl: "",
} as const;

/** The values an options file can set; all optional, all camelCase. */
export interface OptionsFileValues {
	host?: string;
	port?: number;
	idleMs?: number;
	pendingUiTimeoutMs?: number;
	pendingUiOpenTimeoutMs?: number;
	pendingUiMoreTimeMs?: number;
	reaskReplyMs?: number;
	titleModel?: string;
	/** Optional system Pi binary pin (`[pi]` table). */
	pi?: PiPinConfig;
	/** Optional configured browser-facing origin (`public_url`). */
	publicUrl?: string;
}

export function optionsFilePath(dataDir: string): string {
	return join(dataDir, OPTIONS_FILE);
}

/** Commented starter file, written once when the data dir has none. */
export function optionsFileExample(): string {
	return `# pixip options: program defaults for one --data-dir.
#
# Read once at startup (restart the daemon to apply an edit); CLI flags win
# over every value here. This is not the command policy file (pixip.json).

# Bind address and port.
# host = "127.0.0.1"
# port = 8137

# Browser-facing origin agents should mention and link to (no path). When
# unset, the hub remembers the last origin a browser reached it through (Host
# plus X-Forwarded-Proto/X-Forwarded-Host), falling back to the bind URL.
# public_url = "https://pixip.example"

# Detach an idle child after this many ms (0 keeps it warm).
# idle_ms = 900000

# Model used to name sessions; empty uses the session default.
# title_model = ""

# Pi/Pi-Bolt binary pin. A non-empty bin selects the executable (no --pi or
# PIXIP_PI needed). Relative paths resolve against this data dir.
# A missing/non-executable bin refuses startup; version/hash mismatches warn
# clearly and continue so an upgrade is visible. pi-bolt update/compile that
# replaces the executable later is also detected and warned on respawn.
# [pi]
# bin = "/opt/pi-bolt/pi"
# version = "1.6.0"       # distribution version, e.g. Pi-Bolt
# pi_version = "1.10.0"   # embedded Pi version
# sha256 = "<64 hex chars>"

[pending_ui]
# Blocking extension UI timeout with no browser attached; 0 disables.
# timeout_ms = 18000000
# Blocking extension UI timeout with a browser attached; 0 disables.
# open_timeout_ms = 36000000
# How long the "more time?" card waits; 0 disables.
# more_time_ms = 120000
# How long the timeout re-ask prompt waits for YES/NO.
# reask_reply_ms = 60000
`;
}

function fail(path: string, message: string): never {
	throw new Error(`${path}: ${message}`);
}

function numberValue(raw: unknown, path: string, key: string, options: { integer?: boolean; max?: number }): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) {
		fail(path, `"${key}" must be a number`);
	}
	if (options.integer && !Number.isInteger(raw)) fail(path, `"${key}" must be an integer`);
	if (raw < 0) fail(path, `"${key}" must be 0 or more`);
	if (options.max !== undefined && raw > options.max) fail(path, `"${key}" must be at most ${options.max}`);
	return raw;
}

function stringValue(raw: unknown, path: string, key: string): string {
	if (typeof raw !== "string") fail(path, `"${key}" must be a string`);
	return raw;
}

function table(raw: unknown, path: string, key: string): Record<string, unknown> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(path, `"${key}" must be a table`);
	return raw as Record<string, unknown>;
}

/** Parse and validate one options document; throws a message carrying `path`. */
export function parseOptionsFile(text: string, path: string): OptionsFileValues {
	let raw: unknown;
	try {
		raw = parse(text);
	} catch (error) {
		return fail(path, `invalid TOML (${(error as Error).message})`);
	}
	const document = table(raw, path, "document");
	const values: OptionsFileValues = {};
	for (const key of Object.keys(document)) {
		const value = document[key];
		switch (key) {
			case "host":
				values.host = stringValue(value, path, key);
				break;
			case "port":
				values.port = numberValue(value, path, key, { integer: true, max: 65_535 });
				break;
			case "idle_ms":
				values.idleMs = numberValue(value, path, key, {});
				break;
			case "title_model":
				values.titleModel = stringValue(value, path, key);
				break;
			case "public_url": {
				const rawUrl = stringValue(value, path, key);
				values.publicUrl = rawUrl.trim() ? normalizePublicOrigin(rawUrl, `${path}: "${key}"`) : "";
				break;
			}
			case "pi": {
				const section = table(value, path, key);
				const pi: PiPinConfig = {};
				for (const name of Object.keys(section)) {
					const item = section[name];
					switch (name) {
						case "bin":
							pi.bin = stringValue(item, path, `${key}.${name}`);
							break;
						case "version":
							pi.version = stringValue(item, path, `${key}.${name}`);
							break;
						case "pi_version":
							pi.piVersion = stringValue(item, path, `${key}.${name}`);
							break;
						case "sha256":
							pi.sha256 = stringValue(item, path, `${key}.${name}`);
							break;
						default:
							fail(path, `unknown key "${key}.${name}"`);
					}
				}
				if (Object.keys(pi).length > 0) values.pi = pi;
				break;
			}
			case "pending_ui": {
				const section = table(value, path, key);
				for (const name of Object.keys(section)) {
					const item = section[name];
					switch (name) {
						case "timeout_ms":
							values.pendingUiTimeoutMs = numberValue(item, path, `${key}.${name}`, {});
							break;
						case "open_timeout_ms":
							values.pendingUiOpenTimeoutMs = numberValue(item, path, `${key}.${name}`, {});
							break;
						case "more_time_ms":
							values.pendingUiMoreTimeMs = numberValue(item, path, `${key}.${name}`, {});
							break;
						case "reask_reply_ms":
							values.reaskReplyMs = numberValue(item, path, `${key}.${name}`, {});
							break;
						default:
							fail(path, `unknown key "${key}.${name}"`);
					}
				}
				break;
			}
			default:
				fail(path, `unknown key "${key}"`);
		}
	}
	return values;
}

/**
 * File values layered over built-in defaults. CLI flags are applied by the
 * caller afterwards (and therefore win); a key absent from the file keeps the
 * built-in default.
 */
export function withOptionsFile<T extends Record<string, unknown>>(defaults: T, file: OptionsFileValues): T {
	const merged: Record<string, unknown> = { ...defaults };
	for (const [key, value] of Object.entries(file)) {
		if (value !== undefined) merged[key] = value;
	}
	return merged as T;
}

/**
 * Read `<data-dir>/pixip.toml`, writing the commented example when it is
 * missing. A malformed file throws instead of falling back to defaults: the
 * daemon refuses to start until the admin fixes it.
 */
export function loadOptionsFile(dataDir: string): OptionsFileValues {
	const path = optionsFilePath(dataDir);
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") {
			mkdirSync(dataDir, { recursive: true });
			try {
				writeFileSync(path, optionsFileExample(), { flag: "wx" });
			} catch (writeError) {
				// A racing instance may have created it already; that is fine.
				if ((writeError as NodeJS.ErrnoException).code !== "EEXIST") throw writeError;
			}
			return {};
		}
		throw new Error(`${path}: ${(error as Error).message}`);
	}
	return parseOptionsFile(text, path);
}
