// DOM seam for per-message activity affordances, live activity rows and the
// selected-owner state consumed by the activity drawer. No feature handlers:
// transcript/drawer register through the small handler object below.
import {
	ACTIVITY_MODE_KEY,
	LIVE_OWNER_KEY,
	applyLiveThought,
	createLiveActivity,
	isVisibleTool,
	liveBash,
	liveOwnerFrom,
	liveToolEnd,
	liveToolStart,
	liveToolUpdate,
	parseActivityMode,
	trailingOwnerKey,
} from "./activity.js";
import { activityRowHtml, activityRowInnerHtml, activityTrailingHtml, activityWrenchButtonHtml } from "./render.js";
import { ensureBlockActions } from "./reftagActions.js";
import { scheduleScroll } from "./scroll.js";
import { state } from "./kernel/state.js";
import { ui } from "./kernel/ui.js";

const handlers = {
	open: null, // (ownerKey, owner) => void
	close: null, // () => void
	update: null, // (ownerKey, owner) => void
	rekey: null, // (oldKey, newKey, owner) => void
	liveReset: null, // (ownerKey, owner) => void
	requestFull: null, // (entryId) => void
	entryUpdated: null, // (entry, id) => void
};

export function configureActivityDrawerSeam(next = {}) {
	for (const key of Object.keys(handlers)) {
		if (typeof next[key] === "function") handlers[key] = next[key];
	}
}

export function requestFullEntry(id) {
	handlers.requestFull?.(id);
}

export function notifyEntryUpdated(entry, id) {
	handlers.entryUpdated?.(entry, id);
}

export function currentOwner(key) {
	if (!key) return null;
	if (key === LIVE_OWNER_KEY) {
		const row = ui.log.querySelector('.activity-row[data-activity-live="1"]');
		if (!state.activity.liveActive && state.activity.live.items.length === 0 && !row) return null;
		return {
			key: LIVE_OWNER_KEY,
			kind: "live",
			entryId: null,
			items: state.activity.live.items,
			live: true,
		};
	}
	return state.activity.completed.get(key) ?? state.activity.model?.ownerByKey?.get(key) ?? null;
}

function rowClasses(options) {
	const classes = ["activity-row"];
	if (options.selected) classes.push("selected");
	if (options.live) classes.push("live-temp");
	if (options.working) classes.push("working");
	if (options.trailing) classes.push("trailing");
	if (options.completed) classes.push("live-completed");
	return classes.join(" ");
}

function paintRow(row, key, owner, options = {}) {
	const selected = state.activity.selectedKey === key;
	const inner = activityRowInnerHtml(key, owner?.items ?? [], {
		mode: state.activityMode,
		selected,
		live: options.live === true,
		working: options.working === true,
	});
	if (!inner) {
		row.remove();
		return false;
	}
	row.className = rowClasses({ ...options, selected });
	row.dataset.activityOwner = key;
	if (options.anchor) row.dataset.activityAnchor = options.anchor;
	else delete row.dataset.activityAnchor;
	if (options.card) row.dataset.activityCard = options.card;
	else delete row.dataset.activityCard;
	if (options.live) row.dataset.activityLive = "1";
	else delete row.dataset.activityLive;
	row.innerHTML = inner;
	return true;
}

function menuButton() {
	return ui.activityMode ?? null;
}

export function updateActivityModeButton() {
	const button = menuButton();
	if (!button) return;
	const summary = state.activityMode === "summary";
	button.textContent = summary ? "activity: summary → icons" : "activity: icons → summary";
	const label = summary
		? "Activity affordance mode: single summary button; switch to wrapping icon row"
		: "Activity affordance mode: wrapping icon row; switch to single summary button";
	button.setAttribute("aria-label", label);
	button.title = label;
}

export function saveActivityMode(mode) {
	try {
		localStorage.setItem(ACTIVITY_MODE_KEY, mode);
	} catch {}
}

export function setActivityMode(mode, { persist = true } = {}) {
	const next = parseActivityMode(mode);
	state.activityMode = next;
	if (persist) saveActivityMode(next);
	updateActivityModeButton();
	refreshActivityRows();
}

export function toggleActivityMode() {
	setActivityMode(state.activityMode === "summary" ? "icons" : "summary");
}

function findLiveRow() {
	return ui.log.querySelector('.activity-row[data-activity-live="1"]');
}

function liveRowHost() {
	const streaming = state.streaming;
	if (!streaming || !streaming.isConnected) return null;
	if (ui.log.lastElementChild !== streaming) return null;
	return streaming;
}

