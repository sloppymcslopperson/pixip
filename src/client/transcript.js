// Client transcript module; shared state lives in kernel/state.js.
import { resolveAgentSender } from "./agentMessage.js";
import { groupEntries, hasVisibleTranscriptEntries, isVisibleTool, splitFinalTrailingOwner } from "./activity.js";
import { appendBlock, hideThinkingIndicator, scheduleThinkingPaint, showThinkingIndicator } from "./transcriptView.js";
import {
	beginLiveAssistantMessage,
	beginLiveTurn,
	completeLiveAnswer,
	flushLiveActivityBeforeUser,
	flushLiveToVisibleTool,
	liveBashUpdate,
	liveToolEndEvent,
	liveToolStartEvent,
	liveToolUpdateEvent,
	placeLiveRow,
	configureActivityDrawerSeam,
	decorateActivityWrenches,
	notifyEntryUpdated,
	resetLiveActivity,
	renderLiveRow,
	seedLiveActivity,
	setActivityModel,
	settleLiveTurn,
} from "./activityView.js";
import { endCompaction, startCompaction } from "./compaction.js";
import { applyLiveThinkingFrame, applyThinkingEvent, createLiveThought } from "./thinkingStream.js";
import { installDeps } from "./configure.js";
import { renderQueue } from "./queueView.js";
import { decorateRefBlocks, decorateUserRefs, stampRef, tagForLiveMessage } from "./reftagActions.js";
import { scheduleScroll, scrollToEnd } from "./scroll.js";
import { applyInfo, renderPeerNotice, setBusy } from "./sessionView.js";
import { queueFromEvent } from "./queue.js";
import { reconcilePendingEcho, reconcilePendingQueue } from "./pendingView.js";
import {
	activityTrailingHtml,
	assistantErrorBodyHtml,
	assistantErrorHtml,
	bylineHtml,
	escapeHtml,
	renderAssistantBody,
	renderEntry,
	renderUserContent,
	summarizeArgs,
	textOf,
	toolBlock,
	toolCallsOf,
	toolResultParts,
} from "./render.js";
import { toast } from "./toast.js";
import { readingDistance, restoreScrollTop } from "./transcriptScroll.js";
import {
	FIRST_PAINT_BYTES,
	FILL_CHUNK_BYTES,
	entryWeight,
	lastEntryId,
	mergeTail as mergeWindow,
	oldestEntryId,
	planFillChunk,
	planFirstPaint,
	prependWindow,
	unseenEntries,
} from "./transcriptWindow.js";
import { send } from "./transport.js";
import { PAUSE_LABEL } from "./pauseModel.js";
import { state } from "./kernel/state.js";
import { ui } from "./kernel/ui.js";

let deps;

export function configureTranscript(next) {
	deps = installDeps("transcript", "configureTranscript", next, ["handleUiRequest"]);
}

export let fillTimer = 0;

export let fillToken = 0;

/** Assistant timestamp for the live coverage key, mirroring coverageKey(). */
let liveAssistantTs;

export function mergeTail(entries, more) {
	const result = mergeWindow(state.entries, entries, more);
	state.entries = result.entries;
	state.more = result.more;
}

export { FIRST_PAINT_BYTES, FILL_CHUNK_BYTES, entryWeight, lastEntryId, oldestEntryId };

/** Requests already in flight, so a toggle + button tap fetches once. */
const pendingFull = new Set();

/** A raw-byte tail can fall well short of the expected 200-entry window. */
const AUTO_EARLIER_LIMIT = 3;
const WINDOW_ENTRY_TARGET = 200;
let autoEarlierPending = false;
let autoEarlierAttempts = 0;

function requestFull(entryId) {
	if (typeof entryId !== "string" || !entryId || pendingFull.has(entryId)) return;
	pendingFull.add(entryId);
	send({ t: "entry", id: entryId });
}

configureActivityDrawerSeam({ requestFull });

function detailsKey(details) {
	return details.dataset.call || details.className;
}

function callsFromEntries(entries) {
	const calls = new Map();
	for (const entry of entries) {
		if (entry?.type === "message" && entry.message?.role === "assistant") {
			for (const call of toolCallsOf(entry.message.content)) calls.set(call.id, call);
		}
	}
	return calls;
}

function trackTools() {
	for (const node of ui.log.querySelectorAll(".tool[data-call]")) state.tools.set(node.dataset.call, node);
}

