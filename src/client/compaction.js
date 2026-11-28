// Compaction progress and the success metadata that decorates the boundary.
// The event path stays verbatim: this module only reads Pi's compaction fields.
import { compactionCancelLabel, compactionCancelNeedsConfirm, compactionStatusText } from "./render.js";
import { send } from "./transport.js";
import { refreshComposerState } from "./sendState.js";
import { scheduleScroll } from "./scroll.js";
import { toast } from "./toast.js";
import { hideCompactionIndicator, showCompactionIndicator, updateCompactionIndicator } from "./transcriptView.js";
import { state } from "./kernel/state.js";
import { ui } from "./kernel/ui.js";

let timer = null;

function hasDraft() {
	return typeof ui.input?.value === "string" && ui.input.value.trim().length > 0;
}

function statusText() {
	const active = state.compacting;
	if (!active) return "";
	return compactionStatusText(active.reason, Date.now() - active.startedAt, hasDraft());
}

function tick() {
	if (!state.compacting) return;
	updateCompactionIndicator(statusText());
}

function stopTimer() {
	clearInterval(timer);
	timer = null;
}

/**
 * Paint the row with the control that belongs to this compaction. An automatic
 * (threshold/overflow) compaction asks once before taking the turn with it; a
 * manual one is idle, so its cancel takes effect immediately.
 */
function paintControl() {
	const active = state.compacting;
	if (!active) return;
	const label = compactionCancelLabel(active.reason);
	const confirm = active.confirm === true && compactionCancelNeedsConfirm(active.reason);
	showCompactionIndicator(statusText(), { label, confirm });
}

function cancelCompaction() {
	const active = state.compacting;
	if (!active || active.cancelling) return;
	if (compactionCancelNeedsConfirm(active.reason) && active.confirm !== true) {
		active.confirm = true;
		paintControl();
		return;
	}
	// `abort` is the only compaction verb Pi has: it cancels the summarizer and
	// ends the turn if one is running. No new wire frame, no version bump.
	active.cancelling = true;
	updateCompactionIndicator("cancelling compaction…");
	ui.log.querySelector(".compaction-control")?.remove();
	send({ t: "abort" });
}

/**
 * Transient events start and end a compaction; a later `compaction_start`
 * (for example the overflow retry) always resets the confirm/cancel state.
 */
export function startCompaction(reason) {
	stopTimer();
	state.compacting = {
		reason: typeof reason === "string" && reason ? reason : "manual",
		startedAt: Date.now(),
		confirm: false,
		cancelling: false,
	};
	state.compactionResult = null;
	paintControl();
	refreshComposerState();
	timer = setInterval(tick, 1000);
	scheduleScroll();
}

/**
 * Remove the progress row and report success/abort/error. A successful result is
 * carried until the replacement snapshot arrives, so its boundary can show the
 * post-compaction estimate that only the event carries.
 */
export function endCompaction(event) {
	const active = state.compacting;
	const durationMs = active ? Date.now() - active.startedAt : null;
	stopTimer();
	state.compacting = null;
	hideCompactionIndicator();
	refreshComposerState();

	if (event?.aborted) {
		state.compactionResult = null;
		toast("compaction cancelled");
		return false;
	}
	if (event?.errorMessage) {
		state.compactionResult = null;
		toast(`compaction failed: ${event.errorMessage}`);
		return false;
	}
	const result = event?.result;
	if (!result || typeof result !== "object") return false;
	state.compactionResult = {
		durationMs,
		...(typeof result.estimatedTokensAfter === "number" ? { estimatedTokensAfter: result.estimatedTokensAfter } : {}),
	};
	return true;
}

/** Leaving the session, losing the socket or stopping it drops the live row. */
export function clearCompaction() {
	stopTimer();
	state.compacting = null;
	state.compactionResult = null;
	state.compactionMeta = null;
	hideCompactionIndicator();
	refreshComposerState();
}

// Delegated so the buttons survive the per-second text repaint: the row is
// rebuilt only when the confirm step changes.
ui.log.addEventListener("click", (event) => {
	const target = event.target instanceof Element ? event.target : null;
	if (!target || !state.compacting) return;
	if (target.closest(".compaction-cancel") || target.closest(".compaction-cancel-confirm")) {
		cancelCompaction();
		return;
	}
	if (target.closest(".compaction-cancel-dismiss")) {
		state.compacting.confirm = false;
		paintControl();
	}
});
