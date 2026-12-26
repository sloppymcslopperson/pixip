// DOM binding for the hub-owned pending echo. The list rules live in
// `pendingInput.js`; this module keeps one block per accepted input and makes
// the active route and the cached per-session store agree.
import {
	addPending,
	applyPendingFrame,
	copyPending,
	matchPendingEcho,
	matchPendingQueue,
	removePending,
} from "./pendingInput.js";
import { renderUserBody } from "./render.js";
import { decorateUserRefs } from "./reftagActions.js";
import { appendBlock } from "./transcriptView.js";
import { state } from "./kernel/state.js";

/** Remove every rendered pending block, keeping the list intact. */
function clearNodes() {
	for (const node of state.pendingNodes.values()) node.remove();
	state.pendingNodes.clear();
}

function renderOne(input) {
	if (!input || typeof input.id !== "string") return;
	if (state.pendingNodes.has(input.id)) return;
	const content = Array.isArray(input.content) ? input.content : input.text;
	const node = appendBlock("user", `<div class="who">you</div>${renderUserBody({ content })}`, true);
	node.dataset.requestId = input.id;
	state.pendingNodes.set(input.id, node);
	void decorateUserRefs(node);
}

/** Replace the active pending list and its DOM with the hub's truth. */
export function applyPendingInputs(inputs) {
	state.pendingInputs = copyPending(inputs);
	clearNodes();
	for (const input of state.pendingInputs) renderOne(input);
}

/** Apply one hub frame (`add` / `remove` / `reset`). */
export function applyPendingFrameToView(frame) {
	if (!frame || frame.t !== "pending_input") return;
	if (frame.op === "reset") {
		applyPendingInputs(frame.inputs ?? []);
		return;
	}
	state.pendingInputs = applyPendingFrame(state.pendingInputs, frame);
	if (frame.op === "remove") {
		const node = state.pendingNodes.get(frame.id);
		node?.remove();
		state.pendingNodes.delete(frame.id);
		return;
	}
	const added = state.pendingInputs.find((entry) => entry.id === frame.id);
	if (added) renderOne(added);
}

/** The sender's own optimistic block, before the hub's add round trip. */
export function addPendingInput(input) {
	state.pendingInputs = addPending(state.pendingInputs, input);
	const entry = state.pendingInputs.find((item) => item.id === input?.id);
	if (!entry) return;
	// Keep the local attachment content for the sender's first paint; the hub
	// frame (and another tab) carries text only.
	if (input?.content) entry.content = input.content;
	renderOne(entry);
}

export function removePendingInput(id) {
	state.pendingInputs = removePending(state.pendingInputs, id);
	const node = state.pendingNodes.get(id);
	node?.remove();
	state.pendingNodes.delete(id);
}

/** Pi echoed a user message: retire the oldest pending with the same text. */
export function reconcilePendingEcho(text) {
	const result = matchPendingEcho(state.pendingInputs, text);
	state.pendingInputs = result.list;
	if (result.removed) removeNode(result.removed.id);
}

function removeNode(id) {
	const node = state.pendingNodes.get(id);
	node?.remove();
	state.pendingNodes.delete(id);
}

/** A steer is now a queue chip: drop the pending block(s) it represents. */
export function reconcilePendingQueue(queue) {
	const result = matchPendingQueue(state.pendingInputs, queue);
	state.pendingInputs = result.list;
	for (const removed of result.removed) removeNode(removed.id);
}

/** Drop both the list and the DOM (route change, rekey, restart). */
export function clearPendingInputs() {
	state.pendingInputs = [];
	clearNodes();
}

/** Restore a cached list on activation without asking the hub. */
export function restorePendingInputs(inputs) {
	applyPendingInputs(copyPending(inputs));
}
