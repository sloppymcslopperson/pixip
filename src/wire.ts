/**
 * Hub <-> browser wire protocol, version 1.
 *
 * The only hard rule: `event` frames carry Pi's RPC record *verbatim*. The hub
 * never parses an event to forward it; it splices the original JSON text into a
 * one-field envelope. That keeps the hot path allocation-free-ish here and maps
 * to `serde_json::value::RawValue` in Rust without a translation layer.
 */

import type { BackendInfo } from "./backend.ts";
import type { InboxSummary } from "./inbox.ts";
import type { ReloadBlocker } from "./reload.ts";

export const WIRE_VERSION = 1;

/** Everything the TUI footer shows, unformatted: the client formats it. */
export interface FooterData {
	cwd: string;
	home: string;
	branch?: string;
	name?: string;
	tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
	cost: number;
	context: { percent: number | null; window: number };
	autoCompact: boolean;
	model: { id: string; provider: string; reasoning: boolean } | null;
	thinking: string;
	providerCount: number;
}

/**
 * Restrict-only command policy, resolved per session from the data dir, the
 * session cwd and the CLI flags. `allow: []` means "no allow restriction";
 * `deny` wins over `allow`; `bash: false` disables `!`/`!!`.
 */
export interface CommandPolicy {
	allow: string[];
	deny: string[];
	bash: boolean;
}

/** Final result of one `!`/`!!` command, built by the hub from the RPC response. */
export interface BashResult {
	output: string;
	exitCode: number | null;
	cancelled: boolean;
	truncated: boolean;
	fullOutputPath?: string;
}

export interface ModelSummary {
	id: string;
	provider: string;
	contextWindow?: number;
	reasoning?: boolean;
}

/** One live command from Pi's `get_commands` (extension, prompt or skill). */
export interface DynamicCommand {
	name: string;
	description?: string;
	source: "extension" | "prompt" | "skill";
}

export type SessionState = "starting" | "idle" | "busy" | "stopped" | "error";

/** A linked git worktree a session runs in; absent for main-repo and plain dirs. */
export interface WorktreeInfo {
	/** Absolute main repository root. */
	repo: string;
	/** Absolute worktree root (even when the session cwd is a subdirectory). */
	path: string;
	/** Full git branch name, e.g. `pixip/fix-reconnect`. */
	branch: string;
	/** True when pixip created or mounted a session in this worktree. */
	pixipActive: boolean;
}

/** Another live session in the same realpath cwd. */
export interface SessionPeer {
	/** Stable pixip logical id. */
	id: string;
	name: string;
}

export interface SessionInfo {
	id: string;
	/** Stable pixip id for the logical session; survives Pi allocating a new id. */
	logicalId?: string;
	cwd: string;
	name?: string;
	state: SessionState;
	model?: string;
	thinkingLevel?: string;
	messageCount?: number;
	sessionFile?: string;
	/** Live child backend identity, effective Pi version and capabilities. */
	backend?: BackendInfo;
	/** Current git branch (or detached short SHA) for the dashboard chip. */
	branch?: string;
	/** Main repository root for any git session, including main-repo and worktrees. */
	repo?: string;
	/** Linked worktree metadata; absent for main-repo and plain directories. */
	worktree?: WorktreeInfo;
	/** Other live sessions sharing this realpath cwd; refreshed on lifecycle changes. */
	peers?: SessionPeer[];
	/** Excluded from the dashboard bulk archive; set by the session itself or a user. */
	protected?: boolean;
	/** A blocking UI request or a recorded re-ask card still needs a human answer. */
	awaitingUser?: boolean;
	/** The last turn never settled: the hub recovered the child and offers Continue. */
	interrupted?: boolean;
	lastActivity: number;
}

/** `{"t":"event","ev":<raw pi record>}` with no re-encoding. */
export function frameEvent(raw: string): string {
	return `{"t":"event","ev":${raw}}`;
}

export function frameSessions(sessions: SessionInfo[]): string {
	return JSON.stringify({ t: "sessions", v: WIRE_VERSION, sessions });
}

export function frameSnapshot(
	session: SessionInfo,
	entries: unknown[],
	leafId: string | null,
	more = false,
	resume = false,
	replace = false,
): string {
	// `more` means older entries exist before `entries[0]`; the client offers
	// "load earlier" and asks for the previous window with an `earlier` frame.
	// `resume` marks a cursor delta the client appends instead of replacing.
	// `replace` is a full window the client must adopt as-is (`resnapshot` after
	// a compaction or a `/new` session): pre-compaction windows are dropped.
	const frame: Record<string, unknown> = { t: "snapshot", session, entries, leafId, more };
	if (resume) frame["resume"] = true;
	if (replace) frame["replace"] = true;
	return JSON.stringify(frame);
}

