// Background store rules for parked green sessions.
//
// A parked green socket stays subscribed server-side, so its frames must land
// somewhere that is not the active DOM. They are kept verbatim in the session
// cache entry (`state.sessionCache`) and replayed through the normal protocol
// adapter on activation: turning Pi events into JSONL entries here would be a
// second implementation of Pi's JSONL semantics. Pure so node --test can cover
// the buffering, bounds and gap rules without a browser or a socket.

/** Frame log bounds; an idle session emits a handful of tiny frames. */
export const MAX_BACKGROUND_FRAMES = 200;
export const MAX_BACKGROUND_BYTES = 64 * 1024;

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
 * Append one raw frame to a cached store. Overflow marks the store cold and
 * clears the log rather than applying a partial delta, so activation falls back
 * to the bounded resume snapshot instead of painting a transcript with a hole.
 * Returns whether the store is still warm.
 */
export function bufferBackgroundFrame(cached, frame, limits = {}) {
	if (!cached || cached.warm !== true) return false;
	if (!Array.isArray(cached.frames)) cached.frames = [];
	if (!Number.isFinite(cached.bytes)) cached.bytes = 0;
	const { maxFrames, maxBytes } = limitsOf(limits);
	let size = 0;
	try {
		size = JSON.stringify(frame).length;
	} catch {
		size = 0;
	}
	cached.frames.push({ frame, size });
	cached.bytes += size;
	if (cached.frames.length > maxFrames || cached.bytes > maxBytes) {
		cached.frames = [];
		cached.bytes = 0;
		cached.warm = false;
		return false;
	}
	return true;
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
