// @ts-nocheck -- these methods are written against the Hub instance as `this`; the public Hub declarations and tests are typed.
// Hub methods split by concern; each function runs with the Hub instance as `this`.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import type { RpcChild } from "./rpc.ts";
import type { BackendInfo, PiBackend } from "./backend.ts";
import { MAX_UPLOAD_BYTES, normalizeImageAttachments, safeUploadName } from "./attachments.ts";
import { type NameSource } from "./sessionIndex.ts";
import {
	ENTRY_TEXT_LIMIT,
	FULL_ENTRY_BYTES,
	WINDOW_BYTES,
	WINDOW_ENTRIES,
	parseEntries,
	readFromEnd,
	transcriptEntries,
	truncateEntries,
	isPendingKey,
	coverageKeys,
	hasVisibleTranscriptEntries,
} from "./jsonl.ts";
import { resolveSessionPolicy, type CommandLayer } from "./commands.ts";
import type { ReloadBlocker, ReloadChildResult } from "./reload.ts";
import { isSlashPrompt } from "./titles.ts";
import { queueKey, removeStoredQueue } from "./queueStore.ts";
import { searchSessionFile, type SearchResponse } from "./search.ts";
import { framePolicy, frameQueueState } from "./wire.ts";
import type { BashResult, CommandPolicy, SessionInfo } from "./wire.ts";

const run = promisify(execFile);

/**
 * The supervisor. One `pi --mode rpc` child per live session, nothing else.
 *
 * Deliberate limitations for the prototype, all of which the Rust port keeps:
 * - no PTY, no tmux, no terminal mirroring;
 * - no re-encoding of Pi events (see wire.ts);
 * - session truth lives in Pi's own JSONL files, so the hub can be restarted and
 *   simply re-attach with `--session <file>`;
 * - bounded in-memory state: headers are cached by mtime, event forwarding is a
 *   direct string splice with no history kept server-side.
 */

export interface HubOptions {
	piBin: string;
	sessionsDir: string;
	/** `<data-dir>`: where `pixip.json`, the pid/log and the index live. */
	dataDir?: string;
	/** Plain JSON array mapping pixip logical ids to the Pi sessions they ran as. */
	indexPath: string;
	idleMs: number;
	extraPiArgs: string[];
	/** CLI command-policy layer (`--allow-command`/`--deny-command`/`--no-bash`). */
	cliCommands?: CommandLayer;
	/**
	 * Response timeout for `prompt`, in ms; `0` (default) waits forever because an
	 * extension command may block on a user dialog. Tests pass a small value.
	 */
	promptTimeoutMs?: number;
	/**
	 * How long a blocking extension UI request waits after the last client
	 * detaches before it is cancelled. A reconnect inside this window replays the
	 * request instead. `0` disables the safety cancel; default 2 minutes.
	 */
	pendingUiGraceMs?: number;
	/** Extra environment for every child; `process.env` is inherited first. */
	env?: Record<string, string | undefined>;
	/** Spawn seam for the Pi RPC child. */
	backend?: PiBackend;
	/** Version probe seam; defaults to `<command> --version`. */
	versionProbe?: import("./backend.ts").VersionProbe;
	/** Version probe timeout in ms. */
	versionProbeTimeoutMs?: number;
	/** Optional pin/replacement monitor for a configured system Pi binary. */
	piPin?: { beforeSpawn(command: string): Promise<void> };
	/** How long deleted sessions stay restorable in the trash. Default 60 s. */
	trashGraceMs?: number;
	/** Model for automatic session labels (`provider/id`); defaults to the session's model. */
	titleModel?: string;
	/** One-shot title call timeout. Default 15 s. */
	titleTimeoutMs?: number;
	log: (message: string) => void;
}

/** Current extension UI, keyed by the addon's status/widget key. */
interface AddonUiCache {
	statuses: Map<string, string>;
	widgets: Map<string, { placement: "above" | "below"; frame: string }>;
}

interface PendingUiRequest {
	frame: string;
	method: string;
	request: Record<string, unknown>;
	raw: string;
	startedAt: number;
	arrivedAt: string;
	draft?: unknown;
	timer?: NodeJS.Timeout;
}