/**
 * A `tool_execution_end` whose start this client never saw: the call began
 * before the socket attached, or the hub's unresolved-start replay raced the
 * snapshot and the call ended in between. Paint the finished card from the end
 * frame (args from the assistant toolCall if the window has it) so the result is
 * not silently dropped. Returns null when the frame carries no call id.
 */
function appendToolEndCard(event) {
	if (!event.toolCallId) return null;
	const call = callsFromEntries(state.entries).get(event.toolCallId);
	const summary = call ? summarizeArgs(call.name, call.arguments) : "";
	const html = toolBlock(event.toolName ?? call?.name ?? "tool", summary, "", "", null, event.toolCallId);
	const host = appendBlock("", html, true);
	host.classList.add("tool-host");
	const card = host.firstElementChild;
	if (card) state.tools.set(event.toolCallId, card);
	return card;
}

/** Every bounded-window block gets a visible way to ask for its full text. */
function trackTruncated() {
	for (const block of ui.log.querySelectorAll('[data-truncated="1"]')) {
		if (block.querySelector(":scope > .load-full")) continue;
		const button = document.createElement("button");
		button.type = "button";
		button.className = "load-full";
		button.dataset.entry = block.dataset.entry;
		button.textContent = "load full";
		block.append(button);
	}
}

/**
 * Upgrade or downgrade sender links after the dashboard list arrives or changes.
 * A deep-linked transcript paints before the first `sessions` frame, so a
 * sender can start as plain text and become a button without a repaint.
 */
export function decorateAgentSenders(root = ui.log) {
	if (!root || typeof root.querySelectorAll !== "function") return;
	for (const node of root.querySelectorAll(".agent-message .agent-sender[data-sender-id]")) {
		const sender = resolveAgentSender(node.dataset.senderId, state.sessions);
		const linked = sender.routeId !== null;
		if (linked === (node.tagName === "BUTTON")) {
			if (linked) node.dataset.route = sender.routeId;
			else delete node.dataset.route;
			if (node.textContent !== sender.name) node.textContent = sender.name;
			continue;
		}
		const next = document.createElement(linked ? "button" : "span");
		next.className = "agent-sender";
		next.dataset.senderId = sender.senderId;
		if (linked) {
			next.type = "button";
			next.dataset.route = sender.routeId;
		}
		next.textContent = sender.name;
		node.replaceWith(next);
	}
}

/**
 * Mark snapshot entries so a block can be found and replaced after its full
 * text arrives. `truncated` is the fetchable window cap; `fullTruncated` is the
 * hard cap and deliberately gets no repeated fetch affordance.
 */
function entryAttrs(entry) {
	return ` data-entry="${escapeHtml(entry.id)}"${entry.truncated === true ? ' data-truncated="1"' : ""}`;
}

function tagEntry(html, entry) {
	if (!html || typeof entry?.id !== "string" || entry.id.length === 0) return html;
	return html.replace(/^<(section|details)/, `<$1${entryAttrs(entry)}`);
}

/**
 * An assistant entry can render a top-level thought box and the answer block
 * as siblings. The neutral container keeps windowing, full-entry replacement
 * and reftag decoration addressed to one entry node.
 */
function tagAssistantEntry(html, entry) {
	if (!html || typeof entry?.id !== "string" || entry.id.length === 0) return html;
	return `<section class="entry"${entryAttrs(entry)}>${html}</section>`;
}

export function earlierButton() {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "earlier";
	button.textContent = state.loadingEarlier ? "loading…" : "load earlier";
	button.disabled = state.loadingEarlier;
	button.addEventListener("click", () => {
		const before = oldestEntryId(state.entries);
		if (!before || state.loadingEarlier) return;
		state.loadingEarlier = true;
		button.textContent = "loading…";
		button.disabled = true;
		send({ t: "earlier", before });
	});
	return button;
}

function newestCompactionId(entries) {
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		if (entries[index]?.type === "compaction" && typeof entries[index].id === "string") return entries[index].id;
	}
	return null;
}

function rowsByAnchor(model) {
	const anchors = new Map();
	for (const owner of model?.owners ?? []) {
		if (!owner?.items?.length) continue;
		let anchor = owner.entryId;
		if (!anchor) {
			for (let index = owner.items.length - 1; index >= 0; index -= 1) {
				const item = owner.items[index];
				const id = item?.resultEntryId ?? item?.entryId;
				if (id) {
					anchor = id;
					break;
				}
			}
		}
		if (!anchor) continue;
		const list = anchors.get(anchor) ?? [];
		list.push(owner);
		anchors.set(anchor, list);
	}
	return anchors;
}

