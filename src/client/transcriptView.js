// Shared append-only transcript DOM primitives. The painter in transcript.js
// owns windows and deltas; these are the small operations other features need
// without importing the transcript feature.
import { finishLiveThought, syncLiveThought } from "./activityView.js";
import { scheduleScroll } from "./scroll.js";
import { state } from "./kernel/state.js";
import { ui } from "./kernel/ui.js";

export function appendBlock(kind, html, raw = false) {
	const section = document.createElement(kind ? "section" : "div");
	if (kind) section.className = `block ${kind}`;
	if (raw) section.innerHTML = html;
	else section.textContent = html;
	ui.log.append(section);
	scheduleScroll();
	return section;
}

let thoughtQueued = false;

export function showThinkingIndicator() {
	if (ui.session.hidden) return;
	syncLiveThought();
}

/** Coalesce streaming deltas into one paint per animation frame. */
export function scheduleThinkingPaint() {
	if (thoughtQueued) return;
	thoughtQueued = true;
	requestAnimationFrame(() => {
		thoughtQueued = false;
		if (!state.liveThought?.text) return;
		showThinkingIndicator();
	});
}

export function hideThinkingIndicator() {
	finishLiveThought();
}

/** The cancel buttons live inside the row so the action stays next to its status. */
function compactionControl({ label, confirm }) {
	const holder = document.createElement("div");
	holder.className = "compaction-control";
	if (confirm) {
		const note = document.createElement("span");
		note.className = "compaction-confirm";
		note.textContent = "cancelling also stops the running turn.";
		const stop = document.createElement("button");
		stop.type = "button";
		stop.className = "compaction-cancel-confirm";
		stop.textContent = "stop turn";
		const back = document.createElement("button");
		back.type = "button";
		back.className = "compaction-cancel-dismiss";
		back.textContent = "keep compacting";
		holder.append(note, stop, back);
		return holder;
	}
	const cancel = document.createElement("button");
	cancel.type = "button";
	cancel.className = "compaction-cancel";
	cancel.textContent = label;
	holder.append(cancel);
	return holder;
}

/** Persistent progress for compaction, separate from the turn's thinking row. */
export function showCompactionIndicator(text, control) {
	if (ui.session.hidden) return;
	let section = ui.log.querySelector(".compaction-indicator");
	if (!section) {
		section = document.createElement("div");
		section.className = "block meta compaction-indicator";
		ui.log.append(section);
		scheduleScroll();
	}
	const status = document.createElement("span");
	status.className = "compaction-status";
	status.textContent = text;
	section.replaceChildren(status);
	if (control) section.append(compactionControl(control));
}

export function updateCompactionIndicator(text) {
	const status = ui.log.querySelector(".compaction-indicator .compaction-status");
	if (status) status.textContent = text;
}

export function hideCompactionIndicator() {
	ui.log.querySelector(".compaction-indicator")?.remove();
}