interface LiveSession {
	proc: RpcChild;
	info: SessionInfo;
	subs: Set<Subscriber>;
	/** Latest setStatus/setWidget records, replayed to a late subscriber. */
	addonUi?: AddonUiCache;
	/** Unanswered Pi dialogs and direct panels, replayed on reattach. */
	pendingUi?: Map<string, PendingUiRequest>;
	/** Effective backend descriptor for this child. */
	backend?: BackendInfo;
	/** Whether a missing print-titles capability has already been logged. */
	titleCapabilityWarned?: boolean;
	/** Latest complete `queue_update`, replayed to a late subscriber and on resume. */
	queue?: import("./wire.ts").QueueState;
	idleTimer?: NodeJS.Timeout;
	branch?: string;
	footerTimer?: NodeJS.Timeout;
	/** Effective command policy, resolved once at attach (or on soft refresh). */
	policy?: CommandPolicy;
	/** Id of the bash command currently running, if any (one at a time per session). */
	bashId?: string;
	/** Timestamp of the assistant message currently streaming (or last done). */
	assistantTs?: number;
	/** The automatic title has already been attempted for this session. */
	titleAttempted?: boolean;
	/** First prompt whose title call lost the provider race; retried at settle. */
	titlePending?: string;
	/** A first slash-command prompt: label from the expanded user message. */
	titleAwaitingMessage?: boolean;
	/** Raw slash-command prompt, used only when no expanded message arrives. */
	titlePrompt?: string;
	nameSource?: NameSource;
}

type Subscriber = (frame: string, key?: string, seq?: number) => void;

const SESSION_FILE = /\.jsonl$/;

/** A blocking dialog with no attached client is cancelled after this long. */
export const PENDING_UI_GRACE_MS = 120_000;

/** How far back one "load earlier" request may read before it gives up. */
const EARLIER_BYTES_CAP = 4 * 1024 * 1024;
/** Header scan: first line only, bounded so a 17 MB session costs one small read. */
const HEAD_BYTES = 8 * 1024;
/** Name scan: first ~20 lines, plus a bounded tail for sessions renamed later. */
const NAME_HEAD_LINES = 20;
const NAME_TAIL_BYTES = 16 * 1024;

interface DiskWindow {
	entries: unknown[];
	leafId: string | null;
	more: boolean;
}

/**
 * The same bounded tail read the provisional paint uses, but for any session.
 * The authoritative window must never ask Pi for the whole history: on an 11 MB
 * session that is ~5 s and an 8 MB frame, while this stays well under 100 ms.
 */
async function readDiskWindow(path: string, limit: number, maxBytes: number): Promise<DiskWindow> {
	try {
		const ceiling = Math.max(maxBytes, EARLIER_BYTES_CAP);
		let budget = Math.max(1, maxBytes);
		for (;;) {
			const read = Math.min(budget, ceiling);
			const tail = await readFromEnd(path, read);
			const parsed = transcriptEntries(parseEntries(tail.text, { dropFirst: tail.offset > 0 }));
			const windowed = parsed.slice(-limit);
			const done =
				tail.offset === 0 || read >= ceiling || (windowed.length >= limit && hasVisibleTranscriptEntries(windowed));
			if (done) {
				const leaf = windowed.at(-1) as { id?: unknown } | undefined;
				return {
					entries: truncateEntries(windowed, ENTRY_TEXT_LIMIT),
					leafId: typeof leaf?.id === "string" ? leaf.id : null,
					more: tail.offset > 0 || parsed.length > windowed.length,
				};
			}
			budget *= 4;
		}
	} catch {
		// Missing or unreadable file: an empty window is the honest paint.
		return { entries: [], leafId: null, more: false };
	}
}

export async function snapshot(
	this: any,
	id: string,
	limit = WINDOW_ENTRIES,
	since?: string,
): Promise<{ info: SessionInfo; entries: unknown[]; leafId: string | null; more: boolean; covered: string[] }> {
	const live = this.require(id);
	// `since` is Pi's durable cursor: only entries strictly after that entry.
	const data = (await live.proc.command({ type: "get_entries", ...(since ? { since } : {}) })) as {
		entries: unknown[];
		leafId: string | null;
	};
	const entries = data.entries ?? [];
	const windowed = entries.slice(-limit);
	return {
		info: live.info,
		// A delta may carry one huge tool result; cap it here too, so a resume
		// cannot reintroduce the multi-megabyte frame the windowing avoids.
		entries: truncateEntries(windowed, ENTRY_TEXT_LIMIT),
		leafId: data.leafId ?? null,
		more: entries.length > windowed.length,
		// Coverage is computed over the full response, not the window: a buffered
		// record for an entry older than the window is still a duplicate.
		covered: coverageKeys(entries),
	};
}

