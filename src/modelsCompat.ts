/**
 * Read-only `models.json` compatibility guard for a Pi-speaking child.
 *
 * The version policy lives in `backend.ts`; this module only locates the
 * child's effective config, extracts the entries Pi would load, and reports
 * whether the child's effective Pi version can support them. It never writes,
 * copies or sanitizes the user's config.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import {
	type BackendCompatibility,
	type BackendInfo,
	type CompatibilityIssue,
	GUARDED_MODEL_ENTRY_TYPES,
	KNOWN_MODEL_ENTRY_TYPES,
	TYPED_MODEL_ENTRIES_PI_VERSION,
	classifyModelEntrySupport,
} from "./backend.ts";

export interface ModelEntryRef {
	provider: string;
	id: string;
	type: string;
}

export interface ModelsConfigScan {
	path: string;
	present: boolean;
	/** Known entries whose type needs a minimum Pi version. */
	guarded: ModelEntryRef[];
	/** Entry types outside chat/classifier/image (unknown/future). */
	unknownTypes: ModelEntryRef[];
	/** Read/parse problem; treated as a warning, never a hard failure. */
	warning?: string;
}

function expandTilde(path: string): string {
	if (path === "~") return homedir();
	if (path.startsWith("~/")) return join(homedir(), path.slice(2));
	return path;
}

/** Effective `<agent-dir>/models.json` path for a child environment. */
export function modelsConfigPath(env: Record<string, string | undefined>): string {
	const configured = env["PI_CODING_AGENT_DIR"]?.trim();
	const agentDir = configured
		? resolve(expandTilde(configured))
		: join(env["HOME"]?.trim() || homedir(), ".pi", "agent");
	return join(agentDir, "models.json");
}

/** Read and classify the child's effective `models.json` without modifying it. */
export async function scanModelsConfig(env: Record<string, string | undefined>): Promise<ModelsConfigScan> {
	const path = modelsConfigPath(env);
	const scan: ModelsConfigScan = { path, present: false, guarded: [], unknownTypes: [] };
	let text: string;
	try {
		text = await readFile(path, "utf8");
		scan.present = true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "ENOENT" && code !== "ENOTDIR") {
			scan.warning = `could not read ${path}: ${(error as Error).message}`;
		}
		return scan;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		scan.warning = `could not parse ${path}: ${(error as Error).message}`;
		return scan;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		scan.warning = `ignored ${path}: root must be a JSON object`;
		return scan;
	}
	const providers = (parsed as { providers?: unknown }).providers;
	if (!providers || typeof providers !== "object" || Array.isArray(providers)) return scan;
	for (const [provider, rawProvider] of Object.entries(providers as Record<string, unknown>)) {
		if (!rawProvider || typeof rawProvider !== "object" || Array.isArray(rawProvider)) continue;
		const models = (rawProvider as { models?: unknown }).models;
		if (!Array.isArray(models)) continue;
		for (const raw of models) {
			if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
			const entry = raw as { id?: unknown; type?: unknown };
			const id = typeof entry.id === "string" && entry.id ? entry.id : "<missing id>";
			const type = typeof entry.type === "string" && entry.type ? entry.type : "chat";
			if ((GUARDED_MODEL_ENTRY_TYPES as readonly string[]).includes(type)) {
				scan.guarded.push({ provider, id, type });
			} else if (!(KNOWN_MODEL_ENTRY_TYPES as readonly string[]).includes(type)) {
				scan.unknownTypes.push({ provider, id, type });
			}
		}
	}
	return scan;
}

function entryLabel(entry: ModelEntryRef): string {
	return `${entry.provider}/${entry.id} (type "${entry.type}")`;
}

/** Evaluate config compatibility against one child's effective Pi version. */
export function evaluateModelsCompatibility(
	scan: ModelsConfigScan,
	piVersion: string | undefined,
): BackendCompatibility {
	const issues: CompatibilityIssue[] = [];
	if (scan.warning) {
		issues.push({ code: "config-unreadable", message: scan.warning });
	}
	for (const entry of scan.unknownTypes) {
		issues.push({
			code: "unknown-entry-type",
			message: `unknown models.json entry type "${entry.type}" on ${entry.provider}/${entry.id}; continuing (Pi may treat it as a chat model)`,
			provider: entry.provider,
			id: entry.id,
			type: entry.type,
		});
	}
	let blocked = false;
	for (const entry of scan.guarded) {
		const support = classifyModelEntrySupport(piVersion, entry.type);
		if (support === "supported") continue;
		const required = TYPED_MODEL_ENTRIES_PI_VERSION;
		if (support === "unsupported") {
			blocked = true;
			issues.push({
				code: "unsupported-entry-type",
				message: `Pi ${piVersion} cannot load ${entryLabel(entry)} (requires Pi ${required}+); Pi would treat it as an ordinary chat model`,
				provider: entry.provider,
				id: entry.id,
				type: entry.type,
			});
		} else if (support === "unknown-version") {
			blocked = true;
			issues.push({
				code: "version-unknown",
				message: `cannot verify Pi version for ${entryLabel(entry)} (requires Pi ${required}+); version is unknown`,
				provider: entry.provider,
				id: entry.id,
				type: entry.type,
			});
		} else if (support === "uncomparable-version") {
			issues.push({
				code: "version-uncomparable",
				message: `cannot compare Pi version "${piVersion}" against ${required} for ${entryLabel(entry)}; continuing`,
				provider: entry.provider,
				id: entry.id,
				type: entry.type,
			});
		}
	}
	return {
		status: blocked ? "blocked" : issues.length > 0 ? "warning" : "compatible",
		configPath: scan.path,
		issues,
	};
}

/** Human-readable refusal error for a blocked config. */
export function modelsGuardError(
	compatibility: BackendCompatibility,
	command: string,
	piVersion: string | undefined,
): string {
	const details = compatibility.issues.map((issue) => issue.message).join("; ");
	const version = piVersion ? `Pi ${piVersion}` : "unknown Pi version";
	return (
		`models.json compatibility refused ${command} (${version}, ${compatibility.configPath}): ${details}. ` +
		`Classifier/image model entries require Pi ${TYPED_MODEL_ENTRIES_PI_VERSION}+; ` +
		"remove them from models.json or use a matching Pi version."
	);
}

/** Log compatibility warnings (never blocked errors, which the caller throws). */
export function logModelsCompatibilityWarnings(
	log: (message: string) => void,
	compatibility: BackendCompatibility,
): void {
	for (const issue of compatibility.issues) {
		if (issue.code === "unsupported-entry-type" || issue.code === "version-unknown") continue;
		log(`models.json compatibility: ${issue.message}`);
	}
}

const scans = new WeakMap<BackendInfo, ModelsConfigScan>();

/** Remember the scan for later version updates from the probe. */
export function rememberModelsScan(backend: BackendInfo, scan: ModelsConfigScan): void {
	scans.set(backend, scan);
}

/**
 * Re-evaluate a backend's compatibility when its effective Pi version changes.
 * Returns the new compatibility, or undefined when no scan was attached.
 */
export function refreshBackendCompatibility(
	backend: BackendInfo,
	piVersion: string | undefined,
	log?: (message: string) => void,
): BackendCompatibility | undefined {
	const scan = scans.get(backend);
	if (!scan) return undefined;
	const compatibility = evaluateModelsCompatibility(scan, piVersion);
	const changed = JSON.stringify(compatibility) !== JSON.stringify(backend.compatibility);
	backend.compatibility = compatibility;
	if (log && changed) logModelsCompatibilityWarnings(log, compatibility);
	return compatibility;
}