export function htmlOf(entries, calls, model = null, options = {}) {
	const boundaryId = newestCompactionId(state.entries ?? []);
	const context = {
		sessionId: state.info?.id,
		compaction: boundaryId && state.compactionMeta?.id === boundaryId ? state.compactionMeta : null,
		sessions: state.sessions,
	};
	const grouping = model ?? groupEntries(entries, { sessionId: context.sessionId });
	const anchors = rowsByAnchor(grouping);
	const selectedKey = options.selectedKey ?? state.activity?.selectedKey ?? null;
	const blocks = [];
	for (const entry of entries) {
		if (entry?.type === "message" && entry.message?.role === "assistant") {
			const message = entry.message;
			const body = renderAssistantBody(message.content ?? [], false);
			const timestamp = message.timestamp ?? entry.timestamp;
			const failure = assistantErrorHtml(message, { timestamp, now: context.now });
			const inner =
				(body ? `<section class="block assistant">${bylineHtml("pi", timestamp, context.now)}${body}</section>` : "") +
				failure;
			if (inner) {
				blocks.push(tagAssistantEntry(inner, entry));
			}
		} else if (entry?.type === "message" && entry.message?.role === "toolResult") {
			const call = calls.get(entry.message.toolCallId);
			const name = entry.message.toolName ?? call?.name ?? "tool";
			if (isVisibleTool(name)) {
				const { output, image } = toolResultParts(entry.message, context.sessionId);
				blocks.push(
					tagEntry(
						toolBlock(
							name,
							call ? summarizeArgs(call.name, call.arguments) : "",
							output,
							entry.message.isError ? " error" : "",
							null,
							entry.message.toolCallId ?? "",
							{ image },
						),
						entry,
					),
				);
			}
		} else if (entry?.type === "message" && entry.message?.role === "bashExecution") {
			// Bash cards are elided from main chat; they live in the activity drawer.
		} else {
			const html = tagEntry(renderEntry(entry, context), entry);
			if (html) blocks.push(html);
		}
		// Trailing activity is painted in transcript order after its anchor entry
		// (visible or not); decorateActivityWrenches then attaches it to the
		// preceding visible message when that message has no other owner.
		for (const owner of anchors.get(entry?.id) ?? []) {
			if (owner.trailing !== true) continue;
			blocks.push(
				activityTrailingHtml(owner.key, owner.items, {
					selected: owner.key === selectedKey,
				}),
			);
		}
	}
	return blocks.join("");
}

/** Replace one block after its full entry arrives, keeping its open details. */
export function applyFullEntry(frame) {
	const id = typeof frame?.id === "string" ? frame.id : "";
	if (!id) return;
	pendingFull.delete(id);
	if (frame.error || !frame.entry) {
		toast(frame.error ?? "full text is not available yet");
		for (const button of ui.log.querySelectorAll(`.load-full[data-entry="${CSS.escape(id)}"]`)) {
			button.disabled = false;
			button.textContent = "load full";
		}
		notifyEntryUpdated(null, id);
		return;
	}
	const entry = frame.entry;
	const index = state.entries.findIndex((item) => item?.id === id);
	if (index < 0) return;
	state.entries = state.entries.map((item, at) => (at === index ? entry : item));
	const distance = readingDistance(state.stick, ui.log.clientHeight, ui.log.scrollHeight, ui.log.scrollTop);
	const open = new Set();
	for (const details of ui.log.querySelectorAll("details[open]")) {
		const anchor = details.closest("[data-entry]")?.dataset.entry ?? "";
		open.add(`${anchor}|${detailsKey(details)}`);
	}
	renderTranscript(distance);
	for (const details of ui.log.querySelectorAll("details")) {
		const anchor = details.closest("[data-entry]")?.dataset.entry ?? "";
		if (open.has(`${anchor}|${detailsKey(details)}`)) details.open = true;
	}
	ui.log.scrollTop = restoreScrollTop(distance, ui.log.scrollHeight);
	notifyEntryUpdated(entry);
}

ui.log.addEventListener("click", (event) => {
	const button = event.target.closest(".load-full");
	if (!button) return;
	event.preventDefault();
	button.disabled = true;
	button.textContent = "loading…";
	requestFull(button.dataset.entry);
});

