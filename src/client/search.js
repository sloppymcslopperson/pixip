// In-chat search: sends query options to the hub (which streams the session
// JSONL) and renders only snippets. Clicking a result jumps to its transcript
// block when loaded, or previews the full message without painting the whole
// history.
import { focusActivityItem } from "./activityDrawer.js";
import { hasElidedSearchFields, resolveActivityItem } from "./activity.js";
import { renderEntry } from "./render.js";
import { setBarMenu } from "./controls.js";
import { send } from "./transport.js";
import {
	SEARCH_DEFAULTS,
	fieldBadge,
	formatSearchClock,
	highlightSnippet,
	roleBadge,
	searchStatusText,
} from "./searchModel.js";
import { state } from "./kernel/state.js";
import { ui } from "./kernel/ui.js";

let installed = false;
let debounceTimer = 0;
let requestSeq = 0;
let previewSeq = 0;
let lastResponse = null;

function readOptions() {
	return {
		mode: ui.searchMode.value,
		role: ui.searchRole.value,
		sort: ui.searchSort.value,
		caseSensitive: ui.searchCase.checked,
		wholeWord: ui.searchWord.checked,
		includeThinking: ui.searchThinking.checked,
		includeTools: ui.searchTools.checked,
		limit: SEARCH_DEFAULTS.limit,
	};
}

function clearResults() {
	requestSeq += 1;
	state.search.requestId = 0;
	state.search.results = [];
	state.search.total = 0;
	state.search.occurrences = 0;
	state.search.truncated = false;
	state.search.tookMs = 0;
	lastResponse = null;
	ui.searchResults.textContent = "";
	ui.searchStatus.textContent = "";
	delete ui.searchStatus.dataset["state"];
}

function showResultsView() {
	previewSeq += 1;
	state.search.previewId = null;
	state.search.previewRequestId = 0;
	ui.searchPreview.hidden = true;
	ui.searchPreview.textContent = "";
	ui.searchResults.hidden = false;
}

export function openSearch({ focus = true, select = false } = {}) {
	if (!state.sessionId) return;
	setBarMenu(false);
	ui.searchPanel.hidden = false;
	state.search.open = true;
	showResultsView();
	if (focus) {
		ui.searchInput.focus();
		if (select) ui.searchInput.select();
	}
	if (lastResponse) renderResults();
	else if (ui.searchInput.value.trim()) runSearch();
}

export function closeSearch() {
	clearTimeout(debounceTimer);
	debounceTimer = 0;
	ui.searchPanel.hidden = true;
	state.search.open = false;
	requestSeq += 1;
	state.search.requestId = 0;
	showResultsView();
}

export function resetSearch() {
	clearTimeout(debounceTimer);
	debounceTimer = 0;
	previewSeq += 1;
	clearResults();
	ui.searchInput.value = "";
	ui.searchPanel.hidden = true;
	ui.searchOptions.hidden = true;
	ui.searchOptionsToggle.setAttribute("aria-expanded", "false");
	ui.searchPreview.hidden = true;
	ui.searchPreview.textContent = "";
	ui.searchResults.hidden = false;
	state.search.open = false;
	state.search.previewId = null;
	state.search.previewRequestId = 0;
}

function runSearch() {
	clearTimeout(debounceTimer);
	debounceTimer = 0;
	if (!state.sessionId) return;
	if (!ui.searchPreview.hidden) showResultsView();
	const query = ui.searchInput.value;
	if (!query.trim()) {
		clearResults();
		ui.searchStatus.textContent = searchStatusText({ query, results: [] });
		return;
	}
	const requestId = `search-${++requestSeq}`;
	state.search.requestId = requestId;
	ui.searchStatus.textContent = "searching…";
	ui.searchStatus.dataset["state"] = "loading";
	send({ t: "search", requestId, options: { query, ...readOptions() } });
}

function scheduleSearch() {
	clearTimeout(debounceTimer);
	debounceTimer = setTimeout(runSearch, 220);
}

function findEntryNode(id) {
	for (const node of ui.log.querySelectorAll("[data-entry]")) {
		if (node.dataset.entry === id) return node;
	}
	return null;
}

function jumpToNode(node) {
	closeSearch();
	ui.log.querySelectorAll(".search-hit").forEach((item) => item.classList.remove("search-hit"));
	node.scrollIntoView({ block: "center", behavior: state.coarse ? "auto" : "smooth" });
	node.classList.add("search-hit");
	setTimeout(() => node.classList.remove("search-hit"), 1800);
}

function previewResult(result) {
	const id = result?.id;
	if (!id) return;
	const requestId = `search-preview-${++previewSeq}`;
	state.search.previewId = id;
	state.search.previewRequestId = requestId;
	ui.searchResults.hidden = true;
	ui.searchPreview.hidden = false;
	ui.searchPreview.textContent = "";

	const bar = document.createElement("div");
	bar.className = "search-preview-bar";
	const back = document.createElement("button");
	back.type = "button";
	back.className = "ghost";
	back.textContent = "‹ results";
	back.addEventListener("click", showResultsView);
	const note = document.createElement("span");
	note.className = "search-preview-note";
	note.textContent = "older message preview";
	bar.append(back, note);
	const body = document.createElement("div");
	body.className = "search-preview-body";
	body.textContent = "loading message…";
	ui.searchPreview.append(bar, body);
	send({ t: "search_entry", requestId, id });
}

