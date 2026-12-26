// Pure activity grouping and visibility model. No DOM: the transcript modules
// use it to decide what stays in main chat and which human-readable message
// owns each elided thinking/tool/bash item, and `node --test` imports it.
import {
	SHOW_IMAGE_TOOL,
	assistantErrorText,
	renderAssistantBody,
	summarizeArgs,
	textOf,
	thinkingBoxHtml,
	toolCallsOf,
	toolResultParts,
} from "./render.js";

/** The one tool whose result stays visible in main chat. Unknown/future tools elide. */
export const VISIBLE_TOOLS = Object.freeze([SHOW_IMAGE_TOOL]);

/** Visible-tool policy seam: future tools stay elided unless added here. */
export function isVisibleTool(name) {
	return typeof name === "string" && VISIBLE_TOOLS.includes(name);
}

function itemId(prefix, entryId, suffix) {
	return `${prefix}:${entryId}:${suffix}`;
}

function toolItemId(entryId, call, index) {
	return typeof call?.id === "string" && call.id ? `tool:${call.id}` : itemId("tool", entryId, String(index));
}

function thinkingItem(entry, block, index) {
	const text = typeof block?.thinking === "string" ? block.thinking : "";
	if (!thinkingBoxHtml(text)) return null;
	return {
		id: itemId("thinking", entry.id, String(index)),
		kind: "thinking",
		entryId: entry.id,
		text,
		truncated: entry.truncated === true,
	};
}

function callsFromEntries(entries) {
	const calls = new Map();
	for (const entry of entries) {
		if (entry?.type === "message" && entry.message?.role === "assistant") {
			for (const call of toolCallsOf(entry.message.content)) {
				if (typeof call.id === "string" && call.id && !calls.has(call.id)) {
					calls.set(call.id, { call, entryId: entry.id });
				}
			}
		}
	}
	return calls;
}

function newToolItem(entryId, call, index, name = call?.name, truncated = false) {
	const toolName = typeof name === "string" && name ? name : "tool";
	return {
		id: toolItemId(entryId, call, index),
		kind: "tool",
		entryId,
		resultEntryId: null,
		callId: typeof call?.id === "string" ? call.id : "",
		name: toolName,
		arguments: call?.arguments ?? null,
		summary: summarizeArgs(toolName, call?.arguments),
		output: "",
		partialOutput: "",
		resultMessage: null,
		error: false,
		durationMs: null,
		running: false,
		truncated: truncated === true,
		resultTruncated: false,
	};
}

function mergeToolResult(item, entry, message, sessionId) {
	const toolName = message.toolName ?? item.name ?? "tool";
	const resultMessage = {
		toolName,
		content: message.content,
		details: message.details,
		isError: message.isError === true,
		toolCallId: message.toolCallId ?? item.callId,
	};
	const { output } = toolResultParts(resultMessage, sessionId);
	item.name = toolName;
	item.resultEntryId = entry.id;
	item.resultMessage = resultMessage;
	item.output = output;
	item.partialOutput = "";
	item.error = message.isError === true;
	item.resultTruncated = entry?.truncated === true;
	return item;
}

function hasAnswer(message) {
	return renderAssistantBody(Array.isArray(message?.content) ? message.content : [], false) !== "";
}

function trailingItemToken(item) {
	const id = typeof item?.id === "string" ? item.id : "";
	return id.startsWith("live:") ? id.slice(5) : id;
}

/**
 * Stable owner key for a trailing activity span. A span closed by a user
 * message uses that message's timestamp so the live boundary and the persisted
 * snapshot boundary produce the same key; otherwise it falls back to the last
 * item's id (with the live namespace prefix stripped).
 */
export function trailingOwnerKey({ timestamp, item } = {}) {
	if (typeof timestamp === "number") return `trailing-before:${timestamp}`;
	const token = trailingItemToken(item);
	return `trailing:${token || "end"}`;
}

function flushTrailing(owners, ownerByKey, pending, options = {}) {
	if (pending.length === 0) return null;
	const last = pending.at(-1);
	const owner = {
		key: trailingOwnerKey({ timestamp: options.timestamp, item: last }),
		kind: options.kind ?? "trailing",
		entryId: null,
		items: pending,
		trailing: true,
	};
	owners.push(owner);
	ownerByKey.set(owner.key, owner);
	return owner;
}

