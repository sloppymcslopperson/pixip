// Pure composer input-history model. Entries are newest-first; `cursor` is -1
// while the draft owns the field, otherwise it indexes the recalled entry. The
// runtime (storage, DOM, session key) lives in composerHistoryStore.js.
export const HISTORY_LIMIT = 50;
export const HISTORY_STORAGE_PREFIX = "pixip.composerHistory";

function clean(text) {
	return typeof text === "string" ? text.trim() : "";
}

/** Normalize stored entries: newest-first, non-empty, no consecutive repeats, capped. */
export function normalizeHistory(entries, limit = HISTORY_LIMIT) {
	const list = Array.isArray(entries) ? entries : [];
	const max = Number.isInteger(limit) && limit > 0 ? limit : HISTORY_LIMIT;
	const out = [];
	for (const entry of list) {
		const text = clean(entry);
		if (!text || out.at(-1) === text) continue;
		out.push(text);
		if (out.length >= max) break;
	}
	return out;
}

/** A fresh model from durable entries; browsing state always starts on the draft. */
export function createHistory(entries = [], limit = HISTORY_LIMIT) {
	return { entries: normalizeHistory(entries, limit), cursor: -1, draft: "" };
}

/** Add a sent line unless it is empty or repeats the newest entry. */
export function recordEntry(history, text, limit = HISTORY_LIMIT) {
	const entries = normalizeHistory(history?.entries, limit);
	const value = clean(text);
	const next = value && entries[0] !== value ? [value, ...entries].slice(0, normalizeLimit(limit)) : entries;
	return { entries: next, cursor: -1, draft: "" };
}

function normalizeLimit(limit) {
	return Number.isInteger(limit) && limit > 0 ? limit : HISTORY_LIMIT;
}

export function isBrowsing(history) {
	return Number.isInteger(history?.cursor) && history.cursor >= 0;
}

/** Move older (newest -> oldest). Starting from the draft stores it first. */
export function historyUp(history, currentText = "") {
	const entries = normalizeHistory(history?.entries);
	if (entries.length === 0) return { model: history, text: currentText, handled: false };
	const cursor = isBrowsing(history) ? history.cursor : -1;
	if (cursor >= entries.length - 1) {
		return {
			model: { entries, cursor: entries.length - 1, draft: history?.draft ?? "" },
			text: entries.at(-1),
			handled: true,
		};
	}
	const next = cursor + 1;
	const draft = cursor < 0 ? String(currentText ?? "") : (history?.draft ?? "");
	return { model: { entries, cursor: next, draft }, text: entries[next], handled: true };
}

/** Move newer (oldest -> newest -> saved draft). */
export function historyDown(history, currentText = "") {
	if (!isBrowsing(history)) return { model: history, text: currentText, handled: false };
	const entries = normalizeHistory(history.entries);
	if (history.cursor <= 0) {
		return { model: { entries, cursor: -1, draft: "" }, text: history.draft ?? "", handled: true };
	}
	const next = Math.min(history.cursor - 1, entries.length - 1);
	return { model: { entries, cursor: next, draft: history.draft ?? "" }, text: entries[next], handled: true };
}

/** Typing or clearing ends browsing without touching the durable entries. */
export function resetCursor(history) {
	if (!isBrowsing(history)) return history;
	return { entries: history.entries ?? [], cursor: -1, draft: "" };
}

/** Leaving the field restores the saved draft once; null when not browsing. */
export function leaveBrowsing(history) {
	if (!isBrowsing(history)) return null;
	return { model: { entries: history.entries ?? [], cursor: -1, draft: "" }, text: history.draft ?? "" };
}

export function historyStorageKey(sessionKey) {
	return `${HISTORY_STORAGE_PREFIX}.${sessionKey}`;
}

/** Durable entries are a JSON array of strings; anything malformed is ignored. */
export function parseStoredHistory(raw, limit = HISTORY_LIMIT) {
	let value = raw;
	if (typeof raw === "string") {
		try {
			value = JSON.parse(raw);
		} catch {
			return [];
		}
	}
	return normalizeHistory(Array.isArray(value) ? value : [], limit);
}

export function serializeHistory(entries) {
	return JSON.stringify(normalizeHistory(entries));
}