function placeRow(row) {
	if (!row) return;
	const host = liveRowHost();
	if (host) {
		if (row.parentElement !== host) host.append(row);
	} else if (ui.log.lastElementChild !== row) {
		ui.log.append(row);
	}
}

export function resetLiveActivity() {
	findLiveRow()?.remove();
	state.activity.live = createLiveActivity();
	state.activity.liveActive = false;
	state.activity.liveWorking = false;
	if (state.activity.selectedKey === LIVE_OWNER_KEY) {
		state.activity.selectedKey = null;
		handlers.close?.();
	}
}

/**
 * Replace the live owner's items in place. When `preserveSelection` is set and
 * the live owner is selected, the open drawer stays open on it with its
 * expansion and follow/pause state intact.
 */
export function replaceLiveActivity(items, { active = false, working = false, preserveSelection = false } = {}) {
	findLiveRow()?.remove();
	const list = Array.isArray(items) ? items.map((item) => ({ ...item, live: true })) : [];
	state.activity.live = { ...createLiveActivity(), items: list };
	state.activity.liveActive = active === true;
	state.activity.liveWorking = working === true;
	if (preserveSelection && state.activity.selectedKey === LIVE_OWNER_KEY) {
		handlers.update?.(LIVE_OWNER_KEY, currentOwner(LIVE_OWNER_KEY));
		return;
	}
	if (state.activity.selectedKey === LIVE_OWNER_KEY) {
		state.activity.selectedKey = null;
		handlers.close?.();
	}
}

/** Seed persisted current-turn activity into the live row after a busy snapshot. */
export function seedLiveActivity(items) {
	if (!Array.isArray(items) || items.length === 0) return false;
	replaceLiveActivity(items, { active: true, working: true, preserveSelection: true });
	return true;
}

export function hideLiveRow() {
	findLiveRow()?.remove();
}

export function renderLiveRow() {
	let row = findLiveRow();
	const working = state.activity.liveWorking || state.activity.liveActive;
	const items = state.activity.live.items;
	const shouldShow = state.activity.liveActive || working || items.length > 0;
	if (!shouldShow) {
		row?.remove();
		return null;
	}
	if (!row) {
		const holder = document.createElement("div");
		holder.innerHTML = activityRowHtml(LIVE_OWNER_KEY, items, {
			mode: state.activityMode,
			selected: state.activity.selectedKey === LIVE_OWNER_KEY,
			live: true,
			working,
		});
		row = holder.firstElementChild;
		if (!row) return null;
		placeRow(row);
	} else {
		paintRow(row, LIVE_OWNER_KEY, { items }, { live: true, working });
		placeRow(row);
	}
	scheduleScroll();
	return row;
}

/** Keep the live row after the newest transcript block without repainting it. */
export function placeLiveRow() {
	placeRow(findLiveRow());
}

export function syncActivityWrenchSelection(root = ui.log) {
	if (!root || typeof root.querySelectorAll !== "function") return;
	for (const button of root.querySelectorAll(".activity-wrench")) {
		const selected = button.dataset.activityOwner === state.activity.selectedKey;
		button.classList.toggle("selected", selected);
		button.setAttribute("aria-pressed", selected ? "true" : "false");
	}
}

export function attachActivityWrench(block, owner, { replace = true } = {}) {
	if (!block || !owner || (owner.items?.length ?? 0) === 0) return null;
	const actions = ensureBlockActions(block);
	if (!actions) return null;
	const selected = state.activity.selectedKey === owner.key;
	const html = activityWrenchButtonHtml(owner.key, owner.items, { selected });
	const existing = actions.querySelector(".activity-wrench");
	if (existing) {
		if (!replace && existing.dataset.activityOwner !== owner.key) return null;
		existing.outerHTML = html;
	} else {
		const more = actions.querySelector(":scope > .reftag-more");
		if (more) more.insertAdjacentHTML("beforebegin", html);
		else actions.insertAdjacentHTML("beforeend", html);
	}
	return actions.querySelector(".activity-wrench");
}

function previousMessageBlock(node) {
	let prev = node?.previousElementSibling ?? null;
	while (
		prev &&
		(prev.classList.contains("activity-trailing") ||
			prev.classList.contains("activity-row") ||
			prev.classList.contains("earlier") ||
			prev.classList.contains("peer-notice"))
	) {
		prev = prev.previousElementSibling;
	}
	return prev;
}

