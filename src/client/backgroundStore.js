// Background store rules for parked green sessions.
//
// A parked green socket stays subscribed server-side, so its frames must land
// somewhere that is not the active DOM. They are kept verbatim in the session
// cache entry (`state.sessionCache`) and replayed through the normal protocol
// adapter on activation: turning Pi events into JSONL entries here would be a
// second implementation of Pi's JSONL semantics. Pure so node --test can cover
// the buffering, bounds and gap rules without a browser or a socket.

import { applyPendingFrame } from "./pendingInput.js";

/**
 * Frame log bounds. A single message frame can be tens of KB (the expanded user
 * message), so the byte bound has to cover a normal turn; overflow is not fatal,
 * it just marks the store cold and falls back to the resume delta.
 */
export const MAX_BACKGROUND_FRAMES = 600;
export const MAX_BACKGROUND_BYTES = 256 * 1024;

/**
 * True when the frame means this cached store can no longer be trusted: a
 * `/new` rekey moves the transcript, and a status that leaves `idle` is the
 * frame after which the hub mutes a green-parked socket.
 */
export function backgroundGap(frame) {
	if (!frame || typeof frame !== "object") return false;
	if (frame.t === "opened") return frame.rekey === true;
	if (frame.t === "status") {
		const state = frame.session?.state;
		return typeof state === "string" && state !== "idle";
	}
	return false;
}

function limitsOf(limits) {
	const maxFrames = Number.isFinite(limits?.maxFrames)
		? Math.max(0, Math.floor(limits.maxFrames))
		: MAX_BACKGROUND_FRAMES;
	const maxBytes = Number.isFinite(limits?.maxBytes) ? Math.max(0, Math.floor(limits.maxBytes)) : MAX_BACKGROUND_BYTES;
	return { maxFrames, maxBytes };
}

/**
 * Events whose only effect is transcript DOM on top of `state.entries`. The live
 * pane is painted from events, so "last entries window plus this tail" is what
 * the user sees. Replaying the tail rebuilds it without turning Pi events into
 * JSONL entries. Frames with side effects are deliberately absent: a replayed
 * `extension_ui_request` would re-open a dialog, and `compaction_end` would
 * request another resnapshot.
 */
const TRANSCRIPT_EVENTS = new Set([
	"agent_start",
	"agent_settled",
	"message_start",
	"message_update",
	"message_end",
	"tool_execution_start",
	"tool_execution_update",
	"tool_execution_end",
	"bash_execution_update",
	"queue_update",
]);

/** True for a frame that must join the transcript tail of the active session. */
export function isTranscriptFrame(frame) {
	if (!frame || typeof frame !== "object") return false;
	if (frame.t === "live_thinking") return true;
	if (frame.t !== "event") return false;
	return TRANSCRIPT_EVENTS.has(frame.ev?.type);
}

/** Reset a `{ frames, bytes, overflow }` log to empty. */
export function resetFrameLog(log) {
	if (!log || typeof log !== "object") return;
	log.frames = [];
	log.bytes = 0;
	log.overflow = false;
}

/**
 * Append one frame to a `{ frames, bytes, overflow }` log. Overflow clears the
 * log and sets `overflow` so the caller falls back to a network path instead of
 * painting a transcript with a hole. Returns false on overflow.
 */
export function appendFrameLog(log, frame, limits = {}) {
	if (!log || typeof log !== "object") return false;
	// Already truncated: the store is cold, so do not spend memory on the rest.
	if (log.overflow === true) return false;
	if (!Array.isArray(log.frames)) log.frames = [];
	if (!Number.isFinite(log.bytes)) log.bytes = 0;
	const { maxFrames, maxBytes } = limitsOf(limits);
	let size = 0;
	try {
		size = JSON.stringify(frame).length;
	} catch {
		size = 0;
	}
	log.frames.push({ frame, size });
	log.bytes += size;
	if (log.frames.length > maxFrames || log.bytes > maxBytes) {
		resetFrameLog(log);
		log.overflow = true;
		return false;
	}
	return true;
}

/** Copy a frame log so the cache and the live log cannot alias. */
export function copyFrameLog(log) {
	return {
		frames: Array.isArray(log?.frames) ? [...log.frames] : [],
		bytes: Number.isFinite(log?.bytes) ? log.bytes : 0,
		overflow: log?.overflow === true,
	};
}

/** Frames of a copied log, for a warm replay. */
export function logFrames(log) {
	return Array.isArray(log?.frames) ? log.frames.map((item) => item.frame) : [];
}

/**
 * Append one raw frame to a cached store. Overflow marks the store cold and
 * clears the log rather than applying a partial delta, so activation falls back
 * to the bounded resume snapshot instead of painting a transcript with a hole.
 * Returns whether the store is still warm.
 */
export function bufferBackgroundFrame(cached, frame, limits = {}) {
	if (!cached || cached.warm !== true) return false;
	if (!appendFrameLog(cached, frame, limits)) {
		cached.warm = false;
		return false;
	}
	return true;
}

/**
 * Keep a cached parked store's pending list current even while it is cold. A
 * pending echo is hub-owned control state, not a Pi event to replay, so it is
 * applied to the cache directly and activation restores it locally.
 */
export function applyCachedPending(cached, frame) {
	if (!cached || frame?.t !== "pending_input") return;
	cached.pending = applyPendingFrame(cached.pending, frame);
}

/** Drop the frame log and the warm flag while keeping the repaint snapshot. */
export function markSessionCold(cache, id) {
	const cached = cache?.get?.(id);
	if (!cached) return false;
	cached.warm = false;
	cached.frames = [];
	cached.bytes = 0;
	return true;
}

/** A green park keeps the socket subscribed: nothing was missed from here on. */
export function markSessionWarm(cache, id) {
	const cached = cache?.get?.(id);
	if (!cached) return false;
	// A truncated transcript tail means the cached pane is already incomplete:
	// staying cold lets the resume delta repaint it instead of showing a hole.
	if (cached.tail?.overflow === true) {
		cached.warm = false;
		cached.frames = [];
		cached.bytes = 0;
		return false;
	}
	cached.warm = true;
	cached.frames = [];
	cached.bytes = 0;
	return true;
}

/**
 * Take the frame log atomically: the store is emptied before replay, so a frame
 * that arrives during activation is dispatched once, as an active frame.
 */
export function takeBackgroundFrames(cached) {
	if (!cached || cached.warm !== true || !Array.isArray(cached.frames)) return [];
	const frames = cached.frames.map((item) => item.frame);
	cached.frames = [];
	cached.bytes = 0;
	return frames;
}

/** True when activation can repaint from the store and skip `resume`. */
export function isWarm(cached) {
	return Boolean(cached && cached.warm === true);
}

let dispatch = () => {};

/** Install the protocol adapter so activation reuses the one frame path. */
export function configureBackgroundStore(next) {
	dispatch = typeof next?.dispatch === "function" ? next.dispatch : () => {};
}

/** Replay a taken frame log through the protocol adapter as active frames. */
export function replayBackgroundFrames(id, frames) {
	for (const frame of frames) dispatch(id, frame);
}