ui.log.addEventListener(
	"toggle",
	(event) => {
		const details = event.target;
		if (!(details instanceof HTMLDetailsElement) || !details.open) return;
		const block = details.closest('[data-truncated="1"]');
		if (block) requestFull(block.dataset.entry);
	},
	true,
);

export function renderTranscript(distance = null, options = {}) {
	const restore = () => {
		if (distance !== null) ui.log.scrollTop = restoreScrollTop(distance, ui.log.scrollHeight);
	};
	clearTimeout(fillTimer);
	fillToken += 1;
	const token = fillToken;

	state.tools.clear();
	const calls = callsFromEntries(state.entries);
	let model = groupEntries(state.entries, { sessionId: state.info?.id });
	let seededItems = null;
	if (options?.seedLive === true) {
		const split = splitFinalTrailingOwner(model);
		model = split.model;
		seededItems = split.items;
	}
	state.activity.completed.clear();
	setActivityModel(model);
	if (options?.seedLive === true) {
		if (!seededItems || seededItems.length === 0) resetLiveActivity();
		else seedLiveActivity(seededItems);
	}

	const entries = state.entries;
	let { start } = planFirstPaint(entries, FIRST_PAINT_BYTES);
	const older = state.more && oldestEntryId(entries) ? earlierButton() : null;

	ui.log.innerHTML =
		entries.length === 0
			? '<div class="block meta">no messages yet — say something</div>'
			: htmlOf(entries.slice(start), calls, model);
	if (older) ui.log.prepend(older);
	renderPeerNotice();
	renderLiveRow();
	trackTools();
	trackTruncated();
	decorateRefBlocks(ui.log);
	decorateActivityWrenches(ui.log);
	decorateAgentSenders(ui.log);
	restore();

	// Older entries of the same window fill in above, chunk by chunk. The
	// distance from the bottom is held constant, so a pinned view stays pinned.
	const fill = () => {
		if (token !== fillToken || start === 0) return;
		const { from } = planFillChunk(entries, start, FILL_CHUNK_BYTES);
		ui.log.insertAdjacentHTML("afterbegin", htmlOf(entries.slice(from, start), calls, model));
		if (older) ui.log.prepend(older);
		renderPeerNotice();
		trackTools();
		trackTruncated();
		decorateRefBlocks(ui.log);
		decorateActivityWrenches(ui.log);
		decorateAgentSenders(ui.log);
		restore();
		start = from;
		if (start > 0) fillTimer = setTimeout(fill, 0);
	};
	if (start > 0) fillTimer = setTimeout(fill, 0);
}

/**
 * A busy turn can flush enough elided activity to shrink the raw-byte tail far
 * below the normal 200-entry window. Top it up from the preceding history so a
 * reload never shows only the live row or the current turn's latest prompt.
 */
export function autoLoadVisibleHistory(reset = false) {
	if (reset) {
		autoEarlierPending = false;
		autoEarlierAttempts = 0;
	}
	if (autoEarlierPending || state.loadingEarlier || !state.more) return false;
	if (state.entries.length >= WINDOW_ENTRY_TARGET && hasVisibleTranscriptEntries(state.entries)) return false;
	if (autoEarlierAttempts >= AUTO_EARLIER_LIMIT) return false;
	const before = oldestEntryId(state.entries);
	if (!before) return false;
	autoEarlierAttempts += 1;
	autoEarlierPending = true;
	state.loadingEarlier = true;
	send({ t: "earlier", before });
	return true;
}

export function renderSnapshot(entries, more, options = {}) {
	// Pinned: stay at the bottom. Elsewhere: keep the same distance from the
	// bottom, which is exactly the same content once new entries are painted.
	const distance = readingDistance(state.stick, ui.log.clientHeight, ui.log.scrollHeight, ui.log.scrollTop);
	if (state.stick) state.stick = true;
	mergeTail(entries, more);
	renderTranscript(distance, options);
}

export function renderResume(entries, options = {}) {
	const fresh = unseenEntries(state.entries, entries);
	if (fresh.length === 0) return;
	const distance = readingDistance(state.stick, ui.log.clientHeight, ui.log.scrollHeight, ui.log.scrollTop);
	state.entries = [...state.entries, ...fresh];
	renderTranscript(distance, options);
}

export function appendRestartNotice(interrupted) {
	const note = document.createElement("div");
	note.className = "block meta restart";
	note.textContent = interrupted ? "pixip restarted — the previous turn was interrupted" : "pixip restarted";
	ui.log.append(note);
	scrollToEnd();
}