/**
 * Group snapshot entries into ordered human-readable owners and elided items.
 * Owners are the visible boundaries (assistant answer/error, visible tool
 * result) plus trailing owners for activity with no later boundary. User,
 * compaction, branch summary and custom entries never own activity.
 */
export function groupEntries(entries, options = {}) {
	const list = Array.isArray(entries) ? entries : [];
	const sessionId = options.sessionId;
	const owners = [];
	const ownerByKey = new Map();
	const calls = callsFromEntries(list);
	const toolIndex = new Map();
	let pending = [];

	const addPending = (item) => {
		pending.push(item);
		if (item.kind === "tool" && item.callId) toolIndex.set(item.callId, item);
		return item;
	};

	const removeToolItem = (callId) => {
		if (!callId) return;
		const item = toolIndex.get(callId);
		if (!item) return;
		toolIndex.delete(callId);
		pending = pending.filter((candidate) => candidate !== item);
		for (const owner of owners) owner.items = owner.items.filter((candidate) => candidate !== item);
	};

	const addOwner = (key, kind, entryId, items) => {
		const owner = { key, kind, entryId, items };
		owners.push(owner);
		ownerByKey.set(key, owner);
		return owner;
	};

	for (const entry of list) {
		if (!entry || typeof entry !== "object") continue;
		if (entry.type === "message") {
			const message = entry.message;
			if (!message || typeof message !== "object") continue;
			if (message.role === "user") {
				// A user message closes the previous span: any unowned activity keeps
				// a trailing owner row before it, and no activity row of its own.
				flushTrailing(owners, ownerByKey, pending, {
					timestamp: typeof message.timestamp === "number" ? message.timestamp : undefined,
				});
				pending = [];
				continue;
			}
			if (message.role === "assistant") {
				const content = Array.isArray(message.content) ? message.content : [];
				let thinkingIndex = 0;
				for (const block of content) {
					if (block?.type !== "thinking") continue;
					const item = thinkingItem(entry, block, thinkingIndex);
					thinkingIndex += 1;
					if (item) addPending(item);
				}
				const answer = hasAnswer(message) || assistantErrorText(message) !== "";
				if (answer) {
					addOwner(`entry:${entry.id}`, "assistant", entry.id, pending);
					pending = [];
				}
				const callList = toolCallsOf(content);
				callList.forEach((call, index) => {
					const item = newToolItem(entry.id, call, index, call?.name, entry.truncated === true);
					addPending(item);
				});
				continue;
			}
			if (message.role === "toolResult") {
				const callId = typeof message.toolCallId === "string" ? message.toolCallId : "";
				const known = calls.get(callId);
				const existing = callId ? toolIndex.get(callId) : undefined;
				const toolName = message.toolName ?? known?.call?.name ?? existing?.name ?? "tool";
				if (isVisibleTool(toolName)) {
					removeToolItem(callId);
					addOwner(`entry:${entry.id}`, "tool", entry.id, pending);
					pending = [];
					continue;
				}
				if (existing) {
					mergeToolResult(existing, entry, message, sessionId);
					continue;
				}
				const call = known?.call ?? { id: callId, name: toolName, arguments: null };
				const item = newToolItem(
					known?.entryId ?? entry.id,
					call,
					0,
					toolName,
					known ? false : entry.truncated === true,
				);
				mergeToolResult(item, entry, message, sessionId);
				addPending(item);
				continue;
			}
			if (message.role === "bashExecution") {
				addPending({
					id: itemId("bash", entry.id, "0"),
					kind: "bash",
					entryId: entry.id,
					message,
					truncated: entry.truncated === true,
				});
				continue;
			}
			// Custom notes stay visible and never split or own activity.
			continue;
		}
		// Compaction boundaries and branch summaries stay inline, not activity owners.
	}
	flushTrailing(owners, ownerByKey, pending);

	const byEntry = new Map();
	const register = (entryId, owner, item) => {
		if (typeof entryId !== "string" || !entryId) return;
		const listForEntry = byEntry.get(entryId) ?? [];
		listForEntry.push({ ownerKey: owner.key, itemId: item.id, kind: item.kind, item });
		byEntry.set(entryId, listForEntry);
	};
	for (const owner of owners) {
		for (const item of owner.items) {
			register(item.entryId, owner, item);
			if (item.resultEntryId && item.resultEntryId !== item.entryId) {
				register(item.resultEntryId, owner, item);
			}
		}
	}
	return { owners, ownerByKey, byEntry };
}