function activateResult(result) {
	if (!result?.id) return;
	const node = findEntryNode(result.id);
	const hit = resolveActivityItem(state.activity.model, result);
	if (hit) {
		const elided = hasElidedSearchFields(result);
		// A mixed answer+thinking hit routes to the drawer; a visible-only hit
		// jumps to the transcript block as before.
		if (elided || !node) {
			const itemId = hit.itemId ?? hit.item?.id;
			if (focusActivityItem(hit.ownerKey, itemId)) {
				closeSearch();
				return;
			}
		}
	}
	if (node) {
		jumpToNode(node);
		return;
	}
	previewResult(result);
}

function renderResults() {
	const target = ui.searchResults;
	target.textContent = "";
	const results = Array.isArray(state.search.results) ? state.search.results : [];
	if (results.length === 0) return;

	const fragment = document.createDocumentFragment();
	for (const result of results) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "search-result";
		button.dataset["entry"] = result.id ?? "";
		button.disabled = !result.id;

		const head = document.createElement("span");
		head.className = "search-result-head";
		const badge = document.createElement("span");
		badge.className = `search-badge ${result.role ?? ""}`;
		badge.textContent = roleBadge(result);
		head.append(badge);
		if (result.occurrences > 1) {
			const count = document.createElement("span");
			count.className = "search-count";
			count.textContent = `${result.occurrences} hits`;
			head.append(count);
		}
		const clock = formatSearchClock(result.timestamp);
		if (clock) {
			const time = document.createElement("span");
			time.className = "search-time";
			time.textContent = clock;
			head.append(time);
		}
		const fields = (Array.isArray(result.fields) ? result.fields : [])
			.map((field) => fieldBadge(field))
			.filter(Boolean);
		for (const label of [...new Set(fields)]) {
			const tag = document.createElement("span");
			tag.className = "search-field-tag";
			tag.textContent = label;
			head.append(tag);
		}

		const snippets = document.createElement("span");
		snippets.className = "search-snippets";
		for (const snippet of Array.isArray(result.snippets) ? result.snippets : []) {
			const line = document.createElement("span");
			line.className = "search-snippet";
			line.dataset["field"] = snippet.field ?? "text";
			line.innerHTML = highlightSnippet(snippet);
			snippets.append(line);
		}
		button.append(head, snippets);
		button.addEventListener("click", () => activateResult(result));
		fragment.append(button);
	}
	target.append(fragment);
}

export function handleSearchFrame(frame) {
	if (!state.sessionId) return;
	if (!state.search.open) return;
	if (frame.requestId !== state.search.requestId) return;
	lastResponse = frame;
	state.search.results = Array.isArray(frame.results) ? frame.results : [];
	state.search.total = Number(frame.total) || 0;
	state.search.occurrences = Number(frame.occurrences) || 0;
	state.search.truncated = frame.truncated === true;
	state.search.tookMs = Number(frame.tookMs) || 0;
	ui.searchStatus.textContent = searchStatusText(frame);
	ui.searchStatus.dataset["state"] = frame.error ? "error" : "";
	showResultsView();
	renderResults();
}

export function handleSearchEntryFrame(frame) {
	if (!state.search.previewRequestId || frame.requestId !== state.search.previewRequestId) return;
	const body = ui.searchPreview.querySelector(".search-preview-body");
	if (!body) return;
	if (frame.error || !frame.entry) {
		body.textContent = frame.error || "message is not available";
		return;
	}
	const html = renderEntry(frame.entry, { sessionId: state.sessionId, sessions: state.sessions });
	if (!html) {
		body.textContent = "this entry has no displayable content";
		return;
	}
	body.innerHTML = html;
}

export function installSearch() {
	if (installed) return;
	installed = true;
	ui.searchMode.value = SEARCH_DEFAULTS.mode;
	ui.searchRole.value = SEARCH_DEFAULTS.role;
	ui.searchSort.value = SEARCH_DEFAULTS.sort;

	ui.searchToggle.addEventListener("click", () => {
		if (state.search.open) closeSearch();
		else openSearch({ focus: true, select: true });
	});
	ui.searchClose.addEventListener("click", () => {
		closeSearch();
		ui.searchToggle.focus();
	});
	ui.searchOptionsToggle.addEventListener("click", () => {
		const open = ui.searchOptions.hidden;
		ui.searchOptions.hidden = !open;
		ui.searchOptionsToggle.setAttribute("aria-expanded", String(open));
	});
	ui.searchInput.addEventListener("input", scheduleSearch);
	ui.searchInput.addEventListener("keydown", (event) => {
		if (event.key === "Enter") {
			event.preventDefault();
			runSearch();
		}
	});
	for (const control of [
		ui.searchMode,
		ui.searchRole,
		ui.searchSort,
		ui.searchCase,
		ui.searchWord,
		ui.searchThinking,
		ui.searchTools,
	]) {
		control.addEventListener("change", () => runSearch());
	}

	window.addEventListener("keydown", (event) => {
		if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f" && state.sessionId) {
			event.preventDefault();
			openSearch({ focus: true, select: true });
			return;
		}
		if (event.key !== "Escape" || event.defaultPrevented || !state.search.open) return;
		event.preventDefault();
		if (!ui.searchPreview.hidden) showResultsView();
		else closeSearch();
	});
}