/**
 * The recovered-child marker: a local row (never a Pi record) with the one
 * user-gated Continue action. `clearInterruptedCard` removes it as soon as the
 * hub's status no longer carries `interrupted`.
 */
export function appendInterruptedCard() {
	const id = state.sessionId;
	if (!id) return;
	const existing = ui.log.querySelector(":scope > .interrupted-card");
	if (existing?.dataset.session === id) return;
	existing?.remove();
	const note = document.createElement("div");
	note.className = "block meta reload restart-confirm interrupted-card";
	note.dataset.session = id;
	const message = document.createElement("div");
	message.textContent =
		"pi exited mid-turn — the previous turn was interrupted. Continue sends one prompt; tools are not replayed.";
	note.append(message);
	const button = document.createElement("button");
	button.type = "button";
	button.className = "restart-force";
	button.textContent = "Continue";
	button.addEventListener("click", () => {
		button.disabled = true;
		button.textContent = "Continuing…";
		send({ t: "continue" });
	});
	note.append(button);
	ui.log.append(note);
	scrollToEnd();
}

export function clearInterruptedCard() {
	ui.log.querySelector(":scope > .interrupted-card")?.remove();
}

/** `/reload` result: a local row, never an entry in the session JSONL. */
export function appendReloadNotice(text) {
	const note = document.createElement("div");
	note.className = "block meta reload";
	note.textContent = text;
	ui.log.append(note);
	scrollToEnd();
}

/** `/pixup-restart`/`/reload` refusal: the blocker list, optional pause opt-in, one action. */
export function appendRestartCard(text, options = {}) {
	const note = document.createElement("div");
	note.className = "block meta reload restart-confirm";
	const message = document.createElement("div");
	message.textContent = options.targets ? `${text}\nPause and resume: ${options.targets}` : text;
	note.append(message);
	let box = null;
	if (options.pause === true) {
		const label = document.createElement("label");
		label.className = "restart-pause";
		box = document.createElement("input");
		box.type = "checkbox";
		label.append(box, ` ${PAUSE_LABEL}`);
		note.append(label);
	}
	const button = document.createElement("button");
	button.type = "button";
	button.className = "restart-force";
	button.textContent = options.label ?? "Force restart";
	button.addEventListener("click", () => {
		note.remove();
		options.onAction?.(Boolean(box?.checked));
	});
	note.append(button);
	ui.log.append(note);
	scrollToEnd();
}

/** A pause request timed out: reload offers wait/cancel, restart offers force. */
export function appendPauseTimeoutCard(text, actions) {
	const note = document.createElement("div");
	note.className = "block meta reload restart-confirm restart-actions";
	const message = document.createElement("div");
	message.textContent = text;
	note.append(message);
	for (const action of actions) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "restart-force";
		button.dataset.pauseAction = action.id;
		button.textContent = action.label;
		button.addEventListener("click", () => {
			note.remove();
			action.onClick?.();
		});
		note.append(button);
	}
	ui.log.append(note);
	scrollToEnd();
	return note;
}

export function prependHistory(entries, more) {
	state.loadingEarlier = false;
	const wasAuto = autoEarlierPending;
	autoEarlierPending = false;
	const distance = readingDistance(state.stick, ui.log.clientHeight, ui.log.scrollHeight, ui.log.scrollTop);
	const result = prependWindow(state.entries, entries, more);
	state.entries = result.entries;
	state.more = result.more;
	renderTranscript(distance);
	if (wasAuto) autoLoadVisibleHistory();
}