// ---------------------------------------------------------------- live helpers

export const LIVE_OWNER_KEY = "live";

export function createLiveActivity() {
	return { key: LIVE_OWNER_KEY, kind: "live", entryId: null, items: [] };
}

/**
 * Remove the snapshot's final trailing owner so a busy session can seed it into
 * the live row without duplicating its historical wrench. Earlier trailing
 * owners stay in the model; search hits for the detached items route to live.
 */
export function splitFinalTrailingOwner(model) {
	const owners = Array.isArray(model?.owners) ? model.owners : [];
	const last = owners.at(-1);
	if (!last || last.trailing !== true || !Array.isArray(last.items) || last.items.length === 0) {
		return { model, items: null };
	}
	const remaining = owners.slice(0, -1);
	const ownerByKey = new Map(model.ownerByKey ?? []);
	ownerByKey.delete(last.key);
	const byEntry = new Map();
	for (const [entryId, refs] of model.byEntry ?? []) {
		byEntry.set(
			entryId,
			(Array.isArray(refs) ? refs : []).map((ref) =>
				ref?.ownerKey === last.key ? { ...ref, ownerKey: LIVE_OWNER_KEY } : ref,
			),
		);
	}
	return {
		model: { owners: remaining, ownerByKey, byEntry },
		items: last.items,
	};
}

function replaceItem(items, next) {
	const index = items.findIndex((item) => item.id === next.id);
	if (index < 0) return [...items, next];
	return items.map((item, at) => (at === index ? next : item));
}

/** Append/update the current live thought item (one per phase/message). */
export function applyLiveThought(activity, { text = "", active = false, phase = 1 } = {}) {
	const live = activity ?? createLiveActivity();
	const id = `live:thinking:${phase}`;
	const existing = live.items.find((item) => item.id === id);
	if (!text) {
		if (!existing) return live;
		if (existing.active === active) return live;
		return { ...live, items: replaceItem(live.items, { ...existing, active }) };
	}
	const item = { id, kind: "thinking", entryId: null, text, active, live: true };
	return { ...live, items: replaceItem(live.items, item) };
}

export function liveToolStart(activity, { toolCallId = "", toolName = "tool", args = null, summary } = {}) {
	const live = activity ?? createLiveActivity();
	// Visible tools render their own card in main chat; they are not elided items.
	if (isVisibleTool(toolName)) return live;
	const id = `live:tool:${toolCallId || live.items.length}`;
	const existing = live.items.find(
		(item) => item.kind === "tool" && (item.id === id || (toolCallId !== "" && item.callId === toolCallId)),
	);
	if (existing) {
		return {
			...live,
			items: replaceItem(live.items, {
				...existing,
				name: toolName || existing.name,
				arguments: args ?? existing.arguments,
				summary: summary ?? summarizeArgs(toolName, args ?? existing.arguments),
				running: true,
			}),
		};
	}
	const item = {
		id,
		kind: "tool",
		entryId: null,
		resultEntryId: null,
		callId: toolCallId,
		name: toolName || "tool",
		arguments: args ?? null,
		summary: summary ?? summarizeArgs(toolName, args),
		output: "",
		partialOutput: "",
		resultMessage: null,
		error: false,
		durationMs: null,
		running: true,
		live: true,
	};
	return { ...live, items: [...live.items, item] };
}

export function liveToolUpdate(activity, { toolCallId = "", partialResult } = {}) {
	const live = activity ?? createLiveActivity();
	if (!toolCallId) return live;
	const item = live.items.find((candidate) => candidate.kind === "tool" && candidate.callId === toolCallId);
	if (!item) return live;
	const partialOutput = textOf(partialResult?.content ?? partialResult ?? "");
	return { ...live, items: replaceItem(live.items, { ...item, partialOutput, running: true }) };
}