/** A reconnect's live thought, derived from the hub buffer (attach path only). */
export function frameLiveThinking(thought: { text: string; active: boolean }): string {
	return JSON.stringify({ t: "live_thinking", text: thought.text, active: thought.active });
}

/** A blocking request is about to expire; ask the user whether to keep it. */
export function frameNeedTime(id: string, method: string, title: string, timeoutMs: number): string {
	return JSON.stringify({ t: "ui_need_time", id, method, title, timeoutMs });
}

/** Give the restored panel a draft saved when a timed-out panel was shelved. */
export function framePanelDraft(id: string, draft: unknown): string {
	return JSON.stringify({ t: "panel_draft", id, draft });
}

/** A blocking request expired; the client must drop its surface without answering. */
export function frameUiTimeout(id: string): string {
	return JSON.stringify({ t: "ui_timeout", id });
}

/** A direct request was withdrawn or its child/session ended; drop it silently. */
export function frameUiWithdraw(id: string): string {
	return JSON.stringify({ t: "ui_withdraw", id });
}

/** Authoritative display-surface cache replayed on attach/reset. */
export function frameDisplayReset(surfaces: unknown[], activeId: string | null): string {
	return JSON.stringify({ t: "display_reset", surfaces, activeId });
}

/** One display surface was shown, updated or replaced (full replacement). */
export function frameDisplayShow(surface: unknown, activeId: string | null): string {
	return JSON.stringify({ t: "display_show", surface, activeId });
}

/** One display surface was deleted; `activeId` is the new fallback. */
export function frameDisplayDelete(surfaceId: string, activeId: string | null): string {
	return JSON.stringify({ t: "display_delete", surfaceId, activeId });
}

/** The visible display surface changed. */
export function frameDisplayActive(surfaceId: string): string {
	return JSON.stringify({ t: "display_active", surfaceId });
}

/** Synced data-model state for one display surface. */
export function frameDisplayState(surfaceId: string, state: unknown): string {
	return JSON.stringify({ t: "display_state", surfaceId, state });
}

/** A timed-out request recorded for a possible re-ask after resume. */
export function frameReask(request: unknown): string {
	return JSON.stringify({ t: "reasks", requests: [request] });
}

/** One older window of entries, answering an `earlier` frame. */
export function frameHistory(entries: unknown[], more: boolean): string {
	return JSON.stringify({ t: "history", entries, more });
}

/** Answer to `search`: snippets over the session's full JSONL history. */
export function frameSearch(requestId: string, payload: Record<string, unknown>): string {
	return JSON.stringify({ t: "search", requestId, ...payload });
}

/** Answer to `search_entry`: one full entry for the search result preview. */
export function frameSearchEntry(requestId: string, id: string, entry: unknown, error?: string): string {
	return JSON.stringify({ t: "search_entry", requestId, id, entry, ...(error ? { error } : {}) });
}

/**
 * Answer to `entry`: one full entry from the JSONL for lazy expansion, or the
 * id plus an error while the entry is still only in the live child's memory.
 */
export function frameEntry(id: string, entry: unknown, error?: string): string {
	return JSON.stringify({ t: "entry", id, entry, ...(error ? { error } : {}) });
}

/** Answer to `/tree`: Pi's read-only session tree and the current leaf id. */
export function frameTree(tree: unknown[], leafId: string | null): string {
	return JSON.stringify({ t: "tree", tree, leafId });
}

/** Answer to `/fork`: the forked-from text, or a cancellation. */
export function frameFork(text: string | null, cancelled: boolean): string {
	return JSON.stringify({ t: "fork", text, cancelled });
}

/** Answer to `/clone`. */
export function frameClone(cancelled: boolean): string {
	return JSON.stringify({ t: "clone", cancelled });
}

/** Answer to `/import`; the new session itself arrives as an `opened` frame. */
export function frameImport(cancelled: boolean): string {
	return JSON.stringify({ t: "import", cancelled });
}

/** Answer to `/export`: download URLs for the HTML and (when a file exists) JSONL. */
export function frameExport(html: string, jsonl: string | null): string {
	return JSON.stringify({ t: "export", html, jsonl });
}

export function frameStatus(session: SessionInfo): string {
	return JSON.stringify({ t: "status", session });
}

export function frameError(message: string): string {
	return JSON.stringify({ t: "error", message });
}

/** The old daemon tells live sockets it is being replaced before it closes. */
export function frameRestarting(): string {
	return JSON.stringify({ t: "restarting" });
}

/**
 * A local, ephemeral transcript notice (never a Pi record). `/reload` sets
 * `reload` so clients paint the row, store it for the post-reload reconnect and
 * then reload the page for the new assets/nonce. `/pixup-restart` sets
 * `restart`; a refusal carries the blockers for the inline force card.
 */