function lastMessageBlock() {
	const blocks = [
		...ui.log.querySelectorAll(
			".entry, .block.user, .block.assistant, .block.bash, details.tool, .tool.image-card, .compact-boundary",
		),
	].filter((node) => !node.closest(".activity-row, .activity-trailing"));
	return blocks.at(-1) ?? null;
}

/**
 * Place a trailing owner on the preceding visible message's action row when
 * that row does not already belong to another owner; otherwise keep the
 * standalone trailing wrench.
 */
function placeTrailingOwner(owner) {
	if (!owner || (owner.items?.length ?? 0) === 0) return false;
	const target = lastMessageBlock();
	if (target && attachActivityWrench(target, owner, { replace: false })) return true;
	const html = activityTrailingHtml(owner.key, owner.items, {
		selected: state.activity.selectedKey === owner.key,
	});
	if (!html) return false;
	ui.log.insertAdjacentHTML("beforeend", html);
	return true;
}

export function decorateActivityWrenches(root = ui.log) {
	if (!root || typeof root.querySelectorAll !== "function") return;
	const model = state.activity.model;
	for (const block of root.querySelectorAll("section[data-entry], details[data-entry]")) {
		const entryId = block.dataset.entry;
		if (!entryId) continue;
		for (const owner of model?.owners ?? []) {
			if (owner.entryId !== entryId || !owner.items?.length) continue;
			attachActivityWrench(block, owner);
		}
	}
	for (const trailing of [...root.querySelectorAll(".activity-trailing")]) {
		const ownerKey = trailing.dataset.activityOwner;
		const owner = model?.ownerByKey?.get(ownerKey);
		if (!owner?.items?.length) {
			trailing.remove();
			continue;
		}
		const target = previousMessageBlock(trailing);
		if (target && attachActivityWrench(target, owner, { replace: false })) {
			trailing.remove();
		}
	}
	syncActivityWrenchSelection(root);
}

export function refreshActivityRows() {
	const rows = [...ui.log.querySelectorAll(".activity-row")];
	for (const row of rows) {
		if (row.dataset.activityLive === "1") {
			renderLiveRow();
			continue;
		}
		const key = row.dataset.activityOwner;
		const owner = currentOwner(key);
		if (!owner || (owner.items?.length ?? 0) === 0) {
			row.remove();
			continue;
		}
		paintRow(row, key, owner, {
			anchor: row.dataset.activityAnchor || null,
			card: row.dataset.activityCard || null,
			trailing: row.classList.contains("trailing"),
			completed: row.classList.contains("live-completed"),
		});
	}
	if (!findLiveRow()) renderLiveRow();
	syncActivityWrenchSelection();
}

export function syncActivitySelection() {
	refreshActivityRows();
}

export function selectActivityOwner(key) {
	if (!key) return;
	if (state.activity.selectedKey === key) {
		clearActivitySelection({ notify: true });
		return;
	}
	const owner = currentOwner(key);
	if (!owner) return;
	state.activity.selectedKey = key;
	syncActivitySelection();
	handlers.open?.(key, owner);
}

export function clearActivitySelection({ notify = false } = {}) {
	const had = Boolean(state.activity.selectedKey);
	state.activity.selectedKey = null;
	syncActivitySelection();
	if (notify && had) handlers.close?.();
}

function notifySelected(key, owner) {
	if (state.activity.selectedKey === key) handlers.update?.(key, owner);
}

// -------------------------------------------------------------------- live turn

export function beginLiveTurn() {
	state.activity.turnSeq += 1;
	// A steering/retry continuation emits a fresh agent_start before the next
	// user boundary; keep the activity already collected for this turn until
	// that boundary settles it instead of wiping it here. Keep the phase
	// counter moving so a later thinking item cannot overwrite an earlier one.
	if ((state.activity.live.items?.length ?? 0) === 0) {
		state.activity.live = createLiveActivity();
		state.activity.livePhase = 0;
	}
	state.activity.liveActive = true;
	state.activity.liveWorking = true;
	renderLiveRow();
}

export function beginLiveAssistantMessage() {
	state.activity.livePhase += 1;
	state.activity.liveActive = true;
	state.activity.liveWorking = true;
	renderLiveRow();
}

