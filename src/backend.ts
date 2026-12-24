// The one place the hub creates a Pi-speaking child.
import { execFile } from "node:child_process";

import { RpcChild, type RpcChildOptions } from "./rpc.ts";
import { spawnEnv } from "./spawnEnv.ts";

export interface PiBackend {
	create(options: RpcChildOptions): RpcChild;
}

/** Default backend: the configured system Pi/Pi-Bolt `--mode rpc` child. */
export const piRpcBackend: PiBackend = {
	create(options) {
		return new RpcChild(options);
	},
};

/** Always present on any Pi RPC v1-speaking child. */
export const RPC_V1 = "rpc-v1";
/** One-shot `--print` mode is available for automatic session titles. */
export const PRINT_TITLES = "print-titles";
/** All children are plain RPC v1 subprocesses; the kind is retained for diagnostics. */
export type BackendKind = "rpc";

/** A named distribution wrapping Pi (for example the compiled Pi-Bolt build). */
export interface PiDistribution {
	name: string;
	version: string;
}

/** Effective backend contract and diagnostics for one live child. */
export interface BackendInfo {
	kind: BackendKind;
	/** Resolved executable selected by the spawn hint. */
	command: string;
	/** Effective Pi version reported by the cached `--version` probe. */
	piVersion?: string;
	/** Distribution identity when `--version` names one, e.g. Pi-Bolt 1.6.0. */
	distribution?: PiDistribution;
	versionSource?: "probe";
	/** Effective capabilities; `rpc-v1` is always first. */
	capabilities: string[];
	/** Version-aware compatibility of the child's effective `models.json`. */
	compatibility?: BackendCompatibility;
}

/** Baseline capabilities for every Pi RPC v1 child. */
export function baselineCapabilities(): string[] {
	return [RPC_V1, PRINT_TITLES];
}

export function hasBackendCapability(backend: BackendInfo | undefined, capability: string): boolean {
	return backend?.capabilities.includes(capability) === true;
}

export const VERSION_PROBE_TIMEOUT_MS = 1000;

/** Structured result of parsing `<command> --version` output. */
export interface PiVersionInfo {
	piVersion?: string;
	distribution?: PiDistribution;
}

/**
 * Parse a Pi-like `--version` line. Pi-Bolt names itself and both versions:
 * `Pi-Bolt 1.6.0, Pi 1.10.0, linux-x64-baseline, JIT off`. The Pi version is
 * the one the backend contract reports; the distribution stays separate
 * diagnostics. Other commands keep the old first-token behavior.
 */
export function parseVersionOutput(output: string): PiVersionInfo {
	const text = String(output ?? "").trim();
	if (!text) return {};
	const bolt = /\bPi-Bolt\s+([^\s,]+)\s*,\s*Pi\s+([^\s,]+)/i.exec(text);
	if (bolt?.[1] && bolt[2]) {
		return {
			piVersion: bolt[2],
			distribution: { name: "Pi-Bolt", version: bolt[1] },
		};
	}
	const match = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(text);
	if (match) return { piVersion: match[0] };
	const first = text.split(/\r?\n/, 1)[0]?.trim();
	return first ? { piVersion: first.slice(0, 80) } : {};
}

/** Extract a Pi-like version token from `<command> --version` output. */
export function parsePiVersion(output: string): string | undefined {
	return parseVersionOutput(output).piVersion;
}

export interface VersionProbeOptions {
	command: string;
	env?: Record<string, string | undefined>;
	dataDir?: string;
	timeoutMs?: number;
}

function runVersionCommand(options: VersionProbeOptions): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = execFile(
			options.command,
			["--version"],
			{
				env: spawnEnv(options.env, process.env, options.dataDir),
				timeout: Math.max(1, options.timeoutMs ?? VERSION_PROBE_TIMEOUT_MS),
				maxBuffer: 16 * 1024,
			},
			(error, stdout, stderr) => {
				if (error) {
					(error as Error & { stderr?: string }).stderr = stderr;
					reject(error);
					return;
				}
				resolve(stdout);
			},
		);
		child.stdin?.end();
	});
}

/** Cheap `--version` probe; never throws to the caller. */
export function probePiVersion(options: VersionProbeOptions): Promise<string | undefined> {
	return runVersionCommand(options)
		.then((stdout) => parsePiVersion(stdout))
		.catch(() => undefined);
}

/** Like probePiVersion, but keeps distribution identity as well as the Pi version. */
export function probePiCommandVersion(options: VersionProbeOptions): Promise<PiVersionInfo | undefined> {
	return runVersionCommand(options)
		.then((stdout) => {
			const info = parseVersionOutput(stdout);
			return info.piVersion ? info : undefined;
		})
		.catch(() => undefined);
}

/** Per-hub version probe seam; tests may replace it. */
export type VersionProbe = (command: string) => Promise<string | undefined>;

/** Pi feature floor for typed `models.json` entries (`classifier`, `image`). */
export const TYPED_MODEL_ENTRIES_PI_VERSION = "1.11.0";

/** Model entry types whose version-aware handling is enforced before spawn. */
export const GUARDED_MODEL_ENTRY_TYPES = ["classifier", "image"] as const;

/** Model entry types Pi knows how to load distinctly; missing `type` means chat. */
export const KNOWN_MODEL_ENTRY_TYPES = ["chat", "classifier", "image"] as const;

export type ModelEntrySupport =
	"supported" | "unsupported" | "unknown-version" | "uncomparable-version" | "unknown-type";

export interface CompatibilityIssue {
	code: string;
	message: string;
	provider?: string;
	id?: string;
	type?: string;
}

/** Version-aware config compatibility surfaced on `SessionInfo.backend`. */
export interface BackendCompatibility {
	status: "compatible" | "warning" | "blocked";
	configPath: string;
	issues: CompatibilityIssue[];
}

/** Parse a semver-like Pi version; prerelease/build metadata is ignored. */
export function parseComparablePiVersion(version: string | undefined): [number, number, number] | undefined {
	const text = typeof version === "string" ? version.trim() : "";
	const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$/.exec(text);
	if (!match?.[1] || !match[2]) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

/** Compare two semver-like versions; undefined when either is uncomparable. */
export function comparePiVersions(left: string | undefined, right: string | undefined): number | undefined {
	const a = parseComparablePiVersion(left);
	const b = parseComparablePiVersion(right);
	if (!a || !b) return undefined;
	for (let index = 0; index < 3; index += 1) {
		const delta = (a[index] ?? 0) - (b[index] ?? 0);
		if (delta !== 0) return delta;
	}
	return 0;
}

/** Minimum Pi version for a model entry type, when it has one. */
export function modelEntryTypeRequirement(type: string | undefined): string | undefined {
	const normalized = !type || type === "chat" ? "chat" : type;
	return (GUARDED_MODEL_ENTRY_TYPES as readonly string[]).includes(normalized)
		? TYPED_MODEL_ENTRIES_PI_VERSION
		: undefined;
}

/** Whether a child Pi version can load one `models.json` entry type. */
export function classifyModelEntrySupport(piVersion: string | undefined, type: string | undefined): ModelEntrySupport {
	const normalized = !type ? "chat" : type;
	if (!(KNOWN_MODEL_ENTRY_TYPES as readonly string[]).includes(normalized)) return "unknown-type";
	const required = modelEntryTypeRequirement(normalized);
	if (!required) return "supported";
	if (!piVersion || !piVersion.trim()) return "unknown-version";
	const comparison = comparePiVersions(piVersion, required);
	if (comparison === undefined) return "uncomparable-version";
	return comparison >= 0 ? "supported" : "unsupported";
}
