// @ts-nocheck -- these methods are written against the Hub instance as `this`; the public Hub declarations and tests are typed.
// Hub methods split by concern; each function runs with the Hub instance as `this`.
import { randomBytes, randomUUID } from "node:crypto";
import { dirname } from "node:path";

import type { RpcChild } from "./rpc.ts";
import {
	baselineCapabilities,
	parseVersionOutput,
	piRpcBackend,
	probePiCommandVersion,
	type BackendInfo,
	type PiBackend,
	type PiVersionInfo,
} from "./backend.ts";
import {
	evaluateModelsCompatibility,
	logModelsCompatibilityWarnings,
	modelsGuardError,
	refreshBackendCompatibility,
	rememberModelsScan,
	scanModelsConfig,
} from "./modelsCompat.ts";
import { type NameSource } from "./sessionIndex.ts";
import { isBlockingUiMethod, isPendingKey, pendingKey, coverageKey, pathExists } from "./jsonl.ts";
import {
	applyLiveThinkingEvent,
	createLiveThinking,
	readLiveThinking,
	resetLiveThinking,
	type LiveThinkingEvent,
	type LiveThinkingSnapshot,
	type LiveThinkingState,
} from "./liveThinking.ts";
import { resolveSessionPolicy, type CommandLayer } from "./commands.ts";
import { messageText } from "./titles.ts";
import {
	createWorktree,
	detectRepo,
	detectWorktree,
	normalizeWorktreeRequest,
	realCwd,
	type CreateWorktreeRequest,
} from "./worktree.ts";
import {
	PENDING_UI_GRACE_MS,
	PENDING_UI_OPEN_MS,
	addPendingReask,
	parseReaskReply,
	pendingUiKey,
	publicReask,
	readPendingReasks,
	recoverablePendingReasks,
	reaskPrompt,
	removePendingReask,
	setPendingReaskDraft,
	timeoutQuestionPrompt,
	type PendingUiRecord,
} from "./pendingReask.ts";
import { queueKey, readStoredQueue, settledQueueWrite, writeStoredQueue } from "./queueStore.ts";
import {
	interruptedKey,
	readInterrupted,
	removeInterrupted,
	settledInterruptedWrite,
	writeInterrupted,
} from "./recoveryStore.ts";
import {
	frameDisplayActive,
	frameDisplayDelete,
	frameDisplayReset,
	frameDisplayShow,
	frameDisplayState,
	frameError,
	frameEvent,
	frameFooter,
	frameReask,
	frameRestarting,
	frameSessions,
	frameNeedTime,
	framePendingInput,
	framePendingInputDone,
	framePendingInputs,
	frameQueueState,
	frameStatus,
	frameUiTimeout,
	frameUiWithdraw,
} from "./wire.ts";
import type { CommandPolicy, FooterData, PendingInput, QueueState, SessionInfo, WorktreeInfo } from "./wire.ts";
import { DirectUiError, type DirectUiResult } from "./directUi.ts";
import {
	MAX_DISPLAY_PAYLOAD_BYTES,
	MAX_DISPLAY_SURFACES,
	clearStoredDisplaySurfaces,
	displaySurfaceKey,
	emptyDisplaySurfaceState,
	formatDisplayActionPrompt,
	readStoredDisplaySurfaces,
	settledDisplaySurfaceWrite,
	writeStoredDisplaySurfaces,
	type DisplaySurface,
	type DisplaySurfaceState,
} from "./displaySurfaces.ts";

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
	 * How long a blocking extension UI request waits while no client is attached.
	 * A reconnect inside this window replays the request instead. `0` disables the
	 * timeout; default 5 hours.
	 */
	pendingUiGraceMs?: number;
	/**
	 * How long a blocking request waits while a browser is attached. `0` disables
	 * the timeout; default 10 hours so a work day fits.
	 */
	pendingUiOpenTimeoutMs?: number;
	/** How long the "more time?" card waits for an answer. Default 2 minutes. */
	pendingUiMoreTimeMs?: number;
	/** Extra environment for every child; `process.env` is inherited first. */
	env?: Record<string, string | undefined>;
	/** Spawn seam for the Pi RPC child. */
	backend?: PiBackend;
	/** How long deleted sessions stay restorable in the trash. Default 60 s. */
	trashGraceMs?: number;
	/** Model for automatic session labels (`provider/id`); defaults to the session's model. */
	titleModel?: string;
	/** One-shot title call timeout. Default 15 s. */
	titleTimeoutMs?: number;
	/** Automatic respawns after an unexpected child exit before giving up. Default 2. */
	recoveryAttempts?: number;
	/** Delay before each recovery attempt, in order; the last entry repeats. Default [500, 2000]. */
	recoveryBackoffMs?: number[];
	/** A child that ran this long before exiting resets the retry budget. Default 30 s. */
	recoveryResetMs?: number;
	log: (message: string) => void;
}

/** Current extension UI, keyed by the addon's status/widget key. */
interface AddonUiCache {
	statuses: Map<string, string>;
	widgets: Map<string, { placement: "above" | "below"; frame: string }>;
}

interface DirectUiWaiter {
	settled: boolean;
	settle: (result: DirectUiResult) => void;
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
	moreTimer?: NodeJS.Timeout;
	/** Absent on legacy/Pi-origin requests. */
	origin?: "pi" | "direct";
	/** Held HTTP response resolver for a direct panel request. */
	direct?: DirectUiWaiter;
}

interface ReaskAsk {
	record: PendingUiRecord;
	timer: NodeJS.Timeout;
}