/** Existing live-thinking data path (`state.liveThought`) feeds the live row. */
export function syncLiveThought() {
	const thought = state.liveThought;
	if (!thought) return;
	const text = typeof thought.text === "string" ? thought.text : "";
	if (text.length > 0) {
		state.activity.live = applyLiveThought(state.activity.live, {
			text,
			active: thought.active !== false,
			phase: state.activity.livePhase,
		});
		state.activity.liveWorking = true;
		renderLiveRow();
		notifySelected(LIVE_OWNER_KEY, currentOwner(LIVE_OWNER_KEY));
		return;
	}
	if (thought.active) {
		state.activity.liveActive = true;
		state.activity.liveWorking = true;
		renderLiveRow();
	}
}

export function finishLiveThought() {
	const item = [...state.activity.live.items].reverse().find((candidate) => candidate.kind === "thinking");
	if (!item || item.active !== true) return;
	state.activity.live = applyLiveThought(state.activity.live, {
		text: item.text,
		active: false,
		phase: state.activity.livePhase,
	});
	renderLiveRow();
	notifySelected(LIVE_OWNER_KEY, currentOwner(LIVE_OWNER_KEY));
}

export function liveToolStartEvent(event) {
	if (isVisibleTool(event.toolName)) return;
	state.activity.live = liveToolStart(state.activity.live, {
		toolCallId: event.toolCallId ?? "",
		toolName: event.toolName ?? "tool",
		args: event.args ?? null,
	});
	state.activity.liveActive = true;
	state.activity.liveWorking = true;
	renderLiveRow();
	notifySelected(LIVE_OWNER_KEY, currentOwner(LIVE_OWNER_KEY));
}

export function liveToolUpdateEvent(event) {
	if (!event.toolCallId) return;
	state.activity.live = liveToolUpdate(state.activity.live, {
		toolCallId: event.toolCallId,
		partialResult: event.partialResult,
	});
	renderLiveRow();
	notifySelected(LIVE_OWNER_KEY, currentOwner(LIVE_OWNER_KEY));
}

export function liveToolEndEvent(event, sessionId) {
	state.activity.live = liveToolEnd(state.activity.live, {
		toolCallId: event.toolCallId ?? "",
		toolName: event.toolName ?? "tool",
		result: event.result ?? {},
		isError: event.isError === true,
		durationMs: typeof event.durationMs === "number" ? event.durationMs : null,
		sessionId,
	});
	state.activity.liveActive = true;
	state.activity.liveWorking = true;
	renderLiveRow();
	notifySelected(LIVE_OWNER_KEY, currentOwner(LIVE_OWNER_KEY));
}

export function liveBashStart(id, message) {
	state.activity.live = liveBash(state.activity.live, { bashId: id, message });
	state.activity.liveActive = true;
	state.activity.liveWorking = true;
	renderLiveRow();
	notifySelected(LIVE_OWNER_KEY, currentOwner(LIVE_OWNER_KEY));
}

export function liveBashUpdate(id, delta) {
	const item = state.activity.live.items.find((candidate) => candidate.kind === "bash" && candidate.bashId === id);
	if (!item) return;
	const message = { ...item.message, output: `${item.message?.output ?? ""}${delta}`, running: true };
	state.activity.live = liveBash(state.activity.live, { bashId: id, message });
	renderLiveRow();
	notifySelected(LIVE_OWNER_KEY, currentOwner(LIVE_OWNER_KEY));
}

export function liveBashFinish(frame) {
	const existing = state.activity.live.items.find(
		(candidate) => candidate.kind === "bash" && candidate.bashId === frame.id,
	);
	let message;
	if (frame.error) {
		message = {
			...(existing?.message ?? { command: frame.command ?? "", output: "" }),
			running: false,
			error: frame.error,
		};
	} else {
		message = { ...frame };
	}
	state.activity.live = liveBash(state.activity.live, { bashId: frame.id, message });
	renderLiveRow();
	notifySelected(LIVE_OWNER_KEY, currentOwner(LIVE_OWNER_KEY));
}

function completeTrailingOwner(owner) {
	state.activity.completed.set(owner.key, owner);
	placeTrailingOwner(owner);
	findLiveRow()?.remove();
	scheduleScroll();
}

function moveSelectionFromLive(newKey, owner) {
	if (state.activity.selectedKey !== LIVE_OWNER_KEY) return;
	state.activity.selectedKey = newKey;
	syncActivitySelection();
	handlers.rekey?.(LIVE_OWNER_KEY, newKey, owner);
}