export function handleEvent(event) {
	if (!event || typeof event !== "object") return;
	switch (event.type) {
		case "agent_start":
			liveAssistantTs = undefined;
			setBusy(true);
			state.liveThought = createLiveThought(false);
			beginLiveTurn();
			showThinkingIndicator();
			break;
		case "agent_settled":
			hideThinkingIndicator();
			state.liveThought = null;
			settleLiveTurn();
			setBusy(false);
			break;
		case "message_start": {
			const message = event.message ?? {};
			if (message.role === "user") {
				// Pi echoed a real user message: retire the matching pending block,
				// not every block (another tab's accepted send can still be in flight).
				reconcilePendingEcho(textOf(message?.content));
				// A steering message closes the activity span before it; keep that
				// activity as a trailing owner ahead of the user block.
				flushLiveActivityBeforeUser(message);
				const content = renderUserContent(message, { sessions: state.sessions });
				const section = appendBlock(content.className, content.html, true);
				stampRef(section, tagForLiveMessage(message));
				decorateAgentSenders(section);
				void decorateUserRefs(section);
				placeLiveRow();
				if (state.info?.state === "busy") showThinkingIndicator();
			} else if (message.role === "assistant") {
				if (typeof message.timestamp === "number") liveAssistantTs = message.timestamp;
				// Lazy: the block is created by the first text delta, so a turn that
				// only thinks never leaves an empty labelled block behind.
				state.streaming = null;
				state.liveThought = {
					text: "",
					active: true,
					expanded: state.liveThought?.expanded === true,
				};
				beginLiveAssistantMessage();
				placeLiveRow();
				showThinkingIndicator();
			}
			break;
		}
		case "message_update":
			handleDelta(event.assistantMessageEvent ?? {});
			handleThinkingEvent(event.assistantMessageEvent ?? {});
			break;
		case "message_end": {
			const message = event.message ?? {};
			if (message.role === "assistant") {
				if (typeof message.timestamp === "number") liveAssistantTs = message.timestamp;
				const expanded = state.liveThought?.expanded === true;
				hideThinkingIndicator();
				const body = renderAssistantBody(message.content ?? [], false);
				const section = state.streaming;
				state.streaming = null;
				let answer = null;
				if (body) {
					const byline = bylineHtml("pi", message.timestamp);
					if (section) {
						section.innerHTML = `${byline}${body}`;
						answer = section;
					} else {
						answer = appendBlock("assistant", `${byline}${body}`, true);
					}
					stampRef(answer, tagForLiveMessage(message));
				} else if (section) {
					section.remove();
				}
				const failure = assistantErrorBodyHtml(message);
				const failureBlock = failure ? appendBlock("assistant error", failure, true) : null;
				placeLiveRow();
				if (body || failure) completeLiveAnswer(message, failureBlock ?? answer ?? null);
				state.liveThought = { text: "", active: false, expanded };
			}
			if (message.role === "assistant" && Array.isArray(message.content)) {
				for (const call of toolCallsOf(message.content)) state.tools.get(call.id)?.setAttribute("data-name", call.name);
			}
			break;
		}
		case "tool_execution_start": {
			// The agent is running a tool, not thinking; the indicator returns with
			// the tool result if the turn continues.
			hideThinkingIndicator();
			if (state.liveThought) {
				state.liveThought.text = "";
				state.liveThought.active = false;
			}
			const summary = summarizeArgs(event.toolName, event.args);
			if (!event.toolName && !summary) break;
			if (!isVisibleTool(event.toolName)) {
				liveToolStartEvent(event);
				break;
			}
			// Exactly one card per `toolCallId`: a replayed start can race the buffered
			// original of the same frame, and a snapshot can already carry the result.
			// Refresh the label instead of painting a second card.
			const existing = event.toolCallId ? state.tools.get(event.toolCallId) : undefined;
			if (existing) {
				if (event.toolName) existing.setAttribute("data-name", event.toolName);
				break;
			}
			const html = toolBlock(event.toolName, summary, "", "", null, event.toolCallId);
			const el = appendBlock("", html, true);
			el.classList.add("tool-host");
			if (event.toolCallId && el.firstElementChild) state.tools.set(event.toolCallId, el.firstElementChild);
			if (el.firstElementChild && typeof liveAssistantTs === "number") {
				stampRef(el.firstElementChild, tagForLiveMessage({ role: "assistant", timestamp: liveAssistantTs }));
			}
			placeLiveRow();
			break;
		}
		case "tool_execution_update": {
			const el = state.tools.get(event.toolCallId);
			if (!el) {
				liveToolUpdateEvent(event);
				break;
			}
			const out = el.querySelector(".tool-out");
			if (out && event.partialResult) out.textContent = textOf(event.partialResult.content);
			break;
		}
		case "tool_execution_end": {
			// The turn continues after a tool result, so show the thinking marker
			// again until the next assistant text/thinking arrives.
			if (state.info?.state === "busy") {
				state.liveThought = {
					text: "",
					active: true,
					expanded: state.liveThought?.expanded === true,
				};
				showThinkingIndicator();
			}
			const existingCard = state.tools.get(event.toolCallId);
			const call = callsFromEntries(state.entries).get(event.toolCallId);
			const toolName = event.toolName ?? existingCard?.dataset.name ?? call?.name ?? "tool";
			if (!isVisibleTool(toolName)) {
				liveToolEndEvent({ ...event, toolName }, state.info?.id);
				scheduleScroll();
				break;
			}
			const el = existingCard ?? appendToolEndCard({ ...event, toolName });
			if (!el) break;
			const result = event.result ?? {};
			const { output, image } = toolResultParts(
				{
					toolName,
					content: result.content,
					details: result.details,
				},
				state.info?.id,
			);
			const summaryArg = el.dataset.arg ?? (call ? summarizeArgs(call.name, call.arguments) : "");
			el.outerHTML = toolBlock(
				toolName,
				summaryArg,
				output,
				event.isError ? " error" : "",
				event.durationMs,
				event.toolCallId,
				{ image },
			);
			const next = ui.log.querySelector(`.tool[data-call="${CSS.escape(event.toolCallId ?? "")}"]`);
			if (next) state.tools.set(event.toolCallId, next);
			if (next && typeof liveAssistantTs === "number") {
				stampRef(next, tagForLiveMessage({ role: "assistant", timestamp: liveAssistantTs }));
			}
			if (next) {
				if (event.isError) next.classList.add("error");
				const time = next.querySelector(".tool-time");
				if (time && event.durationMs) time.textContent = `${event.durationMs}ms`;
				next.classList.remove("empty");
			}
			placeLiveRow();
			flushLiveToVisibleTool(event.toolCallId, next ?? el);
			scheduleScroll();
			break;
		}
		case "bash_execution_update": {
			// Verbatim event, matched by the id the client put on the bash frame.
			if (typeof event.delta !== "string") break;
			liveBashUpdate(event.id, event.delta);
			scheduleScroll();
			break;
		}
		case "extension_ui_request":
			deps.handleUiRequest(event);
			break;
		case "queue_update": {
			// The event carries the complete queue: replace, never append.
			state.queue = queueFromEvent(event);
			// A queued steer's chip is the honest pending state: the matching
			// optimistic block folds into it, so only one representation remains.
			reconcilePendingQueue(state.queue);
			renderQueue();
			break;
		}
		case "session_info_changed":
			if (state.info) state.info.name = event.name;
			applyInfo();
			break;
		case "compaction_end":
			// Success adds a boundary that is not on the live event path, so the
			// transcript is re-requested. Abort/error leaves history untouched.
			if (endCompaction(event)) send({ t: "resnapshot" });
			break;
		case "auto_retry_start":
			toast(`retrying (${event.attempt}/${event.maxAttempts}): ${event.errorMessage ?? ""}`);
			break;
		case "compaction_start":
			startCompaction(event.reason);
			break;
		case "extension_error":
			toast(`extension error: ${event.error ?? event.message ?? ""}`);
			break;
		default:
			break;
	}
}