interface LiveSession {
	proc: RpcChild;
	info: SessionInfo;
	subs: Set<Subscriber>;
	/** Latest setStatus/setWidget records, replayed to a late subscriber. */
	addonUi?: AddonUiCache;
	/** Unanswered Pi dialogs and direct panels, replayed on reattach. */
	pendingUi?: Map<string, PendingUiRequest>;
	/** Request ids answered or cancelled on this child; a late timeout must not re-add them. */
	resolvedUi?: Set<string>;
	/** Direct-channel request ids issued for this child; late browser answers are ignored. */
	directUiIds?: Set<string>;
	/** Per-child bearer capability for POST /api/extension/ui. */
	capabilityToken?: string;
	/** Non-blocking display surfaces, keyed by surfaceId in MRU order. */
	display?: DisplaySurfaceState;
	/**
	 * Raw `tool_execution_start` frames for calls with no `end` yet, keyed by
	 * `toolCallId` in start order. A client that attaches mid-tool never saw the
	 * original start, and it is not in the JSONL until the result lands, so the
	 * attach path replays these verbatim after the snapshot. Bounded by the number
	 * of concurrently running tools and cleared when the run settles.
	 */
	runningTools?: Map<string, string>;
	/** A timeout prompt is waiting for the agent's YES/NO reply. */
	reaskAsk?: ReaskAsk;
	/** Latest complete `queue_update`, replayed to a late subscriber and on resume. */
	queue?: QueueState;
	/**
	 * Accepted prompts/steers Pi has not echoed or queued yet, in accept order.
	 * Broadcast to every attached socket and replayed as one reset on attach so
	 * tabs converge on the same pending blocks. Bounded: an extension that
	 * consumes a prompt without an echo cannot grow this forever.
	 */
	pendingInputs?: Map<string, PendingInput>;
	/** Effective backend descriptor; the same object as `info.backend`. */
	backend: BackendInfo;
	/** Whether a missing print-titles capability has already been logged. */
	titleCapabilityWarned?: boolean;
	idleTimer?: NodeJS.Timeout;
	branch?: string;
	footerTimer?: NodeJS.Timeout;
	/** Effective command policy, resolved once at attach (or on soft refresh). */
	policy?: CommandPolicy;
	/** Id of the bash command currently running, if any (one at a time per session). */
	bashId?: string;
	/** Timestamp of the assistant message currently streaming (or last done). */
	assistantTs?: number;
	/** Volatile live thinking for the current assistant message, replayed on attach. */
	thinking?: LiveThinkingState;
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

/** In-memory retry budget and waiting sockets for one unexpectedly exited child. */
export interface RecoveryState {
	/** `logicalId ?? id` of the crashed session; the data-dir marker uses the same key. */
	key: string;
	/** Automatic respawns already started for this crash episode. */
	attempts: number;
	/** Last exit time, so a long-lived child gets a fresh budget. */
	lastExitAt: number;
	/** The crashed turn never settled; offer exactly one Continue. */
	interrupted: boolean;
	/** Sockets subscribed to the crashed child; the replacement adopts this Set. */
	subs: Set<Subscriber>;
	/** Last known info, kept for logs and the terminal error state. */
	info: SessionInfo;
	timer?: NodeJS.Timeout;
}

const SESSION_FILE = /\.jsonl$/;
/** Two automatic respawns, then a terminal error. The owner chose this budget. */
const DEFAULT_RECOVERY_BACKOFF = [500, 2000];
const DEFAULT_RECOVERY_RESET_MS = 30_000;
/** The one prompt the user-gated Continue action sends. */
export const CONTINUE_PROMPT = "The previous turn was interrupted. Continue from where you left off.";

export { PENDING_UI_GRACE_MS, PENDING_UI_OPEN_MS } from "./pendingReask.ts";

/** How far back one "load earlier" request may read before it gives up. */
const EARLIER_BYTES_CAP = 4 * 1024 * 1024;
/** Header scan: first line only, bounded so a 17 MB session costs one small read. */
const HEAD_BYTES = 8 * 1024;
/** Name scan: first ~20 lines, plus a bounded tail for sessions renamed later. */
const NAME_HEAD_LINES = 20;
const NAME_TAIL_BYTES = 16 * 1024;
/** Bounded history of issued child tokens so a retired token returns 409, not 401. */
const MAX_SESSION_TOKENS = 1024;

/** Remember a freshly minted per-child token. */
export function issueSessionToken(this: any, token: string, live: LiveSession): void {
	const tokens = this.sessionTokens as Map<string, LiveSession | undefined>;
	tokens.set(token, live);
	while (tokens.size > MAX_SESSION_TOKENS) {
		const oldest = tokens.keys().next().value;
		if (typeof oldest !== "string") break;
		tokens.delete(oldest);
	}
}

/** Revoke a token while keeping it recognizable as a retired capability. */
export function retireSessionToken(this: any, token?: string): void {
	if (!token) return;
	const tokens = this.sessionTokens as Map<string, LiveSession | undefined>;
	if (tokens.has(token)) tokens.set(token, undefined);
}

/** Classify a bearer token: active child, retired/stopped child, or never issued. */
export function extensionTokenStatus(this: any, token: string): "live" | "gone" | "invalid" {
	const tokens = this.sessionTokens as Map<string, LiveSession | undefined>;
	if (!token || !tokens.has(token)) return "invalid";
	const live = tokens.get(token);
	if (!live || live.capabilityToken !== token) return "gone";
	const current = (live.info.id ? this.live.get(live.info.id) : undefined) ?? this.pendingSession(live.info);
	return current === live ? "live" : "gone";
}

/** Bound the resolved-id memory so a long-lived child cannot grow it forever. */
export function markUiResolved(live: LiveSession, id: string): void {
	live.resolvedUi ??= new Set();
	live.resolvedUi.add(id);
	while (live.resolvedUi.size > 64) live.resolvedUi.delete(live.resolvedUi.values().next().value);
}

/** Resolve the held HTTP response for a direct request, once. */
export function settleDirectRequest(pending: PendingUiRequest, result: DirectUiResult): void {
	pending.direct?.settle(result);
}

function removeUiRecord(this: any, live: LiveSession, id: string): Promise<void> {
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	return removePendingReask(this.pendingWrites, dataDir, pendingUiKey(live.info), id).catch((error: unknown) => {
		this.options.log(`ui request ${id} record removal failed: ${(error as Error).message}`);
	});
}

/** Drop a direct pending request from the browser and settle its HTTP caller cancelled. */
function abandonDirectPending(this: any, live: LiveSession, pending: PendingUiRequest, broadcast: boolean): void {
	const id = String(pending.request.id ?? "");
	markUiResolved(live, id);
	settleDirectRequest(pending, { cancelled: true });
	if (broadcast) this.broadcast(live, frameUiWithdraw(id));
	void removeUiRecord.call(this, live, id);
}

/** The extension aborted its HTTP call: remove the panel, never record a re-ask. */
export function withdrawDirectUi(this: any, live: LiveSession, id: string): void {
	const pending = live.pendingUi?.get(id);
	if (!pending || pending.origin !== "direct") return;
	this.clearPendingUiTimer(pending);
	live.pendingUi.delete(id);
	abandonDirectPending.call(this, live, pending, true);
	void this.refreshAwaitingUser(live);
}

/**
 * Start one direct panel request and hold the HTTP call open until the browser
 * answers, it is withdrawn/aborted, timeout resolves it, or the child goes away.
 * The payload is opaque and forwarded without inspection.
 */
export function requestDirectPanel(
	this: any,
	token: string,
	payload: unknown,
	signal?: AbortSignal,
): Promise<DirectUiResult> {
	const status = extensionTokenStatus.call(this, token);
	if (status === "invalid") throw new DirectUiError(401, "session token required");
	if (status === "gone") throw new DirectUiError(409, "session is not live");
	const tokens = this.sessionTokens as Map<string, LiveSession | undefined>;
	const live = tokens.get(token);
	if (!live) throw new DirectUiError(409, "session is not live");
	if (signal?.aborted) return Promise.resolve({ cancelled: true });

	const id = `direct-${randomUUID()}`;
	const request = { type: "extension_ui_request", id, method: "panel", payload };
	const raw = JSON.stringify(request);
	return new Promise<DirectUiResult>((resolve) => {
		const pending: PendingUiRequest = {
			frame: frameEvent(raw),
			method: "panel",
			request,
			raw,
			startedAt: Date.now(),
			arrivedAt: new Date().toISOString(),
			origin: "direct",
		};
		let removeAbort = () => {};
		const waiter: DirectUiWaiter = {
			settled: false,
			settle(result) {
				if (waiter.settled) return;
				waiter.settled = true;
				removeAbort();
				resolve(result);
			},
		};
		pending.direct = waiter;
		const onAbort = () => withdrawDirectUi.call(this, live, id);
		if (signal) {
			signal.addEventListener("abort", onAbort, { once: true });
			removeAbort = () => signal.removeEventListener("abort", onAbort);
		}
		live.pendingUi ??= new Map();
		live.directUiIds ??= new Set();
		live.directUiIds.add(id);
		while (live.directUiIds.size > 64) live.directUiIds.delete(live.directUiIds.values().next().value);
		live.pendingUi.set(id, pending);
		this.armPendingUiTimer(live, pending);
		this.persistLiveUi(live, pending);
		void this.refreshAwaitingUser(live);
		this.broadcast(live, pending.frame);
		if (signal?.aborted) withdrawDirectUi.call(this, live, id);
	});
}

function requireExtensionLive(this: any, token: string): LiveSession {
	const status = extensionTokenStatus.call(this, token);
	if (status === "invalid") throw new DirectUiError(401, "session token required");
	if (status === "gone") throw new DirectUiError(409, "session is not live");
	const live = (this.sessionTokens as Map<string, LiveSession | undefined>).get(token);
	if (!live) throw new DirectUiError(409, "session is not live");
	return live;
}

function publicDisplaySurface(surface: DisplaySurface): Record<string, unknown> {
	return {
		surfaceId: surface.surfaceId,
		payload: surface.payload,
		...(surface.state !== undefined ? { state: surface.state } : {}),
	};
}

async function ensureDisplaySurfaces(this: any, live: LiveSession): Promise<DisplaySurfaceState> {
	if (live.display) return live.display;
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	const key = displaySurfaceKey(live.info);
	await settledDisplaySurfaceWrite(this.pendingWrites, dataDir, key);
	live.display = await readStoredDisplaySurfaces(dataDir, key);
	return live.display;
}

function persistDisplaySurfaces(this: any, live: LiveSession): Promise<void> {
	if (!live.display) return Promise.resolve();
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	const key = displaySurfaceKey(live.info);
	return writeStoredDisplaySurfaces(this.pendingWrites, dataDir, key, live.display).catch((error: unknown) => {
		this.options.log(`display surface persistence failed for ${key}: ${(error as Error).message}`);
	});
}

function checkDisplayPayload(payload: unknown): void {
	let size: number;
	try {
		size = Buffer.byteLength(JSON.stringify(payload) ?? "", "utf8");
	} catch {
		throw new DirectUiError(400, "surface payload must be JSON serializable");
	}
	if (size > MAX_DISPLAY_PAYLOAD_BYTES) {
		throw new DirectUiError(413, `surface payload is too large (max ${MAX_DISPLAY_PAYLOAD_BYTES / 1024} KiB)`);
	}
}

/** Replay the whole display-surface cache on attach/resume. */
export async function displaySurfaceFrames(this: any, id: string): Promise<string[]> {
	const live = liveBySession(this, id);
	if (!live) return [frameDisplayReset([], null)];
	const state = await ensureDisplaySurfaces.call(this, live);
	return [frameDisplayReset(state.surfaces.map(publicDisplaySurface), state.activeId)];
}

/** Show or replace one non-blocking surface and return after the hub accepts it. */
export async function showDisplaySurface(this: any, token: string, surfaceId: string, payload: unknown): Promise<void> {
	const live = requireExtensionLive.call(this, token);
	checkDisplayPayload(payload);
	const state = await ensureDisplaySurfaces.call(this, live);
	const existing = state.surfaces.some((surface) => surface.surfaceId === surfaceId);
	if (!existing && state.surfaces.length >= MAX_DISPLAY_SURFACES) {
		throw new DirectUiError(409, `too many display surfaces (max ${MAX_DISPLAY_SURFACES})`);
	}
	const surface: DisplaySurface = { surfaceId, payload, updatedAt: new Date().toISOString() };
	state.surfaces = [surface, ...state.surfaces.filter((item) => item.surfaceId !== surfaceId)];
	state.activeId = surfaceId;
	await persistDisplaySurfaces.call(this, live);
	this.broadcast(live, frameDisplayShow(publicDisplaySurface(surface), state.activeId));
}

/** Replace an existing display surface; a missing surface is an error. */
export async function updateDisplaySurface(
	this: any,
	token: string,
	surfaceId: string,
	payload: unknown,
): Promise<void> {
	const live = requireExtensionLive.call(this, token);
	checkDisplayPayload(payload);
	const state = await ensureDisplaySurfaces.call(this, live);
	const index = state.surfaces.findIndex((surface) => surface.surfaceId === surfaceId);
	if (index === -1) throw new DirectUiError(404, `unknown display surface ${surfaceId}`);
	const surface: DisplaySurface = { surfaceId, payload, updatedAt: new Date().toISOString() };
	const next = state.surfaces.slice();
	next[index] = surface;
	state.surfaces = next;
	if (!state.activeId || !state.surfaces.some((item) => item.surfaceId === state.activeId)) {
		state.activeId = state.surfaces[0]?.surfaceId ?? null;
	}
	await persistDisplaySurfaces.call(this, live);
	this.broadcast(live, frameDisplayShow(publicDisplaySurface(surface), state.activeId));
}

/** Delete one display surface; deleting a missing id is an idempotent success. */
export async function deleteDisplaySurface(this: any, token: string, surfaceId: string): Promise<void> {
	const live = requireExtensionLive.call(this, token);
	const state = await ensureDisplaySurfaces.call(this, live);
	const index = state.surfaces.findIndex((surface) => surface.surfaceId === surfaceId);
	if (index === -1) return;
	state.surfaces = state.surfaces.filter((surface) => surface.surfaceId !== surfaceId);
	if (state.activeId === surfaceId) state.activeId = state.surfaces[0]?.surfaceId ?? null;
	await persistDisplaySurfaces.call(this, live);
	this.broadcast(live, frameDisplayDelete(surfaceId, state.activeId));
}

/** Browser switcher: make one cached surface active and move it to MRU front. */
export async function selectDisplaySurface(this: any, id: string, surfaceId: string): Promise<void> {
	const live = liveBySession(this, id);
	if (!live) throw new Error(`session ${id} is not attached`);
	const state = await ensureDisplaySurfaces.call(this, live);
	const target = state.surfaces.find((surface) => surface.surfaceId === surfaceId);
	if (!target) throw new Error(`unknown display surface ${surfaceId}`);
	state.surfaces = [target, ...state.surfaces.filter((surface) => surface.surfaceId !== surfaceId)];
	state.activeId = surfaceId;
	await persistDisplaySurfaces.call(this, live);
	this.broadcast(live, frameDisplayActive(surfaceId));
}

/** Keep browser-reported input state in the cache and on disk. */
export async function displayDraft(this: any, id: string, surfaceId: string, draft: unknown): Promise<void> {
	const live = liveBySession(this, id);
	if (!live) return;
	let size: number;
	try {
		size = JSON.stringify(draft ?? null).length;
	} catch {
		return;
	}
	if (size > MAX_UI_DRAFT_CHARS) return;
	const state = await ensureDisplaySurfaces.call(this, live);
	const index = state.surfaces.findIndex((surface) => surface.surfaceId === surfaceId);
	if (index === -1) return;
	const surface = state.surfaces[index];
	const next = state.surfaces.slice();
	next[index] = { ...surface, state: draft };
	state.surfaces = next;
	void persistDisplaySurfaces.call(this, live);
	this.broadcast(live, frameDisplayState(surfaceId, draft));
}

/** Deliver a display-surface action to the agent: steer when busy, prompt when idle. */
export async function displayAction(this: any, id: string, surfaceId: string, value: unknown): Promise<void> {
	const live = liveBySession(this, id);
	if (!live) throw new Error(`session ${id} is not attached`);
	const state = await ensureDisplaySurfaces.call(this, live);
	if (!state.surfaces.some((surface) => surface.surfaceId === surfaceId)) {
		throw new Error(`unknown display surface ${surfaceId}`);
	}
	const text = formatDisplayActionPrompt(surfaceId, value);
	const behavior = live.info.state === "busy" ? "steer" : undefined;
	await this.prompt(live.info.id, text, behavior);
}

/** Drop the in-memory display surfaces and tell subscribers to reset. */
export function resetDisplaySurfaces(this: any, live: LiveSession): void {
	live.display = emptyDisplaySurfaceState();
	this.broadcast(live, frameDisplayReset([], null));
}

/** Session end/archive/delete/rekey: remove the persisted cache and in-memory copy. */
export async function clearDisplaySurfaces(this: any, id: string, keyOverride?: string): Promise<void> {
	const live = liveBySession(this, id);
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	const key = keyOverride ?? (live ? displaySurfaceKey(live.info) : id);
	if (live) resetDisplaySurfaces.call(this, live);
	await clearStoredDisplaySurfaces(this.pendingWrites, dataDir, key);
}

export async function create(
	this: any,
	cwd: string,
	name?: string,
	worktree?: CreateWorktreeRequest,
): Promise<SessionInfo> {
	const requested = normalizeWorktreeRequest(worktree);
	const created = requested ? await createWorktree(cwd, requested) : undefined;
	return await this.spawn({
		cwd: created?.path ?? cwd,
		worktree: created,
		args: ["--mode", "rpc", "--session-dir", this.options.sessionsDir, ...(name ? ["--name", name] : [])],
	});
}

export async function attach(this: any, id: string): Promise<SessionInfo> {
	// A user attach supersedes a pending automatic retry: there is no reason to
	// spawn a second child in the backoff window.
	this.cancelRecovery(id);
	const existing = this.live.get(id);
	if (existing) return existing.info;
	const found = (await this.scan()).find((entry) => entry.header.id === id);
	if (found) {
		const record = await this.findRecord(id);
		const info = await this.spawn({
			cwd: found.header.cwd,
			logicalId: record?.logicalId,
			createdAt: record?.createdAt,
			worktree: record?.worktree,
			args: ["--mode", "rpc", "--session-dir", this.options.sessionsDir, "--session", found.path],
		});
		await this.applyStoredInterruption(this.live.get(info.id));
		return info;
	}

	// No JSONL: an index-only session. Pi always allocates a fresh id at the
	// recorded path, so the caller follows the new id (`opened` on the socket).
	const record = await this.findRecord(id);
	if (!record) throw new Error(`unknown session ${id}`);
	const name = record.name ? ["--name", record.name] : [];
	const args = record.sessionFile
		? ["--mode", "rpc", "--session-dir", this.options.sessionsDir, "--session", record.sessionFile, ...name]
		: ["--mode", "rpc", "--session-dir", this.options.sessionsDir, ...name];
	const info = await this.spawn({
		cwd: record.cwd,
		logicalId: record.logicalId,
		createdAt: record.createdAt,
		worktree: record.worktree,
		args,
	});
	await this.applyStoredInterruption(this.live.get(info.id));
	return info;
}

/**
 * Replace one idle session's child with a fresh spawn from its JSONL, using the
 * daemon's current `piBin`/env. The replacement is started first; the
 * old child is closed only after `spawn` has installed the new live entry, so a
 * failed spawn leaves the old one serving. Subscribers move with the session.
 */
export async function respawnSession(this: any, id: string): Promise<SessionInfo> {
	const previous =
		this.live.get(id) ??
		[...this.live.values()].find((live: LiveSession) => live.info.id === id || live.info.logicalId === id);
	if (!previous || previous.info.id === "") throw new Error(`session ${id} is not attached`);
	if (previous.info.state !== "idle") {
		throw new Error(`session ${id} is ${previous.info.state}; respawn requires idle`);
	}
	if (previous.pendingUi && previous.pendingUi.size > 0) {
		throw new Error(`session ${id} has a pending UI request; respawn requires idle`);
	}
	if (previous.bashId) {
		throw new Error(`session ${id} is running a bash command; respawn requires idle`);
	}

	const record = await this.findRecord(previous.info.logicalId ?? previous.info.id);
	const sessionFile = previous.info.sessionFile ?? record?.sessionFile;
	if (!sessionFile) throw new Error(`session ${id} has no JSONL to reattach from`);

	const info = await this.spawn({
		cwd: previous.info.cwd,
		logicalId: previous.info.logicalId,
		createdAt: record?.createdAt,
		worktree: previous.info.worktree ?? record?.worktree,
		args: ["--mode", "rpc", "--session-dir", this.options.sessionsDir, "--session", sessionFile],
		keepPrevious: true,
	});

	const replacement = this.live.get(info.id);
	if (replacement) {
		// The old subscriber closures unsubscribe through their own `live.subs`
		// Set, so share that exact Set instead of copying its members.
		replacement.subs = previous.subs;
		this.emitStatus(replacement);
	}
	this.clearIdle(previous);
	this.clearPendingUi(previous);
	await previous.proc.close().catch(() => {});
	this.options.log(`respawned ${info.id} with ${this.options.piBin}`);
	return info;
}

// ------------------------------------------------------------------ recovery

/** The live entry for either a Pi id or the stable logical id. */
function liveBySession(hub: any, id: string): LiveSession | undefined {
	return hub.live.get(id) ?? [...hub.live.values()].find((entry: LiveSession) => entry.info.logicalId === id);
}

/**
 * An exit is a crash for recovery purposes when a turn, a tool, a bash command
 * or a blocking dialog was still in flight. Child state is authoritative here:
 * the JSONL cannot tell a crash from a turn Pi had just finished.
 */
function isUnsettled(live: LiveSession): boolean {
	return (
		live.info.state === "busy" ||
		live.thinking?.active === true ||
		Boolean(live.bashId) ||
		(live.pendingUi?.size ?? 0) > 0 ||
		(live.runningTools?.size ?? 0) > 0
	);
}

/**
 * Record an unexpected child exit and start the bounded retry. The live entry is
 * already gone; the waiting sockets move to the replacement once it spawns.
 */
export function noteUnexpectedExit(this: any, live: LiveSession, unsettled: boolean, reason: string): void {
	const key = interruptedKey(live.info);
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	if (unsettled) {
		void writeInterrupted(this.pendingWrites, dataDir, key, reason).catch((error: unknown) => {
			this.options.log(`interrupted marker write failed for ${key}: ${(error as Error).message}`);
		});
	}
	const previous = this.recoveries.get(key) as RecoveryState | undefined;
	const now = Date.now();
	const resetMs = this.options.recoveryResetMs ?? DEFAULT_RECOVERY_RESET_MS;
	const attempts = previous && now - previous.lastExitAt <= resetMs ? previous.attempts : 0;
	const interrupted = unsettled || previous?.interrupted === true;
	const state: RecoveryState = {
		key,
		attempts,
		lastExitAt: now,
		interrupted,
		subs: live.subs,
		info: {
			...live.info,
			state: "error",
			...(interrupted ? { interrupted: true } : {}),
		},
	};
	this.recoveries.set(key, state);
	this.scheduleRecoveryAttempt(state);
}

/** Start the next bounded attempt, or stop for good when the budget is spent. */
export function scheduleRecoveryAttempt(this: any, state: RecoveryState): void {
	if (state.timer) clearTimeout(state.timer);
	const backoffs: number[] = this.options.recoveryBackoffMs ?? DEFAULT_RECOVERY_BACKOFF;
	const limit = this.options.recoveryAttempts ?? Math.max(1, backoffs.length);
	if (state.attempts >= limit) {
		state.timer = undefined;
		this.options.log(`recovery stopped for ${state.key}: ${state.attempts} automatic attempt(s) used`);
		const frame = frameError("pi keeps exiting; automatic recovery stopped");
		for (const sub of state.subs) {
			try {
				sub(frame);
			} catch {
				state.subs.delete(sub);
			}
		}
		return;
	}
	const delay = backoffs[Math.min(state.attempts, backoffs.length - 1)] ?? 500;
	state.attempts += 1;
	state.timer = setTimeout(() => {
		state.timer = undefined;
		void this.attemptRecovery(state.key).catch((error: unknown) => {
			this.options.log(`recovery failed for ${state.key}: ${(error as Error).message}`);
		});
	}, delay);
	state.timer.unref?.();
}

/**
 * One automatic reattach from the existing JSONL, through the same spawn path as
 * `respawnSession`. The waiting subscribers are adopted by the replacement, so a
 * parked transcript keeps receiving events after the crash.
 */
export async function attemptRecovery(this: any, key: string): Promise<void> {
	const state = this.recoveries.get(key) as RecoveryState | undefined;
	if (!state) return;
	const existing = liveBySession(this, key);
	if (existing) {
		// The user attached during the backoff; never spawn a second child.
		if (state.interrupted) {
			existing.info.interrupted = true;
			this.emitStatus(existing);
		}
		return;
	}
	const record = await this.findRecord(key);
	const sessionFile = record?.sessionFile;
	if (!record || !sessionFile || !(await pathExists(sessionFile))) {
		this.recoveries.delete(key);
		this.options.log(`not recovering ${key}: its session file is gone`);
		return;
	}
	try {
		const info = await this.spawn({
			cwd: record.cwd,
			logicalId: record.logicalId,
			createdAt: record.createdAt,
			worktree: record.worktree,
			args: ["--mode", "rpc", "--session-dir", this.options.sessionsDir, "--session", sessionFile],
		});
		const replacement = this.live.get(info.id);
		if (replacement) {
			replacement.subs = state.subs;
			if (state.interrupted) replacement.info.interrupted = true;
			this.emitStatus(replacement);
		}
		state.info = info;
		this.options.log(`recovered ${key} after an unexpected exit`);
		void this.list()
			.then((infos: SessionInfo[]) => this.broadcastList(infos))
			.catch(() => {});
	} catch (error) {
		this.options.log(`recovery spawn failed for ${key}: ${(error as Error).message}`);
		state.lastExitAt = Date.now();
		this.scheduleRecoveryAttempt(state);
	}
}

/** Drop any pending automatic retry for a Pi id or logical id. */
export function cancelRecovery(this: any, id: string): void {
	for (const [key, state] of this.recoveries) {
		if (key === id || state.info.id === id || state.info.logicalId === id) {
			if (state.timer) clearTimeout(state.timer);
			this.recoveries.delete(key);
		}
	}
}

/** Leave the board (archive/delete): no retry and no marker may survive. */
export async function discardRecovery(this: any, id: string): Promise<void> {
	const live = liveBySession(this, id);
	const key = live ? interruptedKey(live.info) : id;
	this.cancelRecovery(id);
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	await removeInterrupted(this.pendingWrites, dataDir, key).catch((error: unknown) => {
		this.options.log(`interrupted marker removal failed for ${key}: ${(error as Error).message}`);
	});
}

/**
 * A prompt or an explicit Continue settles the interrupted turn: clear the live
 * flag and the persisted marker synchronously, so two Continue frames can never
 * both send a prompt.
 */
export function clearInterrupted(this: any, id: string): void {
	const live = liveBySession(this, id);
	const key = live ? interruptedKey(live.info) : id;
	const state = this.recoveries.get(key) as RecoveryState | undefined;
	const wasInterrupted = live?.info.interrupted === true || state?.interrupted === true;
	if (!wasInterrupted) return;
	if (state) state.interrupted = false;
	if (live?.info.interrupted) {
		delete live.info.interrupted;
		this.emitStatus(live);
	}
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	void removeInterrupted(this.pendingWrites, dataDir, key).catch((error: unknown) => {
		this.options.log(`interrupted marker removal failed for ${key}: ${(error as Error).message}`);
	});
}

/** Put a persisted marker back on a newly attached child. */
export async function applyStoredInterruption(this: any, live: LiveSession | undefined): Promise<void> {
	if (!live || live.info.id === "") return;
	const key = interruptedKey(live.info);
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	await settledInterruptedWrite(this.pendingWrites, dataDir, key);
	const record = await readInterrupted(dataDir, key);
	if (!record) return;
	if (this.live.get(live.info.id) !== live) return;
	live.info.interrupted = true;
	this.emitStatus(live);
}

/**
 * User-gated continuation. Exactly one prompt is sent; a second frame is refused
 * because the first cleared the marker synchronously. The user may continue a
 * session whose automatic retries were exhausted, which attaches it once.
 */
export async function continueSession(this: any, id: string): Promise<void> {
	let live = liveBySession(this, id);
	if (!live) {
		// Only an interrupted crash may attach here. A plain Continue on a
		// non-interrupted id must not become an implicit spawn path.
		const state =
			(this.recoveries.get(id) as RecoveryState | undefined) ??
			[...this.recoveries.values()].find((entry: RecoveryState) => entry.info.id === id);
		if (!state?.interrupted && !(await hasStoredInterruption(this, id))) {
			throw new Error("session has no interrupted turn to continue");
		}
		this.cancelRecovery(id);
		const info = await this.attach(id);
		live = this.live.get(info.id);
	}
	if (!live) throw new Error(`session ${id} is not attached`);
	const key = interruptedKey(live.info);
	const state = this.recoveries.get(key) as RecoveryState | undefined;
	if (live.info.interrupted !== true && state?.interrupted !== true) {
		throw new Error("session has no interrupted turn to continue");
	}
	this.clearInterrupted(id);
	await this.prompt(id, CONTINUE_PROMPT);
}

/** True when the data dir still carries an interrupted marker for this session. */
async function hasStoredInterruption(hub: any, id: string): Promise<boolean> {
	const record = await hub.findRecord(id);
	if (!record) return false;
	const dataDir = hub.options.dataDir ?? dirname(hub.options.sessionsDir);
	await settledInterruptedWrite(hub.pendingWrites, dataDir, record.logicalId);
	return Boolean(await readInterrupted(dataDir, record.logicalId));
}

export async function stop(this: any, id: string): Promise<SessionInfo> {
	// An intentional stop never recovers.
	this.cancelRecovery(id);
	const live = this.live.get(id);
	if (!live) {
		const known = (await this.list()).find((info) => info.id === id);
		if (!known) throw new Error(`unknown session ${id}`);
		return known;
	}
	this.clearIdle(live);
	this.clearPendingUi(live);
	this.retireSessionToken(live.capabilityToken);
	this.live.delete(id);
	live.info.state = "stopped";
	live.info.peers = [];
	// Stopping must not drop a name that only the live session knows about.
	// Keep the index as the durable copy; the JSONL is authoritative when it
	// actually carries a session_info name.
	await this.persistName(live);
	await live.proc.close();
	await this.refreshAwaitingUser(live);
	this.emitStatus(live);
	this.broadcast(live, frameStatus(live.info));
	await this.refreshPeers();
	return live.info;
}

export function announceRestart(this: any): void {
	const frame = frameRestarting();
	for (const live of this.live.values()) this.broadcast(live, frame);
}

export async function shutdown(this: any): Promise<void> {
	for (const key of [...this.recoveries.keys()]) this.cancelRecovery(key);
	await Promise.all([...this.live.keys()].map((id) => this.stop(id).catch(() => {})));
	// Do not leave a version probe writing into a fixture directory after the
	// hub is gone; failures are already handled inside each cached promise.
	const probes = this.backendVersionProbes as Map<string, Promise<PiVersionInfo | undefined>> | undefined;
	if (probes?.size) await Promise.allSettled([...probes.values()]);
}

/**
 * Cached effective Pi version for one command path (success and failure stay
 * cached for the daemon lifetime). The models.json guard awaits this before
 * spawn only when the config has version-sensitive entries.
 */
export function cachedBackendVersion(this: any, command: string): Promise<PiVersionInfo | undefined> {
	const cache = this.backendVersionProbes as Map<string, Promise<PiVersionInfo | undefined>>;
	let pending = cache.get(command);
	if (!pending) {
		const customProbe = this.options.versionProbe as ((cmd: string) => Promise<string | undefined>) | undefined;
		pending = Promise.resolve()
			.then(() => {
				if (customProbe) {
					return customProbe(command).then((value) => {
						if (typeof value !== "string" || !value.trim()) return undefined;
						const info = parseVersionOutput(value.trim());
						return info.piVersion ? info : { piVersion: value.trim() };
					});
				}
				return probePiCommandVersion({
					command,
					env: this.options.env,
					dataDir: this.options.dataDir,
					timeoutMs: this.options.versionProbeTimeoutMs,
				}).then((info) => {
					if (!info?.piVersion) {
						this.options.log(`pi version probe failed for ${command}: no version reported`);
						return undefined;
					}
					return info;
				});
			})
			.catch((error: unknown) => {
				this.options.log(`pi version probe failed for ${command}: ${(error as Error).message}`);
				return undefined;
			});
		cache.set(command, pending);
	}
	return pending;
}

/** Run the cached version probe when the version is not known yet. */
export function applyVersionProbe(this: any, live: LiveSession): void {
	const backend = live.info.backend ?? live.backend;
	if (!backend || backend.piVersion) return;
	const command = backend.command;
	void cachedBackendVersion.call(this, command).then((version: PiVersionInfo | undefined) => {
		if (!version?.piVersion) return;
		const current = live.info.backend;
		if (!current || current.piVersion) return;
		current.piVersion = version.piVersion;
		if (version.distribution) current.distribution = version.distribution;
		current.versionSource = "probe";
		refreshBackendCompatibility(current, current.piVersion);
		if (this.live.get(live.info.id) === live) this.emitStatus(live);
	});
}

export async function spawn(
	this: any,
	input: {
		cwd: string;
		args: string[];
		logicalId?: string;
		createdAt?: string;
		worktree?: WorktreeInfo;
		/** Keep a replaced child alive until the caller has committed the swap. */
		keepPrevious?: boolean;
	},
): Promise<SessionInfo> {
	const started = Date.now();
	const logicalId = input.logicalId ?? (await this.freshLogicalId());
	let resolveState!: (info: SessionInfo) => void;
	let rejectState!: (error: Error) => void;
	const ready = new Promise<SessionInfo>((resolve, reject) => {
		resolveState = resolve;
		rejectState = reject;
	});
	// The policy read below can fail before this promise is awaited; keep the
	// later `onExit` rejection from becoming an unhandled rejection.
	ready.catch(() => {});

	const worktree = input.worktree ?? (await detectWorktree(input.cwd));
	const repo = worktree?.repo ?? (await detectRepo(input.cwd));
	const command = this.options.piBin;
	if (this.options.piPin) await this.options.piPin.beforeSpawn(command);
	const modelScan = await scanModelsConfig({ ...process.env, ...this.options.env });
	let probedVersion: PiVersionInfo | undefined;
	if (modelScan.guarded.length > 0) probedVersion = await cachedBackendVersion.call(this, command);
	const compatibility = evaluateModelsCompatibility(modelScan, probedVersion?.piVersion);
	if (compatibility.status === "blocked") {
		throw new Error(modelsGuardError(compatibility, command, probedVersion?.piVersion));
	}
	logModelsCompatibilityWarnings(this.options.log, compatibility);
	const backend: BackendInfo = {
		kind: "rpc",
		command,
		capabilities: baselineCapabilities(),
		compatibility,
		...(probedVersion?.piVersion
			? {
					piVersion: probedVersion.piVersion,
					versionSource: "probe" as const,
					...(probedVersion.distribution ? { distribution: probedVersion.distribution } : {}),
				}
			: {}),
	};
	rememberModelsScan(backend, modelScan);
	const info: SessionInfo = {
		id: "",
		logicalId,
		cwd: input.cwd,
		state: "starting",
		peers: [],
		backend,
		...(repo ? { repo } : {}),
		...(worktree ? { worktree } : {}),
		lastActivity: started,
	};

	const sessionToken = randomBytes(32).toString("hex");
	const pendingLiveKey = pendingKey(sessionToken);
	const proc = (this.options.backend ?? piRpcBackend).create({
		command,
		args: [...input.args, ...this.options.extraPiArgs],
		cwd: input.cwd,
		env: {
			...this.options.env,
			PIXIP_SESSION_ID: logicalId,
			PIXIP_SESSION_TOKEN: sessionToken,
			PIXIP_INSIDE: "1",
			...(this.options.dataDir ? { PIXIP_DATA_DIR: this.options.dataDir } : {}),
			...(this.childDaemonUrl ? { PIXIP_DAEMON_URL: this.childDaemonUrl } : {}),
			PIXIP_PUBLIC_URL: this.publicUrl,
			...(this.inboxToken ? { PIXIP_INBOX_TOKEN: this.inboxToken } : {}),
		},
		dataDir: this.options.dataDir,
		onRecord: (raw, record) => this.onRecord(info, raw, record),
		onStderr: (chunk) => this.options.log(`[pi ${input.cwd}] ${chunk.trimEnd()}`),
		onExit: (code, signal) => {
			const live = this.live.get(info.id);
			if (live?.proc === proc) {
				const reason = `${code ?? signal}`;
				// Capture child state before clearing it: this is the only place the hub
				// knows whether a turn was still in flight when the child died.
				const unsettled = isUnsettled(live);
				this.live.delete(info.id);
				this.clearIdle(live);
				this.clearPendingUi(live);
				this.retireSessionToken(live.capabilityToken);
				live.info.state = "error";
				if (unsettled) live.info.interrupted = true;
				this.broadcast(live, frameError(`pi exited (${reason})`));
				this.emitStatus(live);
				this.noteUnexpectedExit(live, unsettled, reason);
				void this.refreshAwaitingUser(live);
				void this.refreshPeers().catch(() => {});
			}
			rejectState(new Error(`pi exited during startup (${code ?? signal})`));
		},
	});

	const live: LiveSession = {
		proc,
		info,
		subs: new Set(),
		backend,
		capabilityToken: sessionToken,
	};
	// Register before the first command so records that arrive early find it.
	this.live.set(pendingLiveKey, live);
	this.issueSessionToken(sessionToken, live);

	let state: {
		sessionId?: string;
		sessionFile?: string;
		sessionName?: string;
		model?: { id?: string };
		thinkingLevel?: string;
		messageCount?: number;
		isStreaming?: boolean;
	};
	try {
		state = (await proc.command({ type: "get_state" })) as typeof state;
	} catch (error) {
		// A child that never answered is not a session: drop the pending entry
		// and close the pipe so a failed create rejects instead of leaking it.
		this.live.delete(pendingLiveKey);
		this.retireSessionToken(sessionToken);
		await proc.close().catch(() => {});
		throw error;
	}

	if (backend.compatibility?.status === "blocked") {
		this.live.delete(pendingLiveKey);
		this.retireSessionToken(sessionToken);
		await proc.close().catch(() => {});
		throw new Error(modelsGuardError(backend.compatibility, command, backend.piVersion));
	}
	if (!state.sessionId) {
		this.live.delete(pendingLiveKey);
		this.retireSessionToken(sessionToken);
		await proc.close().catch(() => {});
		throw new Error("pi did not report a session id");
	}
	info.id = state.sessionId;
	info.sessionFile = state.sessionFile;
	info.name = state.sessionName;
	info.model = state.model?.id;
	info.thinkingLevel = state.thinkingLevel;
	info.messageCount = state.messageCount;
	info.state = state.isStreaming ? "busy" : "idle";
	info.lastActivity = Date.now();
	const existing = await this.findRecord(logicalId);
	live.nameSource = existing?.nameSource;
	if (info.name !== undefined) {
		live.nameSource = existing?.name === info.name ? existing.nameSource : "manual";
	}

	// Resolve the command policy before the session is usable: a malformed
	// config fails the attach with the file path instead of silently allowing
	// or blocking commands. Read once per attach; a soft refresh re-resolves.
	try {
		live.policy = await resolveSessionPolicy({
			dataDir: this.options.dataDir ?? dirname(this.options.sessionsDir),
			cwd: info.cwd,
			cli: this.options.cliCommands,
			log: this.options.log,
		});
	} catch (error) {
		this.live.delete(pendingLiveKey);
		this.retireSessionToken(sessionToken);
		await proc.close();
		throw error;
	}

	this.live.delete(pendingLiveKey);
	const previous = this.live.get(info.id);
	if (previous && previous !== live) this.retireSessionToken(previous.capabilityToken);
	if (previous && !input.keepPrevious) await previous.proc.close();
	this.live.set(info.id, live);
	{
		const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
		const key = displaySurfaceKey(info);
		await settledDisplaySurfaceWrite(this.pendingWrites, dataDir, key);
		live.display = await readStoredDisplaySurfaces(dataDir, key);
	}

	// Persist the logical -> Pi id mapping. A broken index must never take a
	// session down, so a failed write is only logged.
	await this.upsertIndex(info, logicalId, input.createdAt, live.nameSource).catch((error: unknown) => {
		this.options.log(`session index write failed: ${(error as Error).message}`);
	});

	this.options.log(`attached ${info.id} (${info.cwd}) in ${Date.now() - started}ms`);
	await this.refreshPeers();
	// A recorded re-ask belongs to this logical session even after a reattach.
	await this.refreshAwaitingUser(live);
	this.emitStatus(live);
	// Probe asynchronously after startup so cold attach stays fast.
	if (!live.info.backend?.piVersion) applyVersionProbe.call(this, live);
	if (info.state === "idle") this.scheduleIdle(live);
	resolveState(info);
	return await ready;
}

export function onRecord(this: any, info: SessionInfo, raw: string, record: unknown): void {
	const live = this.live.get(info.id);
	const target = live ?? this.pendingSession(info);
	if (!target) return;
	const typed = record as {
		type?: string;
		id?: unknown;
		name?: string;
		message?: unknown;
		assistantMessageEvent?: LiveThinkingEvent;
		toolCallId?: unknown;
		toolName?: unknown;
		steering?: unknown;
		followUp?: unknown;
		method?: string;
		statusKey?: string;
		statusText?: unknown;
		widgetKey?: string;
		widgetLines?: unknown;
		widgetPlacement?: string;
	};
	// Stamp the entry identity once, before the status bookkeeping below.
	const key = coverageKey(target, typed);

	switch (typed.type) {
		case "agent_start":
			// A new run cannot inherit a tool from an aborted turn; a stale start
			// would otherwise replay as a phantom running card.
			target.runningTools?.clear();
			target.info.state = "busy";
			this.clearIdle(target);
			this.emitStatus(target);
			break;
		case "agent_settled":
			// No tool survives its run: drop unresolved starts so an idle or stopped
			// session never replays a card for a call that is no longer running.
			target.runningTools?.clear();
			target.info.state = "idle";
			target.info.lastActivity = Date.now();
			this.emitStatus(target);
			this.scheduleFooter(target);
			this.scheduleIdle(target);
			if (target.titleAwaitingMessage) {
				// No expanded user message (for example an extension command that
				// only notified): fall back to the command text once the run settles.
				const prompt = target.titlePrompt;
				target.titleAwaitingMessage = false;
				target.titlePrompt = undefined;
				if (prompt && !target.info.name) void this.autoLabel(target, prompt, true);
			}
			if (target.titlePending) {
				const prompt = target.titlePending;
				target.titlePending = undefined;
				if (!target.info.name) void this.autoLabel(target, prompt, true);
			}
			break;
		case "session_info_changed":
			if (target.info.name !== typed.name) target.nameSource = "manual";
			target.info.name = typed.name;
			this.emitStatus(target);
			void this.persistName(target);
			break;
		case "message_start": {
			const message = typed.message as { role?: string; content?: unknown } | undefined;
			// Pi's user echo is the delivery point: retire the oldest accepted input
			// with the same text before the raw frame reaches the clients, so a tab
			// never paints the pending block and the real message together.
			if (message?.role === "user") this.reconcilePendingEcho(target, messageText(message));
			// A slash command's result arrives as the first user message, already
			// expanded by Pi. Its text is the prompt the model sees, so label that.
			if (message?.role === "user" && target.titleAwaitingMessage && !target.info.name) {
				target.titleAwaitingMessage = false;
				const prompt = messageText(message).trim() || target.titlePrompt || "";
				target.titlePrompt = undefined;
				if (prompt) void this.autoLabel(target, prompt);
			}
			break;
		}
		case "message_end": {
			const message = typed.message as { role?: string } | undefined;
			if (message?.role === "user") target.info.messageCount = (target.info.messageCount ?? 0) + 1;
			if (message?.role === "assistant") {
				this.noteReaskReply(target, message);
				this.scheduleFooter(target);
			}
			break;
		}
		case "thinking_level_changed": {
			const level = (typed as { level?: string }).level;
			if (level) target.info.thinkingLevel = level;
			this.emitStatus(target);
			this.scheduleFooter(target);
			break;
		}
		case "compaction_end":
			// Automatic compaction changes the context window without a compact RPC
			// response, so the footer has no other update path.
			this.scheduleFooter(target);
			break;
		case "queue_update": {
			// Pi sends the complete queue on every change. Keep the last one so an
			// attach/resume can correct a client that missed the drain while away,
			// and mirror it to the data dir so a respawn or hub restart can restore
			// texts the user already sent. An empty queue removes the record.
			target.queue = readQueue(typed);
			// A queued steer now has an honest chip: retire its pending echo before
			// the queue_update itself is broadcast, so exactly one representation
			// remains on every tab. Identical texts retire in accept order.
			this.reconcilePendingQueue(target, target.queue);
			const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
			void writeStoredQueue(this.pendingWrites, dataDir, queueKey(target.info), target.queue).catch(
				(error: unknown) => {
					this.options.log(
						`queue persistence failed for ${target.info.id || target.info.logicalId}: ${(error as Error).message}`,
					);
				},
			);
			break;
		}
		case "tool_execution_start": {
			// Remember the frame verbatim for the attach replay; the original still
			// broadcasts below, so an already-attached client sees exactly one start.
			const callId = typeof typed.toolCallId === "string" ? typed.toolCallId : "";
			if (callId) {
				target.runningTools ??= new Map();
				target.runningTools.set(callId, frameEvent(raw));
			}
			break;
		}
		case "tool_execution_end": {
			const callId = typeof typed.toolCallId === "string" ? typed.toolCallId : "";
			if (callId) target.runningTools?.delete(callId);
			break;
		}
		case "extension_ui_request":
			this.cacheAddonUi(target, typed, raw);
			this.cacheBlockingUi(target, typed, raw);
			break;
		default:
			break;
	}

	this.broadcast(target, frameEvent(raw), key, noteLiveThinking(target, typed));
}

/** Normalise a `queue_update` payload to text-only arrays. */
export function readQueue(record: { steering?: unknown; followUp?: unknown }): QueueState {
	const texts = (value: unknown): string[] =>
		Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
	return { steering: texts(record?.steering), followUp: texts(record?.followUp) };
}

/**
 * Current queue for an attached session as `queue_state` frames. Always returns
 * one frame, even for an empty or unknown session, so a resume can clear stale
 * chips instead of leaving the client's cached copy in place.
 *
 * A live child that reports an empty queue is not the whole story after a
 * respawn or hub restart: the persisted record holds the texts Pi never ran. It
 * is loaded into the same cache so the clear (X) answer can still restore them.
 */
export async function queueFrames(this: any, id: string): Promise<string[]> {
	const live = this.live.get(id) ?? [...this.live.values()].find((entry: LiveSession) => entry.info.logicalId === id);
	if (!live) return [frameQueueState({ steering: [], followUp: [] })];
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	const key = queueKey(live.info);
	// A queue_update may still be landing on disk; read after that write so an
	// attach cannot resurrect an older record.
	await settledQueueWrite(this.pendingWrites, dataDir, key);
	if (!live.queue || (live.queue.steering.length === 0 && live.queue.followUp.length === 0)) {
		const stored = await readStoredQueue(dataDir, key);
		if (stored && (stored.steering.length > 0 || stored.followUp.length > 0)) live.queue = stored;
	}
	return [frameQueueState(readQueue(live.queue ?? {}))];
}

/**
 * Track the current assistant message's thinking for late subscribers. This is a
 * side effect on the attach path only: the original Pi record is still the
 * frame that goes over the socket. Returns the thinking sequence for that frame.
 */
export function noteLiveThinking(
	live: LiveSession,
	record: { type?: string; message?: unknown; assistantMessageEvent?: LiveThinkingEvent },
): number | undefined {
	switch (record.type) {
		case "agent_start":
			live.thinking ??= createLiveThinking();
			resetLiveThinking(live.thinking, true);
			return undefined;
		case "message_start": {
			const message = record.message as { role?: unknown } | undefined;
			if (message?.role !== "assistant") return undefined;
			live.thinking ??= createLiveThinking();
			resetLiveThinking(live.thinking, true);
			return undefined;
		}
		case "message_end": {
			const message = record.message as { role?: unknown } | undefined;
			if (message?.role !== "assistant") return undefined;
			if (live.thinking) resetLiveThinking(live.thinking, false);
			return undefined;
		}
		case "tool_execution_start":
			if (live.thinking) resetLiveThinking(live.thinking, false);
			return undefined;
		case "tool_execution_end":
			// The turn continues after a tool result: the client shows the waiting
			// marker again, and a reconnecting browser should see it too.
			live.thinking ??= createLiveThinking();
			resetLiveThinking(live.thinking, true);
			return undefined;
		case "agent_settled":
			if (live.thinking) resetLiveThinking(live.thinking, false);
			return undefined;
		case "message_update":
			live.thinking ??= createLiveThinking();
			return applyLiveThinkingEvent(live.thinking, record.assistantMessageEvent ?? {});
		default:
			return undefined;
	}
}

/**
 * Raw `tool_execution_start` frames for tools still running in this session, in
 * start order. The attach/resume path replays them after the snapshot so the
 * first paint carries the running card; an unknown or stopped session has none.
 * Frames are the original strings, so this adds no encode/decode to the path.
 */
export function toolFrames(this: any, id: string): string[] {
	const live = this.live.get(id) ?? [...this.live.values()].find((entry: LiveSession) => entry.info.logicalId === id);
	return live?.runningTools ? [...live.runningTools.values()] : [];
}

/**
 * Live state for an attached session, or null when there is no child. A pure
 * in-memory lookup: the server uses it to decide whether a parked socket keeps
 * its event subscription (`idle` only) and to mute one that just went busy.
 */
export function liveState(this: any, id: string): SessionInfo["state"] | null {
	const live = this.live.get(id) ?? [...this.live.values()].find((entry: LiveSession) => entry.info.logicalId === id);
	return live?.info.state ?? null;
}

/** Current live thinking state for a reattaching client, or null before any turn. */
export function liveThinking(this: any, id: string): LiveThinkingSnapshot | null {
	const live = this.live.get(id);
	if (!live?.thinking) return null;
	return readLiveThinking(live.thinking);
}

/** Bound for accepted inputs that are still waiting for Pi's echo or queue. */
export const MAX_PENDING_INPUTS = 32;

function pendingSessionId(live: LiveSession): string {
	return live.info.logicalId ?? live.info.id;
}

/**
 * Register one accepted prompt/steer and broadcast it to every socket attached
 * to the session. The sending client already painted its optimistic block under
 * the same id, so its own `add` is a no-op; other tabs add the block here.
 */
export function acceptPendingInput(
	this: any,
	id: string,
	input: { id?: unknown; text?: unknown; kind?: unknown },
): PendingInput | null {
	const live = this.require(id);
	const requestId = typeof input?.id === "string" ? input.id : "";
	if (!requestId) return null;
	const entry: PendingInput = {
		id: requestId,
		session: pendingSessionId(live),
		text: typeof input.text === "string" ? input.text : "",
		kind: input.kind === "steer" ? "steer" : "prompt",
		at: Date.now(),
	};
	live.pendingInputs ??= new Map();
	// A repeated id is the same logical send (client retry): replace in place.
	live.pendingInputs.delete(requestId);
	live.pendingInputs.set(requestId, entry);
	while (live.pendingInputs.size > MAX_PENDING_INPUTS) {
		const oldest = live.pendingInputs.keys().next().value;
		if (typeof oldest !== "string") break;
		live.pendingInputs.delete(oldest);
	}
	this.broadcast(live, framePendingInput(entry));
	return entry;
}

/** Retire one accepted input (delivered, queued, rejected or reset). */
export function dropPendingInput(this: any, id: string, requestId: string): boolean {
	const live = this.live.get(id) ?? [...this.live.values()].find((entry: LiveSession) => entry.info.logicalId === id);
	const pending = live?.pendingInputs?.get(requestId);
	if (!live || !pending) return false;
	live.pendingInputs.delete(requestId);
	this.broadcast(live, framePendingInputDone(requestId, pending.session));
	return true;
}

/**
 * Pi's user echo carries text, not our request id. Retire the oldest accepted
 * input that matches the echoed text (owner decision: FIFO for identical text).
 */
export function reconcilePendingEcho(this: any, live: LiveSession, text: string): void {
	const pending = live.pendingInputs;
	if (!pending || pending.size === 0) return;
	const wanted = typeof text === "string" ? text : "";
	let match: PendingInput | undefined;
	for (const entry of pending.values()) {
		if (entry.text === wanted || entry.text.trim() === wanted.trim()) {
			match = entry;
			break;
		}
	}
	if (!match) return;
	pending.delete(match.id);
	this.broadcast(live, framePendingInputDone(match.id, match.session));
}

/** A pending steer that appears in Pi's queue becomes the queue chip instead. */
export function reconcilePendingQueue(this: any, live: LiveSession, queue: QueueState): void {
	const pending = live.pendingInputs;
	if (!pending || pending.size === 0) return;
	const texts = new Set([...queue.steering, ...queue.followUp]);
	for (const entry of [...pending.values()]) {
		if (!texts.has(entry.text) && !texts.has(entry.text.trim())) continue;
		pending.delete(entry.id);
		this.broadcast(live, framePendingInputDone(entry.id, entry.session));
	}
}

/**
 * One reset frame for the attach path: the current accepted inputs replace
 * whatever the client cached, so a reconnect cannot resurrect a delivered block.
 */
export function pendingInputFrames(this: any, id: string): string {
	const live = this.live.get(id) ?? [...this.live.values()].find((entry: LiveSession) => entry.info.logicalId === id);
	if (!live) return framePendingInputs(id, []);
	return framePendingInputs(pendingSessionId(live), [...(live.pendingInputs?.values() ?? [])]);
}

export function cacheBlockingUi(
	this: any,
	live: LiveSession,
	request: { id?: unknown; method?: string },
	raw: string,
): void {
	if (!isBlockingUiMethod(request.method)) return;
	const id = typeof request.id === "string" ? request.id : "";
	if (!id) return;
	let parsed: Record<string, unknown>;
	try {
		parsed = JSON.parse(raw) as Record<string, unknown>;
	} catch {
		parsed = { ...request, type: "extension_ui_request" } as Record<string, unknown>;
	}
	live.pendingUi ??= new Map();
	this.clearPendingUi(live, id);
	const pending: PendingUiRequest = {
		frame: frameEvent(raw),
		method: String(request.method),
		request: parsed,
		raw,
		startedAt: Date.now(),
		arrivedAt: new Date().toISOString(),
		origin: "pi",
	};
	live.pendingUi.set(id, pending);
	this.armPendingUiTimer(live, pending);
	// Persist immediately so a hard restart can still offer the question. The
	// write is fire-and-forget: it must not delay the frame or the first paint.
	this.persistLiveUi(live, pending);
	void this.refreshAwaitingUser(live);
}

/**
 * The on-disk `live` record for one unanswered request. Kept in the existing
 * pending-ui array so the timeout path can replace the same id in place.
 */
function liveUiRecord(live: LiveSession, pending: PendingUiRequest): PendingUiRecord {
	return {
		id: String(pending.request.id ?? ""),
		method: pending.method,
		state: "live",
		...(pending.origin === "direct" ? { origin: "direct" as const } : {}),
		sessionId: live.info.id,
		...(live.info.logicalId ? { logicalId: live.info.logicalId } : {}),
		cwd: live.info.cwd,
		request: pending.request,
		...(pending.draft !== undefined ? { draft: pending.draft } : {}),
		raw: pending.raw,
		startedAt: pending.arrivedAt,
	};
}

/** Bound for an in-progress panel draft; a huge draft must not bloat the record. */
export const MAX_UI_DRAFT_CHARS = 256_000;

/** Write (or refresh) the `live` record for a request that is still unanswered. */
export function persistLiveUi(this: any, live: LiveSession, pending: PendingUiRequest): void {
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	const id = String(pending.request.id ?? "");
	void addPendingReask(this.pendingWrites, dataDir, pendingUiKey(live.info), liveUiRecord(live, pending)).catch(
		(error: unknown) => {
			this.options.log(`ui request ${id} could not be persisted: ${(error as Error).message}`);
		},
	);
}

/**
 * Keep a browser-reported panel draft on the live request and its record. Only
 * an existing record is updated, so a draft arriving after an answer cannot
 * bring the request back.
 */
export function uiDraft(this: any, id: string, requestId: string, draft: unknown): void {
	const live = this.live.get(id) ?? [...this.live.values()].find((entry: LiveSession) => entry.info.logicalId === id);
	const pending = live?.pendingUi?.get(requestId);
	if (!live || !pending) return;
	try {
		if (JSON.stringify(draft ?? null).length > MAX_UI_DRAFT_CHARS) return;
	} catch {
		return;
	}
	pending.draft = draft;
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	void setPendingReaskDraft(this.pendingWrites, dataDir, pendingUiKey(live.info), requestId, draft).catch(
		(error: unknown) => {
			this.options.log(`ui request ${requestId} draft could not be persisted: ${(error as Error).message}`);
		},
	);
}

export function armPendingUiTimers(this: any, live: LiveSession): void {
	for (const pending of live.pendingUi?.values() ?? []) this.armPendingUiTimer(live, pending);
}

export function armPendingUiTimer(this: any, live: LiveSession, pending: PendingUiRequest): void {
	this.clearPendingUiTimer(pending);
	const timeoutMs = live.subs.size > 0 ? this.pendingUiOpenTimeoutMs : this.pendingUiGraceMs;
	if (timeoutMs <= 0) return;
	const remaining = Math.max(0, pending.startedAt + timeoutMs - Date.now());
	for (const [id, entry] of live.pendingUi ?? []) {
		if (entry !== pending) continue;
		pending.timer = setTimeout(() => {
			pending.timer = undefined;
			if (live.pendingUi?.get(id) !== pending) return;
			if (live.subs.size > 0) {
				this.offerMoreTime(live, pending, timeoutMs);
				return;
			}
			live.pendingUi.delete(id);
			void this.expirePendingUi(live, pending, timeoutMs, false);
		}, remaining);
		pending.timer.unref();
		return;
	}
}

export function offerMoreTime(this: any, live: LiveSession, pending: PendingUiRequest, timeoutMs: number): void {
	if (pending.moreTimer) return;
	const record = pending.request;
	const title =
		typeof record.title === "string"
			? record.title
			: typeof record.message === "string"
				? record.message
				: typeof (record.payload as { title?: unknown } | undefined)?.title === "string"
					? String((record.payload as { title?: unknown }).title)
					: pending.method;
	this.options.log(`ui request ${String(record.id ?? "")} reached its timeout; asking for more time`);
	this.broadcast(live, frameNeedTime(String(record.id ?? ""), pending.method, title, timeoutMs));
	pending.moreTimer = setTimeout(() => {
		pending.moreTimer = undefined;
		this.finishMoreTime(live, pending, false);
	}, this.pendingUiMoreTimeMs);
	pending.moreTimer.unref();
}

export function finishMoreTime(
	this: any,
	live: LiveSession,
	pending: PendingUiRequest,
	more: boolean,
	draft?: unknown,
): void {
	if (pending.moreTimer) {
		clearTimeout(pending.moreTimer);
		pending.moreTimer = undefined;
	}
	if (live.pendingUi?.get(String(pending.request.id ?? "")) !== pending) return;
	if (more) {
		pending.startedAt = Date.now();
		pending.arrivedAt = new Date().toISOString();
		this.persistLiveUi(live, pending);
		this.armPendingUiTimer(live, pending);
		this.options.log(`ui request ${String(pending.request.id ?? "")} given more time`);
		return;
	}
	live.pendingUi.delete(String(pending.request.id ?? ""));
	void this.expirePendingUi(live, pending, this.pendingUiOpenTimeoutMs, true, draft);
}

export async function expirePendingUi(
	this: any,
	live: LiveSession,
	pending: PendingUiRequest,
	timeoutMs: number,
	attached: boolean,
	draft?: unknown,
): Promise<void> {
	const id = String(pending.request.id ?? "");
	// The user answered between the timer firing and this call: the record is
	// already gone and a timed-out copy would resurrect an answered request.
	if (live.resolvedUi?.has(id)) return;
	const record: PendingUiRecord = {
		id,
		method: pending.method,
		state: "timedOut",
		...(pending.origin === "direct" ? { origin: "direct" as const } : {}),
		sessionId: live.info.id,
		...(live.info.logicalId ? { logicalId: live.info.logicalId } : {}),
		cwd: live.info.cwd,
		request: pending.request,
		...(draft !== undefined ? { draft } : pending.draft !== undefined ? { draft: pending.draft } : {}),
		raw: pending.raw,
		startedAt: pending.arrivedAt,
		timedOutAt: new Date().toISOString(),
		timeoutMs,
		attached,
	};
	this.options.log(`ui request ${record.id} timed out after ${timeoutMs}ms; cancelling it so pi can settle`);
	// Replace the live record before asking the agent: a crash during the YES/NO
	// window must still recover the question as a re-ask.
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	try {
		await addPendingReask(this.pendingWrites, dataDir, pendingUiKey(live.info), record);
	} catch (error) {
		this.options.log(`ui request ${record.id} timeout record failed: ${(error as Error).message}`);
	}
	if (live.resolvedUi?.has(record.id)) return;
	this.broadcast(live, frameUiTimeout(record.id));
	if (pending.origin === "direct") {
		settleDirectRequest(pending, { cancelled: true });
	} else {
		try {
			live.proc.send({ type: "extension_ui_response", id: record.id, cancelled: true });
		} catch (error) {
			this.options.log(`ui request ${record.id} cancel failed: ${(error as Error).message}`);
		}
	}

	const ask: ReaskAsk = {
		record,
		timer: setTimeout(() => {
			void this.finishReaskAsk(live, ask, true);
		}, this.reaskReplyMs),
	};
	ask.timer.unref();
	this.clearReaskAsk(live);
	live.reaskAsk = ask;
	try {
		await this.prompt(live.info.id, timeoutQuestionPrompt(record), "followUp");
	} catch (error) {
		this.options.log(`ui request ${record.id} timeout prompt failed: ${(error as Error).message}`);
	}
}

export function noteReaskReply(this: any, live: LiveSession, message: unknown): void {
	const ask = live.reaskAsk;
	if (!ask) return;
	const answer = parseReaskReply(messageText(message));
	if (answer === undefined) return;
	void this.finishReaskAsk(live, ask, answer);
}

export async function finishReaskAsk(this: any, live: LiveSession, ask: ReaskAsk, accepted: boolean): Promise<void> {
	if (live.reaskAsk !== ask) return;
	this.clearReaskAsk(live);
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	const key = pendingUiKey(live.info);
	if (live.resolvedUi?.has(ask.record.id)) {
		// The user answered while the timeout question was pending. The answer path
		// already removed the record; re-adding it here would resurrect it.
		this.options.log(`ui request ${ask.record.id} was answered; no re-ask recorded`);
		void this.refreshAwaitingUser(live);
		return;
	}
	if (!accepted) {
		this.options.log(`ui request ${ask.record.id} will not be re-offered on resume`);
		try {
			await removePendingReask(this.pendingWrites, dataDir, key, ask.record.id);
		} catch (error) {
			this.options.log(`ui request ${ask.record.id} record removal failed: ${(error as Error).message}`);
		}
		void this.refreshAwaitingUser(live);
		return;
	}
	try {
		await addPendingReask(this.pendingWrites, dataDir, key, ask.record);
		this.broadcast(live, frameReask(publicReask(ask.record)));
		void this.refreshAwaitingUser(live);
		this.options.log(`ui request ${ask.record.id} recorded for re-ask on resume`);
	} catch (error) {
		this.options.log(`ui request ${ask.record.id} could not be recorded: ${(error as Error).message}`);
	}
}

export function clearReaskAsk(this: any, live: LiveSession): void {
	if (!live.reaskAsk) return;
	clearTimeout(live.reaskAsk.timer);
	live.reaskAsk = undefined;
}

export async function pendingReasks(this: any, id: string): Promise<ReturnType<typeof publicReask>[]> {
	const live = this.live.get(id);
	if (!live) return [];
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	const records = recoverablePendingReasks(await readPendingReasks(dataDir, pendingUiKey(live.info)));
	// A request the live child still holds is replayed from `pendingUi` on
	// subscribe; offering its record too would double-show the same dialog.
	return records.filter((record) => !live.pendingUi?.has(record.id)).map(publicReask);
}

export function moreTime(this: any, id: string, requestId: string, more: boolean, draft?: unknown): void {
	const live = this.require(id);
	const pending = live.pendingUi?.get(requestId);
	if (!pending) return;
	this.finishMoreTime(live, pending, more, draft);
}

export async function reask(this: any, id: string, requestId: string, action: string): Promise<void> {
	const live = this.require(id);
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	const key = pendingUiKey(live.info);
	const records = await readPendingReasks(dataDir, key);
	const record = records.find((entry) => entry.id === requestId);
	if (!record) throw new Error(`unknown timed-out request ${requestId}`);
	if (action === "dismiss") {
		await removePendingReask(this.pendingWrites, dataDir, key, requestId);
		void this.refreshAwaitingUser(live);
		return;
	}
	if (action !== "ask") throw new Error(`unknown re-ask action ${action}`);
	await this.prompt(id, reaskPrompt(record), "followUp");
	await removePendingReask(this.pendingWrites, dataDir, key, requestId);
	void this.refreshAwaitingUser(live);
}

/**
 * Keep `awaitingUser` in sync with the live pending-UI cache and the on-disk
 * re-ask records. A change refreshes the session header (status) and the
 * dashboard rows (sessions), so neither needs a reload to notice.
 */
export async function refreshAwaitingUser(this: any, live: LiveSession): Promise<void> {
	const dataDir = this.options.dataDir ?? dirname(this.options.sessionsDir);
	const key = pendingUiKey(live.info);
	let waiting = (live.pendingUi?.size ?? 0) > 0;
	if (!waiting) waiting = recoverablePendingReasks(await readPendingReasks(dataDir, key)).length > 0;
	// A request may have arrived while the record read was in flight.
	if ((live.pendingUi?.size ?? 0) > 0) waiting = true;
	const changed = waiting !== (live.info.awaitingUser === true);
	if (waiting) live.info.awaitingUser = true;
	else delete live.info.awaitingUser;
	if (!changed) return;
	this.emitStatus(live);
	if (this.watchers.size > 0) this.broadcastList(await this.list());
}

export function clearPendingUi(this: any, live: LiveSession, id?: string): void {
	if (id === undefined && live.reaskAsk) this.clearReaskAsk(live);
	if (!live.pendingUi) return;
	if (id !== undefined) {
		const pending = live.pendingUi.get(id);
		if (!pending) return;
		this.clearPendingUiTimer(pending);
		live.pendingUi.delete(id);
		if (pending.origin === "direct") abandonDirectPending.call(this, live, pending, true);
		return;
	}
	for (const [key, pending] of [...live.pendingUi]) {
		this.clearPendingUiTimer(pending);
		live.pendingUi.delete(key);
		if (pending.origin === "direct") abandonDirectPending.call(this, live, pending, true);
	}
	live.pendingUi.clear();
}

export function clearPendingUiTimer(this: any, pending: PendingUiRequest): void {
	if (pending.timer) clearTimeout(pending.timer);
	pending.timer = undefined;
	if (pending.moreTimer) clearTimeout(pending.moreTimer);
	pending.moreTimer = undefined;
}

export function cacheAddonUi(
	this: any,
	live: LiveSession,
	request: {
		method?: string;
		statusKey?: string;
		statusText?: unknown;
		widgetKey?: string;
		widgetLines?: unknown;
		widgetPlacement?: string;
	},
	raw: string,
): void {
	if (request.method !== "setStatus" && request.method !== "setWidget") return;
	live.addonUi ??= { statuses: new Map(), widgets: new Map() };
	if (request.method === "setStatus") {
		const key = request.statusKey;
		if (typeof key !== "string" || key.length === 0) return;
		if (typeof request.statusText === "string" && request.statusText.length > 0) {
			live.addonUi.statuses.set(key, raw);
		} else {
			live.addonUi.statuses.delete(key);
		}
		return;
	}
	const key = request.widgetKey;
	if (typeof key !== "string" || key.length === 0) return;
	const lines = Array.isArray(request.widgetLines)
		? request.widgetLines.filter((line): line is string => typeof line === "string")
		: [];
	if (lines.length === 0) {
		live.addonUi.widgets.delete(key);
		return;
	}
	live.addonUi.widgets.set(key, {
		placement: request.widgetPlacement === "belowEditor" ? "below" : "above",
		frame: raw,
	});
}

export function pendingSession(this: any, info: SessionInfo): LiveSession | undefined {
	for (const [key, candidate] of this.live) {
		if (isPendingKey(key) && candidate.info === info) return candidate;
	}
	return undefined;
}

export async function footer(this: any, id: string): Promise<FooterData> {
	const live = this.require(id);
	const [stats, state] = await Promise.all([
		live.proc.command({ type: "get_session_stats" }) as Promise<{
			tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
			cost?: number;
			contextUsage?: { percent?: number | null; contextWindow?: number };
		}>,
		live.proc.command({ type: "get_state" }) as Promise<{
			model?: { id?: string; provider?: string; reasoning?: boolean; contextWindow?: number };
			thinkingLevel?: string;
			autoCompactionEnabled?: boolean;
		}>,
	]);
	if (!live.branch) live.branch = await this.gitBranch(live.info.cwd);
	return {
		cwd: live.info.cwd,
		home: process.env["HOME"] ?? "",
		branch: live.branch,
		name: live.info.name,
		tokens: {
			input: stats.tokens?.input ?? 0,
			output: stats.tokens?.output ?? 0,
			cacheRead: stats.tokens?.cacheRead ?? 0,
			cacheWrite: stats.tokens?.cacheWrite ?? 0,
		},
		cost: stats.cost ?? 0,
		context: {
			percent: stats.contextUsage?.percent ?? null,
			window: stats.contextUsage?.contextWindow ?? state.model?.contextWindow ?? 0,
		},
		autoCompact: state.autoCompactionEnabled ?? true,
		model: state.model?.id
			? {
					id: state.model.id,
					provider: state.model.provider ?? "",
					reasoning: Boolean(state.model.reasoning),
				}
			: null,
		thinking: state.thinkingLevel ?? live.info.thinkingLevel ?? "off",
		providerCount: 0,
	};
}

export async function sendFooter(this: any, live: LiveSession): Promise<void> {
	try {
		this.broadcast(live, frameFooter(await this.footer(live.info.id)));
	} catch {
		// a session that is mid-shutdown has no footer to send
	}
}

export function scheduleFooter(this: any, live: LiveSession): void {
	if (live.footerTimer) return;
	live.footerTimer = setTimeout(() => {
		live.footerTimer = undefined;
		void this.sendFooter(this.live.get(live.info.id) ?? live);
	}, 150);
}

export async function refreshPeers(this: any): Promise<void> {
	const byCwd = new Map<string, SessionInfo[]>();
	for (const live of this.live.values()) {
		if (!live.info.id) continue;
		const key = await realCwd(live.info.cwd);
		const list = byCwd.get(key) ?? [];
		list.push(live.info);
		byCwd.set(key, list);
	}
	for (const live of this.live.values()) {
		if (!live.info.id) continue;
		const key = await realCwd(live.info.cwd);
		const peers = (byCwd.get(key) ?? [])
			.filter((other) => other.logicalId !== live.info.logicalId && other.id !== live.info.id)
			.map((other) => ({ id: other.logicalId ?? other.id, name: other.name || "Untitled session" }));
		const before = JSON.stringify(live.info.peers ?? []);
		const after = JSON.stringify(peers);
		live.info.peers = peers;
		if (before !== after && live.subs.size > 0) this.emitStatus(live);
	}
}

export function require(this: any, id: string): LiveSession {
	const live = this.live.get(id);
	if (!live) throw new Error(`session ${id} is not attached`);
	return live;
}

export function broadcast(this: any, live: LiveSession, frame: string, key?: string, seq?: number): void {
	for (const subscriber of live.subs) {
		try {
			subscriber(frame, key, seq);
		} catch {
			live.subs.delete(subscriber);
		}
	}
}

export function emitStatus(this: any, live: LiveSession): void {
	const frame = frameStatus(live.info);
	this.broadcast(live, frame);
	if (this.watchers.size > 0) {
		for (const watcher of this.watchers) {
			try {
				watcher(frame);
			} catch {
				this.watchers.delete(watcher);
			}
		}
	}
}

export function broadcastList(this: any, infos: SessionInfo[]): void {
	if (this.watchers.size === 0) return;
	const frame = frameSessions(infos);
	for (const watcher of this.watchers) {
		try {
			watcher(frame);
		} catch {
			this.watchers.delete(watcher);
		}
	}
}

export function touch(this: any, live: LiveSession): void {
	live.info.lastActivity = Date.now();
	this.clearIdle(live);
}

export function scheduleIdle(this: any, live: LiveSession): void {
	const { idleMs } = this.options;
	if (idleMs <= 0) return;
	this.clearIdle(live);
	live.idleTimer = setTimeout(() => {
		this.options.log(`idle ${idleMs}ms, detaching ${live.info.id}`);
		void this.stop(live.info.id).catch(() => {});
	}, idleMs);
	live.idleTimer.unref();
}

export function clearIdle(this: any, live: LiveSession): void {
	if (live.idleTimer) clearTimeout(live.idleTimer);
	live.idleTimer = undefined;
}