export function frameNotice(
	text: string,
	options: {
		reload?: boolean;
		restart?: boolean;
		status?: string;
		blockers?: ReloadBlocker[];
		/** Opt-in pause/resume card or result frame. */
		pause?: boolean;
		pauseKind?: string;
		paused?: boolean;
		pauseResult?: boolean;
		/** `--watch`: a deferred reload card (true) or its dismissal (false). */
		watchDeferred?: boolean;
		watchError?: boolean;
		at?: string;
		resumed?: string[];
		skipped?: Array<{ id: string; name?: string; reason: string }>;
	} = {},
): string {
	return JSON.stringify({ t: "notice", text, ...options });
}

export function frameFooter(footer: FooterData): string {
	return JSON.stringify({ t: "footer", footer });
}

export function frameModels(models: ModelSummary[], current: string | null): string {
	return JSON.stringify({ t: "models", models, current });
}

export function frameThinking(levels: string[], current: string): string {
	return JSON.stringify({ t: "thinking", levels, current });
}

/**
 * Live commands for the `/` menu (06). Sent once per attach and cached by the
 * client; a soft refresh reloads the page, which reattaches and refetches.
 */
export function frameCommands(commands: DynamicCommand[]): string {
	return JSON.stringify({ t: "commands", commands });
}

export function frameHello(sessions: SessionInfo[], defaultCwd?: string, home?: string): string {
	return JSON.stringify({ t: "hello", v: WIRE_VERSION, sessions, defaultCwd, home });
}

/** Badge frame for the dashboard: unread count, cap state and newest summary. */
export function frameInbox(inbox: InboxSummary): string {
	return JSON.stringify({ t: "inbox", inbox });
}

/**
 * The socket's session now has a new Pi id (`new_session`), so every tab
 * following it must re-key. `rekey` distinguishes this from the index-only
 * attach reply, which is followed by the hub's own snapshot.
 */
export function frameOpened(session: SessionInfo, rekey = false): string {
	return JSON.stringify({ t: "opened", session, ...(rekey ? { rekey: true } : {}) });
}

/** Text-only pending steering/follow-up queue, as Pi reports it. */
export interface QueueState {
	steering: string[];
	followUp: string[];
}

/**
 * A prompt/steer the hub accepted and Pi has not echoed yet. The request id is
 * client-generated so the sending tab can dedupe its own optimistic block, and
 * the logical session id keeps the contract stable across a Pi re-key. This is a
 * hub-owned frame, not a Pi record; it never enters the verbatim event path.
 */
export interface PendingInput {
	id: string;
	session: string;
	text: string;
	kind: "prompt" | "steer";
	at: number;
}

/** Answer to a `copy` frame: the last assistant text (Pi may return `null`). */
export function frameCopy(text: string | null): string {
	return JSON.stringify({ t: "copy", text });
}

export function framePolicy(policy: CommandPolicy): string {
	return JSON.stringify({ t: "policy", policy });
}

/**
 * Answer to a `clear_queue` frame: the texts Pi removed, so the client can
 * restore them into the composer (the TUI's Esc behaviour).
 */
export function frameQueue(steering: string[], followUp: string[]): string {
	return JSON.stringify({ t: "queue", steering, followUp });
}

/**
 * Authoritative pending queue for the session, replayed on every attach/resume.
 * Distinct from the `queue` clear answer: this frame never restores composer
 * text, it only replaces the chips.
 */
export function frameQueueState(queue: QueueState): string {
	return JSON.stringify({ t: "queue_state", steering: [...queue.steering], followUp: [...queue.followUp] });
}

/** One accepted input, broadcast to every socket attached to the session. */
export function framePendingInput(input: PendingInput): string {
	return JSON.stringify({ t: "pending_input", op: "add", ...input });
}

/** An accepted input is delivered (echoed by Pi), queued, or rejected. */
export function framePendingInputDone(id: string, session: string): string {
	return JSON.stringify({ t: "pending_input", op: "remove", id, session });
}

/** Full current accepted list, sent on attach so a stale cached block is dropped. */
export function framePendingInputs(session: string, inputs: PendingInput[]): string {
	return JSON.stringify({
		t: "pending_input",
		op: "reset",
		session,
		inputs: inputs.map((input) => ({ ...input })),
	});
}

/**
 * Terminal `bash` frame. `id` is the client-generated id also used for the RPC
 * command, so streamed `bash_execution_update` events and this result agree
 * without the hub parsing event payloads.
 */
export function frameBash(id: string, command: string, excludeFromContext: boolean, result: BashResult): string {
	return JSON.stringify({
		t: "bash",
		id,
		command,
		excludeFromContext,
		output: result.output,
		exitCode: result.exitCode,
		cancelled: result.cancelled,
		truncated: result.truncated,
		...(result.fullOutputPath ? { fullOutputPath: result.fullOutputPath } : {}),
	});
}

/** A refused or failed bash (already running, policy, child died). */
export function frameBashError(id: string, command: string, message: string): string {
	return JSON.stringify({ t: "bash", id, command, error: message });
}