export function applyLiveThinking(frame) {
	if (!frame || typeof frame.text !== "string") return;
	state.liveThought = applyLiveThinkingFrame(state.liveThought, frame);
	if (state.liveThought.text || state.liveThought.active) showThinkingIndicator();
	else hideThinkingIndicator();
}

export function handleThinkingEvent(event) {
	const type = typeof event?.type === "string" ? event.type : "";
	if (type !== "thinking_start" && type !== "thinking_delta" && type !== "thinking_end") return;
	state.liveThought = applyThinkingEvent(state.liveThought, event);
	scheduleThinkingPaint();
}

export function handleDelta(delta) {
	if (delta.type !== "text_delta" && delta.type !== "text_end") return;
	if (!state.streaming) {
		state.streaming = appendBlock("assistant", '<div class="who">pi</div><div class="text live-text"></div>', true);
		placeLiveRow();
	}
	const target = state.streaming.querySelector(".live-text");
	if (!target) return;
	if (delta.type === "text_delta") {
		state.pending ??= "";
		state.pending += delta.delta ?? "";
		scheduleFlush(target);
	} else {
		state.pending = "";
		target.textContent = delta.content ?? target.textContent;
	}
}

export function scheduleFlush(target) {
	if (state.renderQueued) return;
	state.renderQueued = true;
	requestAnimationFrame(() => {
		state.renderQueued = false;
		const text = state.pending ?? "";
		state.pending = "";
		if (!text) return;
		target.textContent += text;
		scheduleScroll();
	});
}