export function liveToolEnd(
	activity,
	{
		toolCallId = "",
		toolName = "tool",
		result = {},
		isError = false,
		durationMs = null,
		resultEntryId = null,
		sessionId,
	} = {},
) {
	const live = activity ?? createLiveActivity();
	const id = `live:tool:${toolCallId || live.items.length}`;
	const existing = live.items.find(
		(item) => item.id === id || (toolCallId && item.kind === "tool" && item.callId === toolCallId),
	);
	const base = existing ?? {
		id,
		kind: "tool",
		entryId: null,
		resultEntryId: null,
		callId: toolCallId,
		name: toolName || "tool",
		arguments: null,
		summary: "",
		output: "",
		partialOutput: "",
		resultMessage: null,
		error: false,
		durationMs: null,
		running: true,
		live: true,
	};
	const message = {
		toolName: toolName || base.name || "tool",
		content: result?.content,
		details: result?.details,
		isError: isError === true,
		toolCallId,
	};
	const { output } = toolResultParts(message, sessionId);
	return {
		...live,
		items: replaceItem(live.items, {
			...base,
			name: message.toolName,
			resultEntryId,
			resultMessage: message,
			output,
			partialOutput: "",
			error: isError === true,
			durationMs,
			running: false,
		}),
	};
}

/**
 * A visible tool result boundary owns the activity before it, then resets the
 * live owner so activity after the visible card gets a new temp row.
 */
export function liveVisibleToolResult(activity, { toolCallId = "", resultEntryId = null } = {}) {
	const live = activity ?? createLiveActivity();
	const items = live.items.filter((item) => !(item.kind === "tool" && item.callId && item.callId === toolCallId));
	const owner = {
		key: resultEntryId ? `entry:${resultEntryId}` : `live:visible:${toolCallId || "tool"}`,
		kind: "tool",
		entryId: resultEntryId,
		items,
		live: true,
	};
	return { finished: owner, live: createLiveActivity() };
}

export function liveBash(activity, { bashId = "", entryId = null, message = {} } = {}) {
	const live = activity ?? createLiveActivity();
	const id = `live:bash:${bashId || entryId || live.items.length}`;
	const existing = live.items.find((item) => item.id === id);
	const item = {
		id,
		kind: "bash",
		entryId: entryId ?? existing?.entryId ?? null,
		bashId,
		message,
		live: true,
	};
	return { ...live, items: replaceItem(live.items, item) };
}

// -------------------------------------------------------------- affordance mode

export const ACTIVITY_MODE_KEY = "pixip.activityAffordance";

export function parseActivityMode(value) {
	return value === "summary" ? "summary" : "icons";
}

export function activityCounts(items) {
	const counts = { thinking: 0, tool: 0, bash: 0 };
	for (const item of Array.isArray(items) ? items : []) {
		if (item?.kind in counts) counts[item.kind] += 1;
	}
	return counts;
}

export function activitySummaryParts(items) {
	const { tool, bash } = activityCounts(items);
	const parts = [];
	if (tool > 0) parts.push(tool === 1 ? "made with 1 tool call" : `made with ${tool} tool calls`);
	if (bash > 0) parts.push(bash === 1 ? "bash" : `${bash} bash`);
	return parts;
}

/** Freeze the current live items into an owned (or trailing) activity owner. */
export function liveOwnerFrom(activity, { key, kind = "assistant", entryId = null, trailing = false, timestamp } = {}) {
	const owner = {
		key,
		kind,
		entryId,
		items: [...(activity?.items ?? [])],
		live: true,
	};
	if (trailing) owner.trailing = true;
	if (timestamp !== undefined) owner.timestamp = timestamp;
	return owner;
}

// ---------------------------------------------------------- search jump routing

const ELIDED_FIELD_KINDS = Object.freeze({
	thinking: "thinking",
	"tool-call": "tool",
	"tool-result": "tool",
	bash: "bash",
});

