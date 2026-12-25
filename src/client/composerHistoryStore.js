// Per-session composer history runtime: binds the pure model to the active
// logical session and device-local storage. Never writes to the daemon.
import {
	createHistory,
	historyDown,
	historyStorageKey,
	historyUp,
	isBrowsing,
	leaveBrowsing,
	parseStoredHistory,
	recordEntry,
	resetCursor,
	serializeHistory,
} from "./composerHistory.js";
import { state } from "./kernel/state.js";

let loadedKey = null;
let model = createHistory();

function activeKey() {
	const info = state.info;
	const key = info?.logicalId ?? info?.id ?? state.sessionId;
	return typeof key === "string" && key.length > 0 ? key : null;
}

function readEntries(key) {
	try {
		return parseStoredHistory(localStorage.getItem(historyStorageKey(key)));
	} catch {
		return [];
	}
}

function writeEntries(key, entries) {
	try {
		localStorage.setItem(historyStorageKey(key), serializeHistory(entries));
	} catch {
		// Private mode or a full quota: history stays in memory for this page.
	}
}

function currentModel() {
	const key = activeKey();
	if (key !== loadedKey) {
		loadedKey = key;
		model = key ? createHistory(readEntries(key)) : createHistory();
	}
	return model;
}

/** Record one accepted submission (slash/bash included) for the active session. */
export function rememberComposerText(text) {
	const key = activeKey();
	if (!key) return;
	const current = currentModel();
	const next = recordEntry(current, text);
	model = next;
	if (typeof text === "string" && text.trim()) writeEntries(key, next.entries);
}

/** Step through history; `up` walks older, `down` walks newer then restores the draft. */
export function recallComposerHistory(direction, currentText) {
	const current = currentModel();
	const result = direction === "up" ? historyUp(current, currentText) : historyDown(current, currentText);
	if (!result.handled) return { handled: false, text: currentText };
	model = result.model;
	return { handled: true, text: result.text };
}

export function isComposerHistoryBrowsing() {
	return isBrowsing(currentModel());
}

/** Any manual edit ends browsing so the next ArrowUp saves the edited text as draft. */
export function resetComposerHistoryCursor() {
	const current = currentModel();
	const next = resetCursor(current);
	if (next !== current) model = next;
}

/** Leaving the field while browsing restores the unsent draft. */
export function leaveComposerHistory() {
	const current = currentModel();
	const left = leaveBrowsing(current);
	if (!left) return null;
	model = left.model;
	return { text: left.text };
}
