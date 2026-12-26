// Pure pending-input reducer for the hub-owned accepted echo.
//
// A prompt/steer the hub accepted is broadcast with the client's request id, so
// every tab can paint the same pending block. Pi's eventual user echo carries
// only text, so the accepted list is retired oldest-matching-text first (owner
// decision); identical texts from two tabs still keep distinct ids while they
// are pending. No DOM here: `pendingView.js` renders, this module only decides.

/** Bound for accepted inputs that are still waiting for Pi's echo or queue. */
export const MAX_PENDING_INPUTS = 32;

/** Stable id for one prompt/steer; the sender uses it to dedupe its own echo. */
export function createRequestId() {
	try {
		if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
	} catch {
		// Fall through to the timestamp form.
	}
	return `pending-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function textOf(value) {
	return typeof value === "string" ? value : "";
}

/** Normalise a hub frame or a local optimistic input to one stored entry. */
export function pendingEntry(input) {
	if (!input || typeof input !== "object" || typeof input.id !== "string" || !input.id) return null;
	return {
		id: input.id,
		text: textOf(input.text),
		kind: input.kind === "steer" ? "steer" : "prompt",
		session: textOf(input.session) || null,
		at: Number.isFinite(input.at) ? input.at : 0,
	};
}

/** Copy so the live list and the cached list cannot alias. */
export function copyPending(list) {
	return Array.isArray(list)
		? list
				.map(pendingEntry)
				.filter(Boolean)
				.map((entry) => ({ ...entry }))
		: [];
}

/** Add (or replace by id). The sender's own optimistic entry is already here. */
export function addPending(list, input) {
	const entry = pendingEntry(input);
	if (!entry) return Array.isArray(list) ? list : [];
	const next = (Array.isArray(list) ? list : []).filter((item) => item?.id !== entry.id);
	next.push(entry);
	while (next.length > MAX_PENDING_INPUTS) next.shift();
	return next;
}

export function removePending(list, id) {
	if (!Array.isArray(list) || typeof id !== "string") return Array.isArray(list) ? list : [];
	return list.filter((entry) => entry?.id !== id);
}

/**
 * Retire the oldest pending entry whose text matches Pi's user echo. For two
 * identical texts this retires the one accepted first, on every tab.
 */
export function matchPendingEcho(list, text) {
	if (!Array.isArray(list) || list.length === 0) return { list: Array.isArray(list) ? list : [], removed: null };
	const wanted = textOf(text);
	const index = list.findIndex(
		(entry) => textOf(entry?.text) === wanted || textOf(entry?.text).trim() === wanted.trim(),
	);
	if (index === -1) return { list, removed: null };
	return { list: list.filter((_, at) => at !== index), removed: list[index] };
}

/** A queued steer's chip is the representation: drop pending texts it contains. */
export function matchPendingQueue(list, queue) {
	const entries = Array.isArray(list) ? list : [];
	const texts = new Set([
		...(Array.isArray(queue?.steering) ? queue.steering : []),
		...(Array.isArray(queue?.followUp) ? queue.followUp : []),
	]);
	const removed = entries.filter((entry) => texts.has(textOf(entry?.text)) || texts.has(textOf(entry?.text).trim()));
	if (removed.length === 0) return { list: entries, removed: [] };
	const ids = new Set(removed.map((entry) => entry.id));
	return { list: entries.filter((entry) => !ids.has(entry.id)), removed };
}

/**
 * Apply one hub `pending_input` frame to a list. `reset` is the attach truth;
 * `add` is deduped by id; `remove` is idempotent.
 */
export function applyPendingFrame(list, frame) {
	if (!frame || frame.t !== "pending_input") return Array.isArray(list) ? list : [];
	if (frame.op === "reset") {
		const inputs = Array.isArray(frame.inputs) ? frame.inputs : [];
		let next = [];
		for (const input of inputs) next = addPending(next, { ...input, session: input?.session ?? frame.session });
		return next;
	}
	if (frame.op === "remove") return removePending(list, frame.id);
	if (frame.op === "add") return addPending(list, frame);
	return Array.isArray(list) ? list : [];
}