/**
 * Authoritative initial window for any session, live or stopped. Reads the
 * JSONL tail instead of `get_entries`, so a 17 MB history costs one bounded
 * disk read. A live session still exposes its real state, which lets a
 * green/yellow reconnect enable the composer immediately.
 */
export async function window(
	this: any,
	id: string,
	limit = WINDOW_ENTRIES,
	maxBytes = WINDOW_BYTES,
): Promise<{ info: SessionInfo; entries: unknown[]; leafId: string | null; more: boolean }> {
	const live = this.live.get(id);
	let info: SessionInfo | undefined = live?.info;
	let path = live?.info.sessionFile;
	if (!info) {
		const found = (await this.scan()).find((entry) => entry.header.id === id);
		if (found) {
			const record = await this.findRecord(found.header.id);
			info = {
				id: found.header.id,
				logicalId: record?.logicalId,
				cwd: found.header.cwd,
				name: found.header.name,
				state: "stopped",
				sessionFile: found.path,
				...(record?.repo ? { repo: record.repo } : {}),
				...(record?.worktree ? { worktree: record.worktree } : {}),
				lastActivity: Date.parse(found.header.timestamp) || 0,
			};
			path = found.path;
		} else {
			const record = await this.findRecord(id);
			if (!record) throw new Error(`unknown session ${id}`);
			info = {
				id: record.piId,
				logicalId: record.logicalId,
				cwd: record.cwd,
				name: record.name,
				state: "stopped",
				sessionFile: record.sessionFile,
				...(record.repo ? { repo: record.repo } : {}),
				...(record.worktree ? { worktree: record.worktree } : {}),
				lastActivity: Date.parse(record.createdAt) || 0,
			};
			path = record.sessionFile;
		}
	}
	const disk = path ? await readDiskWindow(path, limit, maxBytes) : { entries: [], leafId: null, more: false };
	return { info, ...disk };
}

/**
 * One full entry from the JSONL for the lazy expansion path. Scans backwards
 * from the end in growing bounded reads; returns undefined when the entry is
 * not on disk yet (an in-flight turn) or its line exceeds the hard cap.
 */
export async function entry(this: any, id: string, entryId: string, maxBytes = FULL_ENTRY_BYTES): Promise<unknown> {
	const path = await this.sessionPath(id);
	if (!path || !entryId) return undefined;
	for (let budget = WINDOW_BYTES; ; budget *= 4) {
		const read = Math.min(budget, maxBytes);
		let tail: { text: string; offset: number };
		try {
			tail = await readFromEnd(path, read);
		} catch {
			return undefined;
		}
		const parsed = transcriptEntries(parseEntries(tail.text, { dropFirst: tail.offset > 0 }));
		const found = parsed.find((item) => (item as { id?: unknown })?.id === entryId);
		if (found) return capEntry(found, maxBytes);
		if (tail.offset === 0 || read >= maxBytes) return undefined;
	}
}

function capEntry(entry: unknown, maxBytes: number): unknown {
	if (JSON.stringify(entry).length <= maxBytes) return entry;
	// Prefer the biggest per-field cap that still fits the frame. This only
	// triggers for absurd single entries; the marker explains the loss.
	for (let limit = 1024 * 1024; limit >= 1024; limit = Math.floor(limit / 4)) {
		const [capped] = truncateEntries([entry], limit) as Array<Record<string, unknown>>;
		if (JSON.stringify(capped).length > maxBytes) continue;
		const { truncated: _windowTruncated, ...rest } = capped;
		return { ...rest, fullTruncated: true };
	}
	return { ...(entry as Record<string, unknown>), fullTruncated: true };
}