function elidedKindsOf(result) {
	const fields = Array.isArray(result?.fields) ? result.fields : [];
	const kinds = [];
	for (const field of fields) {
		const kind = ELIDED_FIELD_KINDS[field];
		if (kind && !kinds.includes(kind)) kinds.push(kind);
	}
	return kinds;
}

/** True when a search hit includes elided thinking, tool or bash content. */
export function hasElidedSearchFields(result) {
	return elidedKindsOf(result).length > 0;
}

function collectSearchStrings(value, out, depth = 0) {
	if (depth > 6 || out.length > 200) return;
	if (typeof value === "string") {
		if (value) out.push(value);
		return;
	}
	if (typeof value === "number" || typeof value === "boolean") {
		out.push(String(value));
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) collectSearchStrings(item, out, depth + 1);
		return;
	}
	if (value && typeof value === "object") {
		for (const item of Object.values(value)) collectSearchStrings(item, out, depth + 1);
	}
}

function searchTextOfItem(item) {
	if (!item || typeof item !== "object") return "";
	if (item.kind === "thinking") return item.text ?? "";
	if (item.kind === "tool") {
		const parts = [item.name ?? ""];
		const args = [];
		collectSearchStrings(item.arguments, args);
		parts.push(...args);
		if (item.resultMessage?.content !== undefined) parts.push(textOf(item.resultMessage.content));
		if (item.partialOutput) parts.push(item.partialOutput);
		return parts.filter(Boolean).join("\n");
	}
	if (item.kind === "bash") {
		const message = item.message ?? {};
		return [message.command ?? "", textOf(message.output ?? message.content ?? "")].filter(Boolean).join("\n");
	}
	return "";
}

function normalizedSearchText(value) {
	return String(value ?? "")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();
}

function snippetCore(text) {
	return normalizedSearchText(String(text ?? "").replace(/^…|…$/g, ""));
}

/**
 * Resolve a server search result to an elided activity owner/item. Returns null
 * when the hit is not elided or the owning entry is outside the loaded window.
 */
export function resolveActivityItem(model, result) {
	const id = typeof result?.id === "string" ? result.id : "";
	if (!id || !model?.byEntry) return null;
	const refs = model.byEntry.get(id);
	if (!Array.isArray(refs) || refs.length === 0) return null;
	const kinds = elidedKindsOf(result);
	if (kinds.length === 0) return null;
	const snippets = (Array.isArray(result.snippets) ? result.snippets : [])
		.map((snippet) => snippetCore(snippet?.text))
		.filter(Boolean);
	for (const kind of kinds) {
		const candidates = refs.filter((ref) => ref.kind === kind);
		if (candidates.length === 0) continue;
		if (candidates.length === 1) return candidates[0];
		const matched = candidates.find((candidate) => {
			const haystack = normalizedSearchText(searchTextOfItem(candidate.item));
			return snippets.some((snippet) => {
				if (haystack.includes(snippet)) return true;
				return snippet.split(" ").some((token) => token.length >= 3 && haystack.includes(token));
			});
		});
		return matched ?? candidates[0];
	}
	return null;
}

/**
 * Whether a snapshot window paints anything in main chat besides elided
 * activity. Used to detect a tail window swallowed by a long active turn.
 */
export function hasVisibleTranscriptEntries(entries) {
	const list = Array.isArray(entries) ? entries : [];
	const calls = callsFromEntries(list);
	for (const entry of list) {
		if (!entry || typeof entry !== "object") continue;
		if (entry.type === "compaction" || entry.type === "branchSummary") return true;
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (!message || typeof message !== "object") continue;
		if (message.role === "assistant") {
			if (renderAssistantBody(message.content ?? [], false) || assistantErrorText(message) !== "") return true;
			continue;
		}
		if (message.role === "toolResult") {
			const known = message.toolCallId ? calls.get(message.toolCallId) : null;
			if (isVisibleTool(message.toolName ?? known?.call?.name ?? "tool")) return true;
			continue;
		}
		if (message.role === "bashExecution") continue;
		if (message.role === "user" || message.role === "custom") return true;
	}
	return false;
}
