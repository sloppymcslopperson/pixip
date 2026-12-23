// The one place the hub creates a Pi-speaking child. `pixip-pi-host` can provide
// another implementation without touching the Hub state machine or the wire path.
import { execFile } from "node:child_process";

import { RpcChild, type RpcChildOptions } from "./rpc.ts";
import { spawnEnv } from "./spawnEnv.ts";

export interface PiBackend {
	create(options: RpcChildOptions): RpcChild;
}

/** Default backend: the real `pi --mode rpc` child. */
export const piRpcBackend: PiBackend = {
	create(options) {
		return new RpcChild(options);
	},
};

/** Always present on any Pi RPC v1-speaking child. */
export const RPC_V1 = "rpc-v1";
/** One-shot `--print` mode is available for automatic session titles. */
export const PRINT_TITLES = "print-titles";
/** The child emitted a consumed `hello` handshake. */
export const HELLO = "hello";
/** The child accepts the hub's in-place `reload` RPC command. */
export const RELOAD = "reload";

/** How the executable was selected; a spawn hint, not a feature decision. */
export type BackendKind = "pi-host" | "rpc";

/** Effective backend contract and diagnostics for one live child. */
export interface BackendInfo {
	kind: BackendKind;
	/** Resolved executable selected by the spawn hint. */
	command: string;
	/** `hello.protocol`, when a valid hello was consumed. */
	protocol?: number;
	/** Effective Pi version: hello's version wins over the probe. */
	piVersion?: string;
	versionSource?: "hello" | "probe";
	/** Effective capabilities; `rpc-v1` is always first. */
	capabilities: string[];
}

/** Capabilities for a child that speaks RPC v1 without a `hello` record. */
export function baselineCapabilities(): string[] {
	return [RPC_V1, PRINT_TITLES];
}

/** Effective capabilities declared by a valid hello handshake. */
export function helloCapabilities(declared: string[]): string[] {
	const unique: string[] = [];
	for (const capability of [RPC_V1, HELLO, ...declared]) {
		if (typeof capability === "string" && capability && !unique.includes(capability)) unique.push(capability);
	}
	return unique;
}

export function hasBackendCapability(backend: BackendInfo | undefined, capability: string): boolean {
	return backend?.capabilities.includes(capability) === true;
}

export const VERSION_PROBE_TIMEOUT_MS = 1000;

/** Extract a Pi-like version token from `pi --version` output. */
export function parsePiVersion(output: string): string | undefined {
	const text = String(output ?? "").trim();
	if (!text) return undefined;
	const match = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(text);
	if (match) return match[0];
	const first = text.split(/\r?\n/, 1)[0]?.trim();
	return first ? first.slice(0, 80) : undefined;
}

export interface VersionProbeOptions {
	command: string;
	env?: Record<string, string | undefined>;
	dataDir?: string;
	timeoutMs?: number;
}

/** Cheap `--version` probe; never throws to the caller. */
export function probePiVersion(options: VersionProbeOptions): Promise<string | undefined> {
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
				resolve(parsePiVersion(stdout));
			},
		);
		child.stdin?.end();
	});
}

/** Per-hub version probe seam; tests may replace it. */
export type VersionProbe = (command: string) => Promise<string | undefined>;