export async function provisional(
	this: any,
	id: string,
	limit = WINDOW_ENTRIES,
	maxBytes = WINDOW_BYTES,
): Promise<{ info: SessionInfo; entries: unknown[]; leafId: string | null; more: boolean } | null> {
	if (this.live.has(id)) return null;
	const found = (await this.scan()).find((entry) => entry.header.id === id);
	if (!found) {
		// Index-only session: nothing to read yet, so paint the uniform empty
		// starting window instead of failing the connect.
		const record = await this.findRecord(id);
		if (!record) throw new Error(`unknown session ${id}`);
		const info: SessionInfo = {
			id: record.piId,
			logicalId: record.logicalId,
			cwd: record.cwd,
			name: record.name,
			state: "starting",
			sessionFile: record.sessionFile,
			...(record.repo ? { repo: record.repo } : {}),
			...(record.worktree ? { worktree: record.worktree } : {}),
			lastActivity: Date.parse(record.createdAt) || 0,
		};
		return { info, entries: [], leafId: null, more: false };
	}

	const disk = await readDiskWindow(found.path, limit, maxBytes);
	const record = await this.findRecord(found.header.id);
	const info: SessionInfo = {
		id: found.header.id,
		logicalId: record?.logicalId,
		cwd: found.header.cwd,
		name: found.header.name,
		state: "starting",
		sessionFile: found.path,
		...(record?.repo ? { repo: record.repo } : {}),
		...(record?.worktree ? { worktree: record.worktree } : {}),
		lastActivity: Date.parse(found.header.timestamp) || 0,
	};
	return { info, ...disk };
}

export async function earlier(
	this: any,
	id: string,
	before: string,
	limit = WINDOW_ENTRIES,
): Promise<{ entries: unknown[]; more: boolean }> {
	const path = await this.sessionPath(id);
	if (!path || !before) return { entries: [], more: false };

	for (let budget = WINDOW_BYTES; ; budget *= 4) {
		let tail: { text: string; offset: number };
		try {
			tail = await readFromEnd(path, budget);
		} catch {
			return { entries: [], more: false };
		}
		const parsed = transcriptEntries(parseEntries(tail.text, { dropFirst: tail.offset > 0 }));
		const index = parsed.findIndex((entry) => (entry as { id?: unknown })?.id === before);
		// Grow the read (bounded) until the window really holds `limit` entries:
		// one huge tool result must not shrink "load earlier" to a few rows.
		if (index >= limit || (index >= 0 && tail.offset === 0)) {
			const start = Math.max(0, index - limit);
			return { entries: parsed.slice(start, index), more: start > 0 || tail.offset > 0 };
		}
		if (tail.offset === 0 || budget >= EARLIER_BYTES_CAP) {
			if (index >= 0) {
				const start = Math.max(0, index - limit);
				return { entries: parsed.slice(start, index), more: start > 0 || tail.offset > 0 };
			}
			this.options.log(`earlier: anchor ${before} not found in ${path} (${budget} bytes)`);
			return { entries: [], more: false };
		}
	}
}

export async function sessionPath(this: any, id: string): Promise<string | undefined> {
	const live = this.live.get(id);
	if (live?.info.sessionFile) return live.info.sessionFile;
	const found = (await this.scan()).find((entry) => entry.header.id === id);
	return found?.path;
}

/**
 * Full-history search over the session JSONL. The hub streams the file once per
 * request and returns snippets only, so no transcript entries are loaded into
 * hub memory or rendered by the client for searching.
 */
export async function search(this: any, id: string, options: unknown): Promise<SearchResponse> {
	const path = await this.sessionPath(id);
	if (!path) {
		return await searchSessionFile("", options);
	}
	return await searchSessionFile(path, options);
}

