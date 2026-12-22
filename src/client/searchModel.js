// Pure helpers for in-chat search results. No DOM or state: the browser imports
// this and tests can cover the highlight/status logic directly.

export const SEARCH_DEFAULTS = Object.freeze({
	mode: "smart",
	role: "all",
	sort: "relevance",
	caseSensitive: false,
	wholeWord: false,
	includeThinking: false,
	includeTools: false,
	limit: 60,
});

export function escapeSearchHtml(value) {
	return String(value)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

/** Sort and merge overlapping/adjacent ranges, clipped to the text length. */
export function mergeRanges(ranges, length = Infinity) {
	const list = [];
	for (const range of Array.isArray(ranges) ? ranges : []) {
		if (!Array.isArray(range) || range.length < 2) continue;
		const start = Math.max(0, Math.floor(Number(range[0])));
		const end = Math.min(length, Math.floor(Number(range[1])));
		if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
		list.push([start, end]);
	}
	list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const merged = [];
	for (const [start, end] of list) {
		const last = merged.at(-1);
		if (last && start <= last[1]) {
			if (end > last[1]) last[1] = end;
		} else merged.push([start, end]);
	}
	return merged;
}

/** Escape one snippet and wrap matched ranges in `<mark>`. */
export function highlightSnippet(snippet) {
	const text = typeof snippet?.text === "string" ? snippet.text : "";
	const ranges = mergeRanges(snippet?.ranges, text.length);
	let html = "";
	let at = 0;
	for (const [start, end] of ranges) {
		if (start > at) html += escapeSearchHtml(text.slice(at, start));
		html += `<mark>${escapeSearchHtml(text.slice(start, end))}</mark>`;
		at = end;
	}
	html += escapeSearchHtml(text.slice(at));
	return html;
}

export function searchStatusText(response) {
	if (!response) return "";
	if (response.error) return response.error;
	if (!response.query || !response.query.trim()) return "type to search messages";
	const took = Number.isFinite(response.tookMs) ? ` · ${response.tookMs} ms` : "";
	if (!response.total) return `no matches${took}`;
	const messages = `${response.total} message${response.total === 1 ? "" : "s"}`;
	const hits = `${response.occurrences} hit${response.occurrences === 1 ? "" : "s"}`;
	const shown = response.truncated ? ` · showing top ${response.results?.length ?? 0}` : "";
	return `${messages} · ${hits}${shown}${took}`;
}

export function formatSearchClock(timestamp) {
	if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp <= 0) return "";
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return "";
	const now = new Date();
	const sameDay =
		date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
	const hh = String(date.getHours()).padStart(2, "0");
	const mm = String(date.getMinutes()).padStart(2, "0");
	if (sameDay) return `${hh}:${mm}`;
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${month}-${day} ${hh}:${mm}`;
}

export function roleBadge(result) {
	if (result?.role === "human") return "you";
	if (result?.role === "assistant") return "pi";
	if (result?.role === "agent") return "agent";
	if (result?.role === "tool") return result.label || "tool";
	if (result?.role === "bash") return "bash";
	if (result?.role === "compaction") return "compaction";
	if (result?.role === "branchSummary") return "branch summary";
	return result?.label || "message";
}

export function fieldBadge(field) {
	if (field === "thinking") return "thinking";
	if (field === "tool-call") return "tool call";
	if (field === "tool-result") return "tool result";
	if (field === "bash") return "bash";
	if (field === "meta") return "meta";
	return "";
}