export function completeLiveAnswer(message = {}, target = null) {
	const stamp =
		typeof message.timestamp === "number"
			? String(message.timestamp)
			: `${state.activity.turnSeq}:${state.activity.livePhase}`;
	const owner = liveOwnerFrom(state.activity.live, {
		key: `live-answer:${stamp}`,
		kind: "assistant",
		timestamp: message.timestamp,
	});
	state.activity.completed.set(owner.key, owner);
	findLiveRow()?.remove();
	if ((owner.items?.length ?? 0) > 0) {
		if (target) attachActivityWrench(target, owner);
		else completeTrailingOwner(owner);
	}
	state.activity.live = createLiveActivity();
	state.activity.liveActive = false;
	state.activity.liveWorking = false;
	moveSelectionFromLive(owner.key, owner);
	return owner;
}

/**
 * A steering user message closes the preceding activity span. Freeze what the
 * live row holds into a completed trailing owner placed before the new user
 * block (on the preceding visible message's action row when possible), then
 * start a fresh working row for activity after it.
 */
export function flushLiveActivityBeforeUser(message = null) {
	const items = state.activity.live.items;
	if (items.length === 0) return null;
	const owner = liveOwnerFrom(state.activity.live, {
		key: trailingOwnerKey({
			timestamp: typeof message?.timestamp === "number" ? message.timestamp : undefined,
			item: items.at(-1),
		}),
		kind: "trailing",
		trailing: true,
	});
	state.activity.completed.set(owner.key, owner);
	placeTrailingOwner(owner);
	moveSelectionFromLive(owner.key, owner);
	state.activity.live = createLiveActivity();
	state.activity.liveActive = state.info?.state === "busy";
	state.activity.liveWorking = state.activity.liveActive;
	findLiveRow()?.remove();
	if (state.activity.liveActive) renderLiveRow();
	scheduleScroll();
	return owner;
}

export function settleLiveTurn() {
	const items = state.activity.live.items;
	if (items.length > 0) {
		const owner = liveOwnerFrom(state.activity.live, {
			key: trailingOwnerKey({ item: items.at(-1) }),
			kind: "trailing",
			trailing: true,
		});
		completeTrailingOwner(owner);
		moveSelectionFromLive(owner.key, owner);
	} else {
		findLiveRow()?.remove();
		if (state.activity.selectedKey === LIVE_OWNER_KEY) {
			state.activity.selectedKey = null;
			handlers.close?.();
		}
	}
	state.activity.live = createLiveActivity();
	state.activity.liveActive = false;
	state.activity.liveWorking = false;
}

/**
 * A visible tool result boundary owns preceding live activity, then resets the
 * live temp row for activity after the visible card.
 */
export function flushLiveToVisibleTool(toolCallId, card) {
	const items = state.activity.live.items;
	const owner = liveOwnerFrom(state.activity.live, {
		key: `live-tool:${toolCallId || "tool"}`,
		kind: "tool",
	});
	owner.toolCallId = toolCallId;
	state.activity.live = createLiveActivity();
	state.activity.liveActive = true;
	state.activity.liveWorking = true;
	if (items.length > 0) {
		state.activity.completed.set(owner.key, owner);
		if (card) attachActivityWrench(card, owner);
		else completeTrailingOwner(owner);
	}
	renderLiveRow();
	if (state.activity.selectedKey === LIVE_OWNER_KEY) {
		handlers.liveReset?.(LIVE_OWNER_KEY, currentOwner(LIVE_OWNER_KEY));
	}
	notifySelected(owner.key, owner);
	return owner;
}

// -------------------------------------------------------------- snapshot model

export function setActivityModel(model) {
	state.activity.model = model;
	const selected = state.activity.selectedKey;
	if (selected && selected !== LIVE_OWNER_KEY && !state.activity.completed.has(selected)) {
		const owner = model?.ownerByKey?.get(selected);
		if (!owner) {
			state.activity.selectedKey = null;
			handlers.close?.();
		} else {
			handlers.update?.(selected, owner);
		}
	}
}

export function setActivitySelectedFromDrawer(key) {
	state.activity.selectedKey = key ?? null;
	syncActivitySelection();
}

let installed = false;

export function installActivityAffordance() {
	if (installed) return;
	installed = true;
	updateActivityModeButton();
	menuButton()?.addEventListener("click", (event) => {
		event.preventDefault();
		toggleActivityMode();
	});
	ui.log.addEventListener("click", (event) => {
		const control = event.target.closest?.(".activity-chip, .activity-summary, .activity-wrench");
		if (!control) return;
		const row = control.closest(".activity-row");
		const key = control.dataset.activityOwner || row?.dataset.activityOwner;
		if (!key) return;
		event.preventDefault();
		selectActivityOwner(key);
	});
}