export async function prompt(
	this: any,
	id: string,
	text: string,
	streamingBehavior?: "steer" | "followUp",
	images?: unknown,
	requestId?: string,
): Promise<void> {
	const attachments = normalizeImageAttachments(images);
	const live = this.require(id);
	// Any accepted prompt means the interrupted turn is settled: clear the live
	// flag and the persisted marker before the queue/echo bookkeeping.
	this.clearInterrupted(id);
	this.touch(live);
	// The title call runs beside the real prompt; never wait for it here.
	if (!live.titleAttempted && !live.info.name && (live.info.messageCount ?? 0) === 0 && text.trim()) {
		live.titleAttempted = true;
		if (isSlashPrompt(text)) {
			// A slash command expands into the user message Pi actually runs
			// (extension commands such as `/fit work` send one themselves). Label
			// that result, not the alias: "/fit work" says nothing about the task.
			live.titleAwaitingMessage = true;
			live.titlePrompt = text;
		} else {
			void this.autoLabel(live, text);
		}
	}
	// Register and broadcast before awaiting Pi: another tab must paint the
	// in-flight send in the same frame, even if the prompt takes a while to ack.
	if (typeof requestId === "string" && requestId) {
		this.acceptPendingInput(id, { id: requestId, text, kind: streamingBehavior === "steer" ? "steer" : "prompt" });
	}
	try {
		await live.proc.command(
			{
				type: "prompt",
				message: text,
				...(attachments.length > 0 ? { images: attachments } : {}),
				...(streamingBehavior ? { streamingBehavior } : {}),
			},
			{ timeoutMs: this.options.promptTimeoutMs ?? 0 },
		);
	} catch (error) {
		// A rejected prompt must disappear from every tab, not just the sender.
		if (typeof requestId === "string" && requestId) this.dropPendingInput(id, requestId);
		// Advisory: a late/failed prompt response must not become an error toast
		// (extension handlers legitimately outlive any timeout), so log it and
		// let the event stream be the source of truth.
		this.options.log(`prompt ${id}: ${(error as Error).message}`);
	} finally {
		// No run started (e.g. an extension command answered locally): restore
		// the idle-detach timer that `touch` cleared.
		if (live.info.state === "idle") this.scheduleIdle(live);
	}
}

export async function steer(this: any, id: string, text: string, images?: unknown, requestId?: string): Promise<void> {
	await this.prompt(id, text, "steer", images, requestId);
}

export async function uploadFile(
	this: any,
	id: string,
	name: string,
	bytes: Buffer,
): Promise<{ path: string; name: string; size: number }> {
	const live = this.require(id);
	if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new Error("file is too large (max 100 MB)");
	const cleanName = safeUploadName(name);
	const dir = this.uploadsDir(live.info.logicalId ?? live.info.id);
	await mkdir(dir, { recursive: true });
	const path = join(dir, `${randomUUID()}-${cleanName}`);
	await writeFile(path, bytes);
	return { path, name: cleanName, size: bytes.byteLength };
}

export async function clearQueue(this: any, id: string): Promise<{ steering: string[]; followUp: string[] }> {
	const live = this.require(id);
	// Capture before the RPC: Pi emits its own empty `queue_update` alongside the
	// answer, and that event already clears the live cache by the time we resume.
	const queued = live.queue ?? { steering: [], followUp: [] };
	const data = (await live.proc.command({ type: "clear_queue" })) as {
		steering?: unknown;
		followUp?: unknown;
	} | null;
	const texts = (value: unknown): string[] =>
		Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
	// Pi is the authority for what it removed, but the hub cache must converge on
	// the same empty state even if the child skipped its own queue_update. The
	// persisted record goes with it: a cleared queue must not come back on attach.
	live.queue = { steering: [], followUp: [] };
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	await removeStoredQueue(this.pendingWrites, dataDir, queueKey(live.info));
	this.broadcast(live, frameQueueState(live.queue));
	const steering = texts(data?.steering);
	const followUp = texts(data?.followUp);
	// After a respawn the restored texts never reached Pi, so Pi answers empty
	// while the hub cache still holds them. Returning the cache keeps the
	// existing non-empty clear path (restore to composer, never auto-send).
	if (steering.length === 0 && followUp.length === 0) {
		return { steering: [...queued.steering], followUp: [...queued.followUp] };
	}
	return { steering, followUp };
}

export async function bash(
	this: any,
	id: string,
	bashId: string,
	command: string,
	excludeFromContext: boolean,
): Promise<BashResult> {
	const live = this.require(id);
	if (!command.trim()) throw new Error("empty bash command");
	if (live.bashId) throw new Error("a bash command is already running");
	live.bashId = bashId;
	// A long build must not be detached by the idle timer mid-run.
	this.clearIdle(live);
	try {
		const data = (await live.proc.command(
			{ type: "bash", command, excludeFromContext },
			{ id: bashId, timeoutMs: 0 },
		)) as {
			output?: string;
			exitCode?: number;
			cancelled?: boolean;
			truncated?: boolean;
			fullOutputPath?: string;
		} | null;
		return {
			output: typeof data?.output === "string" ? data.output : "",
			exitCode: typeof data?.exitCode === "number" ? data.exitCode : null,
			cancelled: Boolean(data?.cancelled),
			truncated: Boolean(data?.truncated),
			...(typeof data?.fullOutputPath === "string" ? { fullOutputPath: data.fullOutputPath } : {}),
		};
	} finally {
		live.bashId = undefined;
		if (live.info.state === "idle") this.scheduleIdle(live);
	}
}

export function policy(this: any, id: string): CommandPolicy {
	return this.require(id).policy ?? { allow: [], deny: [], bash: true };
}

export async function reload(this: any): Promise<{ sessions: number; policy: number }> {
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	const updates: Array<{ live: LiveSession; policy: CommandPolicy }> = [];
	for (const [id, live] of this.live) {
		if (isPendingKey(id)) continue;
		const policy = await resolveSessionPolicy({
			dataDir,
			cwd: live.info.cwd,
			cli: this.options.cliCommands,
			log: this.options.log,
		});
		updates.push({ live, policy });
	}

	// The index file and the header cache are both re-read; JSONL mtimes keep
	// the second read cheap.
	this.index = undefined;
	this.files.clear();
	const sessions = await this.list();

	for (const update of updates) {
		update.live.policy = update.policy;
		this.broadcast(update.live, framePolicy(update.policy));
	}
	this.broadcastList(sessions);
	return { sessions: sessions.length, policy: updates.length };
}

/** Every live session that makes a daemon-wide `/reload` unsafe. */
export function reloadBlockers(this: any): ReloadBlocker[] {
	const blockers: ReloadBlocker[] = [];
	for (const live of this.live.values()) {
		const reasons: string[] = [];
		if (live.info.id === "") reasons.push("starting");
		else if (live.info.state !== "idle" && live.info.state !== "stopped" && live.info.state !== "error") {
			reasons.push(live.info.state);
		}
		if (live.pendingUi && live.pendingUi.size > 0) reasons.push("pending UI request");
		if (live.bashId) reasons.push("running bash");
		if (live.thinking?.active) reasons.push("turn not settled");
		if (reasons.length === 0) continue;
		blockers.push({
			id: live.info.id || live.info.logicalId || "starting",
			...(live.info.name ? { name: live.info.name } : {}),
			reason: reasons.join(", "),
		});
	}
	return blockers;
}

/**
 * Sessions that make a daemon restart visibly disruptive. A restart is allowed
 * to interrupt an unsettled turn (that is what force is for), but a pending UI
 * request or a running bash command is a concrete thing the user chose to do.
 */
export function restartBlockers(this: any): ReloadBlocker[] {
	const blockers: ReloadBlocker[] = [];
	for (const live of this.live.values()) {
		const reasons: string[] = [];
		if (live.info.id === "") reasons.push("starting");
		else if (live.info.state !== "idle" && live.info.state !== "stopped" && live.info.state !== "error") {
			reasons.push(live.info.state);
		}
		if (live.pendingUi && live.pendingUi.size > 0) reasons.push("pending UI request");
		if (live.bashId) reasons.push("running bash");
		if (reasons.length === 0) continue;
		blockers.push({
			id: live.info.id || live.info.logicalId || "starting",
			...(live.info.name ? { name: live.info.name } : {}),
			reason: reasons.join(", "),
		});
	}
	return blockers;
}

/**
 * Reload every live child after the assets/policy have been swapped by
 * respawning it from JSONL. Failures are per-child and do not stop the
 * remaining sessions.
 */
export async function reloadChildren(this: any): Promise<ReloadChildResult[]> {
	const results: ReloadChildResult[] = [];
	for (const live of [...this.live.values()]) {
		if (live.info.id === "") continue;
		const id = live.info.id as string;
		const name = live.info.name as string | undefined;
		try {
			await this.respawnSession(id);
			results.push({ id, ...(name ? { name } : {}), ok: true });
		} catch (error) {
			results.push({ id, ...(name ? { name } : {}), ok: false, error: (error as Error).message });
		}
	}
	return results;
}

export async function abort(this: any, id: string): Promise<void> {
	const live = this.require(id);
	await live.proc.command({ type: "abort" });
}

/** Cancel only the running `!`/`!!` bash command (Pi RPC `abort_bash`). */
export async function abortBash(this: any, id: string): Promise<void> {
	const live = this.require(id);
	if (!live.bashId) return;
	await live.proc.command({ type: "abort_bash" });
}
