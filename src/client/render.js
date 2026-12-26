// Pure rendering helpers. No DOM: the browser loads this as a module and
// `node --test` imports the same file, so what the tests cover is what ships.
// Markdown lives in `./markdown.js`, which imports the vendored renderer.

import { parseAgentMessage, resolveAgentSender } from "./agentMessage.js";
import { formatTokens } from "./footer.js";
import { escapeHtml, markdownToHtml } from "./markdown.js";
import { scanRefTags } from "./reftags.js";

export { escapeHtml };

/** History row while the dashboard's `new` action is waiting for Pi. */
export function pendingSessionHtml() {
	return '<div class="block meta starting pending-session">starting session…</div>';
}

/** History row when creating the session failed before any id existed. */
export function pendingErrorHtml(message) {
	return `<div class="block meta error pending-session">could not start session: ${escapeHtml(message)}</div>`;
}

const SGR = /\u001b\[([0-9;]*)m/y;
/** ANSI SGR -> spans. Cursor moves, OSC titles and other CSI are dropped. */
export function ansiToHtml(text) {
	// CR without LF means "overwrite this line" (progress bars): keep the last segment.
	const input = String(text).replace(/[^\n\r]*\r(?!\n)/g, "");
	let html = "";
	let index = 0;
	let state = {};
	let open = false;

	const styleOf = () => {
		const parts = [];
		if (state.fg) parts.push(`color:${state.fg}`);
		if (state.bg) parts.push(`background:${state.bg}`);
		if (state.bold) parts.push("font-weight:700");
		if (state.dim) parts.push("opacity:.65");
		if (state.italic) parts.push("font-style:italic");
		if (state.underline) parts.push("text-decoration:underline");
		if (state.invert) parts.push("filter:invert(1)");
		return parts.join(";");
	};
	const close = () => {
		if (open) html += "</span>";
		open = false;
	};

	while (index < input.length) {
		const char = input[index];
		if (char === "\u001b") {
			SGR.lastIndex = index;
			const sgr = SGR.exec(input);
			if (sgr) {
				close();
				applySgr(state, sgr[1] ?? "");
				index = SGR.lastIndex;
				const style = styleOf();
				if (style) {
					html += `<span style="${style}">`;
					open = true;
				}
				continue;
			}
			const rest = input.slice(index);
			const osc = /^\u001b\][^\u0007]*(?:\u0007|\u001b\\)/.exec(rest);
			if (osc) {
				index += osc[0].length;
				continue;
			}
			const csi = /^\u001b\[[0-9;?]*[ -/]*[@-~]/.exec(rest);
			if (csi) {
				index += csi[0].length;
				continue;
			}
			index += 1;
			continue;
		}
		let end = index;
		while (end < input.length && input[end] !== "\u001b") end += 1;
		html += escapeHtml(input.slice(index, end));
		index = end;
	}
	close();
	return html;
}

const FG = [
	"#f5f5f5",
	"#f7768e",
	"#9ece6a",
	"#e0af68",
	"#7aa2f7",
	"#bb9af7",
	"#7dcfff",
	"#c0caf5",
	"#4e5568",
	"#ff899d",
	"#b9f27c",
	"#ffd08a",
	"#9ab8ff",
	"#d0a9ff",
	"#a4e8ff",
	"#ffffff",
];

function applySgr(state, params) {
	const codes = params.length === 0 ? [0] : params.split(";").map((part) => (part === "" ? 0 : Number(part)));
	for (let index = 0; index < codes.length; index += 1) {
		const code = codes[index];
		if (code === 0)
			state = Object.assign(state, {
				fg: null,
				bg: null,
				bold: false,
				dim: false,
				italic: false,
				underline: false,
				invert: false,
			});
		else if (code === 1) state.bold = true;
		else if (code === 2) state.dim = true;
		else if (code === 3) state.italic = true;
		else if (code === 4) state.underline = true;
		else if (code === 7) state.invert = true;
		else if (code === 22) {
			state.bold = false;
			state.dim = false;
		} else if (code === 23) state.italic = false;
		else if (code === 24) state.underline = false;
		else if (code === 27) state.invert = false;
		else if (code >= 30 && code <= 37) state.fg = FG[code - 30];
		else if (code === 39) state.fg = null;
		else if (code >= 90 && code <= 97) state.fg = FG[code - 90 + 8];
		else if (code >= 40 && code <= 47) state.bg = FG[code - 40];
		else if (code === 49) state.bg = null;
		else if (code >= 100 && code <= 107) state.bg = FG[code - 100 + 8];
		else if (code === 38 || code === 48) {
			const target = code === 38 ? "fg" : "bg";
			const mode = codes[index + 1];
			if (mode === 5) {
				const n = codes[index + 2] ?? 0;
				state[target] = xterm256(n);
				index += 2;
			} else if (mode === 2) {
				state[target] = `rgb(${codes[index + 2] ?? 0},${codes[index + 3] ?? 0},${codes[index + 4] ?? 0})`;
				index += 4;
			}
		}
	}
}

function xterm256(n) {
	if (n < 16) return FG[n];
	if (n >= 232) {
		const level = 8 + (n - 232) * 10;
		return `rgb(${level},${level},${level})`;
	}
	const value = n - 16;
	const r = Math.floor(value / 36);
	const g = Math.floor((value % 36) / 6);
	const b = value % 6;
	const channel = (part) => (part === 0 ? 0 : part * 40 + 55);
	return `rgb(${channel(r)},${channel(g)},${channel(b)})`;
}

/** One-line summary for a tool call header. */
export function summarizeArgs(name, args) {
	if (!args || typeof args !== "object") return "";
	const pick = (key) => (typeof args[key] === "string" ? args[key] : undefined);
	const text = [pick("command"), pick("path"), pick("pattern"), pick("url"), pick("query"), pick("file_path")].find(
		Boolean,
	);
	if (!text) return "";
	return text.replace(/\s+/g, " ").slice(0, 96);
}

const YAML_RESERVED =
	/^(?:true|false|null|~|yes|no|on|off|y|n|[-+]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?|0x[0-9a-fA-F]+|0o[0-7]+|[-+]?\.(?:inf|infinity)|\.(?:nan))$/i;

function yamlPlainSafe(text) {
	if (!text || /^\s|\s$/.test(text) || /[\x00-\x1f\x7f]/.test(text)) return false;
	if (/^[-?:,\][{}#&*!|>'"%@`]/.test(text)) return false;
	if (/: |\s#|:$/.test(text) || /[,\][{}]/.test(text)) return false;
	return !YAML_RESERVED.test(text);
}

function yamlScalar(value) {
	if (value === null || value === undefined) return "null";
	if (typeof value === "string") return yamlPlainSafe(value) ? value : JSON.stringify(value);
	if (typeof value === "number") return JSON.stringify(value);
	if (typeof value === "boolean") return value ? "true" : "false";
	if (typeof value === "bigint") return String(value);
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

function isYamlMapping(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasYamlChildren(value) {
	if (Array.isArray(value)) return value.length > 0;
	if (!isYamlMapping(value)) return false;
	return Object.values(value).some((child) => child !== undefined);
}

function yamlLines(value, indent) {
	const pad = " ".repeat(indent);
	if (Array.isArray(value)) {
		if (value.length === 0) return [`${pad}[]`];
		const lines = [];
		for (const item of value) {
			if (hasYamlChildren(item)) {
				const child = yamlLines(item, indent + 2);
				lines.push(`${pad}- ${child[0].slice(indent + 2)}`);
				lines.push(...child.slice(1));
			} else {
				lines.push(`${pad}- ${yamlScalar(item)}`);
			}
		}
		return lines;
	}
	if (isYamlMapping(value)) {
		const entries = Object.entries(value).filter(([, child]) => child !== undefined);
		if (entries.length === 0) return [`${pad}{}`];
		const lines = [];
		for (const [key, child] of entries) {
			const keyText = yamlPlainSafe(key) ? key : JSON.stringify(key);
			if (hasYamlChildren(child)) {
				lines.push(`${pad}${keyText}:`);
				lines.push(...yamlLines(child, indent + 2));
			} else {
				lines.push(`${pad}${keyText}: ${yamlScalar(child)}`);
			}
		}
		return lines;
	}
	return [`${pad}${yamlScalar(value)}`];
}

/**
 * Complete tool-call arguments for a card body. Bash keeps its command raw so
 * newlines and whitespace survive; every other tool renders YAML. An
 * unknown/null argument bag has no call text to show.
 */
export function toolCallText(name, args) {
	if (args === null || args === undefined) return "";
	const tool = typeof name === "string" ? name.toLowerCase() : "";
	if (tool === "bash" && args && typeof args === "object" && typeof args.command === "string") {
		return args.command;
	}
	if (typeof args === "string") return args;
	try {
		return yamlLines(args, 0).join("\n");
	} catch {
		return String(args);
	}
}

export function textOf(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block) => block && (block.type === "text" || block.type === "thinking"))
		.map((block) => block.text ?? block.thinking ?? "")
		.join("");
}

/** Compact durations without dragging the reader through sub-second noise. */
export function formatDuration(ms) {
	const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return `${minutes}m ${seconds % 60}s`;
}

function formatClock(value) {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/**
 * Local message timestamp: `HH:mm` today, `YYYY-MM-DD HH:mm` on any other day.
 * Missing, non-positive numeric or unparsable values render nothing.
 */
export function formatMessageTime(value, now = Date.now()) {
	if (typeof value === "number") {
		if (!Number.isFinite(value) || value <= 0) return "";
	} else if (typeof value !== "string" || !value.trim()) return "";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	const current = new Date(now);
	if (Number.isNaN(current.getTime())) return "";
	const hh = String(date.getHours()).padStart(2, "0");
	const mm = String(date.getMinutes()).padStart(2, "0");
	const sameDay =
		date.getFullYear() === current.getFullYear() &&
		date.getMonth() === current.getMonth() &&
		date.getDate() === current.getDate();
	if (sameDay) return `${hh}:${mm}`;
	const year = String(date.getFullYear()).padStart(4, "0");
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day} ${hh}:${mm}`;
}

/** `<time>` element for a message timestamp, or empty when there is no valid time. */
export function messageTimeHtml(value, now = Date.now()) {
	const text = formatMessageTime(value, now);
	if (!text) return "";
	const date = new Date(value);
	const datetime = Number.isNaN(date.getTime()) ? "" : ` datetime="${escapeHtml(date.toISOString())}"`;
	return `<time class="msg-time"${datetime}>${escapeHtml(text)}</time>`;
}

/** Message byline; a timestamp sits on the right, before any action buttons. */
export function bylineHtml(contentHtml, timestamp, now = Date.now()) {
	const time = messageTimeHtml(timestamp, now);
	if (!time) return `<div class="who">${contentHtml}</div>`;
	return `<div class="who has-time"><span class="who-text">${contentHtml}</span>${time}</div>`;
}
/** Live status line while Pi is summarizing the context. */
export function compactionStatusText(reason, elapsedMs, hasDraft = false) {
	const phase = typeof reason === "string" && reason ? reason : "manual";
	const draft = hasDraft ? " · draft kept" : "";
	return `compacting context (${phase})… ${formatDuration(elapsedMs)}${draft}`;
}

/**
 * Cancel control label. `abort` is Pi's only compaction verb, so an automatic
 * (threshold/overflow) compaction also stops the running turn; the label has to
 * say that instead of implying the turn survives.
 */
export function compactionCancelLabel(reason) {
	return reason === "manual" ? "cancel" : "cancel compaction and stop turn";
}

/** A manual compaction is idle, so cancelling it has no second effect. */
export function compactionCancelNeedsConfirm(reason) {
	return reason !== "manual";
}

/** One-line boundary label; `meta` is only known for the just-finished compaction. */
export function compactionBoundaryLabel(entry, meta) {
	const parts = ["compacted"];
	if (meta && typeof meta.durationMs === "number") parts.push(formatDuration(meta.durationMs));
	if (typeof entry.tokensBefore === "number") {
		const before = formatTokens(entry.tokensBefore);
		parts.push(
			meta && typeof meta.estimatedTokensAfter === "number"
				? `${before} → ~${formatTokens(meta.estimatedTokensAfter)}`
				: `${before} before`,
		);
	}
	const clock = formatClock(entry.timestamp);
	if (clock) parts.push(clock);
	return parts.join(" · ");
}

/** Snapshot path: a persisted session entry -> html. */
export function renderEntry(entry, context) {
	if (!entry || typeof entry !== "object") return "";
	if (entry.type === "compaction") {
		const meta = context?.compaction?.id === entry.id ? context.compaction : null;
		const summary = ansiToHtml(textOf(entry.summary ?? entry.message ?? ""));
		const label = escapeHtml(compactionBoundaryLabel(entry, meta));
		return `<details class="compact-boundary"><summary>${label}</summary><div class="meta-body">${summary}</div></details>`;
	}
	if (entry.type === "branchSummary") {
		const summary = ansiToHtml(textOf(entry.summary ?? entry.message ?? ""));
		return `<section class="block meta"><div class="meta-head">branch summary</div><div class="meta-body">${summary}</div></section>`;
	}
	if (entry.type !== "message") return "";
	return renderMessage(entry.message, entry.id, {
		...context,
		timestamp: entry.message?.timestamp ?? entry.timestamp,
	});
}

/** The one tool whose image blocks are intentional display, not tool output. */
export const SHOW_IMAGE_TOOL = "show_image_to_user";

/** Snapshot path: a message -> html. */
export function toolCallsOf(content) {
	if (!Array.isArray(content)) return [];
	return content.filter((block) => block && block.type === "toolCall");
}

function imageOf(content) {
	if (!Array.isArray(content)) return null;
	return (
		content.find(
			(block) =>
				block && block.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string",
		) ?? null
	);
}

/** Only `show_image_to_user` results are deliberate displays; `read` stays text. */
export function toolResultImage(toolName, content) {
	if (toolName !== SHOW_IMAGE_TOOL) return null;
	return imageOf(content);
}

/** Hub route for the original file; the browser cannot follow a `file://` link. */
export function sessionFileHref(sessionId, path) {
	if (typeof sessionId !== "string" || !sessionId || typeof path !== "string" || !path) return undefined;
	return `/api/sessions/${encodeURIComponent(sessionId)}/files?path=${encodeURIComponent(path)}`;
}

function fileUrl(path) {
	return path.startsWith("/") ? `file://${encodeURI(path)}` : path;
}

function sizeLabel(bytes) {
	if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "unknown size";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	const mb = bytes / (1024 * 1024);
	return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`;
}

/** Text beside a displayed image: caption, size note and a download link. */
export function showImageTextHtml(details, sessionId) {
	if (!details || typeof details !== "object") return "";
	const path = typeof details.path === "string" ? details.path : "";
	const caption = typeof details.caption === "string" ? details.caption : "";
	const url = fileUrl(path);
	const href = sessionFileHref(sessionId, path) ?? url;
	const label = details.thumbnail ? "download original" : escapeHtml(url);
	const link = url ? `<a class="tool-download" href="${escapeHtml(href)}" download>${label}</a>` : escapeHtml(path);
	const lines = [];
	if (caption) lines.push(escapeHtml(caption));
	if (details.tooLarge) {
		lines.push(`File is ${sizeLabel(details.bytes)}, over the 20 MB limit; showing a link only.`);
	} else if (details.thumbnail) {
		lines.push(`File is ${sizeLabel(details.bytes)}, over the 1 MB limit; showing a thumbnail.`);
	} else if (details.overSourceLimit) {
		lines.push(`File is ${sizeLabel(details.bytes)}, over the 1 MB limit; a thumbnail could not be made.`);
	}
	lines.push(`Download: ${link}`);
	return lines.join("\n");
}

/**
 * Output html plus the one renderable image for a tool result. Kept here so the
 * snapshot, live event and full-entry paths share the same rules.
 */
export function toolResultParts(message, sessionId) {
	const toolName = message?.toolName ?? "tool";
	const image = toolResultImage(toolName, message?.content);
	const details = message?.details;
	const output =
		toolName === SHOW_IMAGE_TOOL && details && typeof details === "object"
			? showImageTextHtml(details, sessionId)
			: ansiToHtml(textOf(message?.content));
	return { output, image };
}

/**
 * Escaped user text with each ref tag replaced by an inert inline placeholder.
 * The tag stays the element's text until `decorateUserRefs` resolves it, so an
 * unresolved tag is literal text even if decoration never runs. Matching on the
 * escaped string is safe: escaping only produces `&...;`, which the strict tag
 * grammar cannot contain.
 */
export function renderUserText(text) {
	const escaped = escapeHtml(text);
	const found = scanRefTags(escaped);
	if (found.length === 0) return escaped;
	let html = "";
	let at = 0;
	for (const match of found) {
		html += escaped.slice(at, match.start);
		const tag = escapeHtml(match.tag);
		html += `<span class="reftag-token" data-reftag="${tag}">${tag}</span>`;
		at = match.end;
	}
	return html + escaped.slice(at);
}

/** Inside a user block: text plus any recorded image thumbnails. */
export function renderUserBody(message, bodyText = textOf(message?.content), emptyHtml = null) {
	const content = message?.content;
	const text = renderUserText(bodyText);
	const images = Array.isArray(content)
		? content.filter(
				(block) =>
					block && block.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string",
			)
		: [];
	const thumbs = images
		.map(
			(block) =>
				`<button type="button" class="msg-image" aria-label="Open attached image"><img src="data:${escapeHtml(block.mimeType)};base64,${block.data}" alt="attached image" loading="lazy" /></button>`,
		)
		.join("");
	const textHtml = text
		? `<div class="text">${text}</div>`
		: images.length === 0
			? (emptyHtml ?? '<div class="text">[image]</div>')
			: "";
	return `${textHtml}${thumbs ? `<div class="msg-images">${thumbs}</div>` : ""}`;
}

/**
 * A user message's class and inner html. Inter-agent messages keep the normal
 * user body, but lose the marker line and gain a sender header. Pure so the
 * live and snapshot paths cannot drift.
 */
export function renderUserContent(message, context = {}) {
	const timestamp = message?.timestamp ?? context.timestamp;
	const now = context.now ?? Date.now();
	const parsed = parseAgentMessage(textOf(message?.content));
	if (!parsed) {
		return {
			agent: false,
			className: "user",
			html: `${bylineHtml("you", timestamp, now)}${renderUserBody(message)}`,
		};
	}
	const sender = resolveAgentSender(parsed.senderId, context.sessions);
	const name = escapeHtml(sender.name);
	const senderId = escapeHtml(sender.senderId);
	const senderHtml = sender.routeId
		? `<button type="button" class="agent-sender" data-sender-id="${senderId}" data-route="${escapeHtml(sender.routeId)}">${name}</button>`
		: `<span class="agent-sender" data-sender-id="${senderId}">${name}</span>`;
	const emptyHtml = '<div class="text agent-empty"></div>';
	return {
		agent: true,
		className: "user agent-message",
		html: `${bylineHtml(`Agent ${senderHtml} sent a message`, timestamp, now)}${renderUserBody(message, parsed.body, emptyHtml)}`,
	};
}

/**
 * Provider failure carried by an assistant message. Pi ends a failed turn with
 * `stopReason: "error"` and an `errorMessage` but no content, so without this
 * the turn paints nothing at all and the UI looks hung. The common shape is
 * `provider API error (400): {"type":…,"message":"…"}`; keep the prefix and
 * lift the nested message so the useful sentence is readable.
 */
export function assistantErrorText(message) {
	if (!message || typeof message !== "object" || message.stopReason !== "error") return "";
	const raw = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
	const split = /^(.*?):\s*(\{[\s\S]*\})$/.exec(raw);
	if (split) {
		try {
			const body = JSON.parse(split[2]);
			const nested = typeof body?.message === "string" ? body.message.trim() : "";
			if (nested) return `${split[1]}: ${nested}`;
		} catch {
			// Not JSON after all: show the raw text.
		}
	}
	return raw || "the request failed";
}

/** Inside of the error block (no `<section>`), for the live transcript path. */
export function assistantErrorBodyHtml(message, options = {}) {
	const text = assistantErrorText(message);
	if (!text) return "";
	const timestamp = message?.timestamp ?? options.timestamp;
	return `${bylineHtml("pi", timestamp, options.now)}<div class="text">${escapeHtml(text)}</div>`;
}

export function assistantErrorHtml(message, options = {}) {
	const body = assistantErrorBodyHtml(message, options);
	return body ? `<section class="block assistant error">${body}</section>` : "";
}

export function renderMessage(message, entryId, context = {}) {
	if (!message || typeof message !== "object") return "";
	const timestamp = message.timestamp ?? context.timestamp;
	const now = context.now ?? Date.now();
	if (message.role === "user") {
		// Fork and copy actions are attached by reftagActions.js; snapshot entries
		// carry their id there, live blocks derive the msg: key instead.
		const content = renderUserContent(message, { ...context, timestamp, now });
		return `<section class="block ${content.className}">${content.html}</section>`;
	}
	if (message.role === "assistant") {
		return (
			renderAssistant(message.content ?? [], true, { timestamp, now }) + assistantErrorHtml(message, { timestamp, now })
		);
	}
	if (message.role === "toolResult") {
		const { output, image } = toolResultParts(message, context.sessionId);
		const error = message.isError ? " error" : "";
		return toolBlock(message.toolName ?? "tool", "", output, error, null, message.toolCallId ?? "", { image });
	}
	if (message.role === "bashExecution") {
		return bashCardHtml(message);
	}
	if (message.role === "custom") {
		return `<section class="block meta"><div class="meta-head">${escapeHtml(message.customType ?? "note")}</div><div class="meta-body">${ansiToHtml(textOf(message.content))}</div></section>`;
	}
	return "";
}

/**
 * One `!`/`!!` card: the command, its streamed output, and the terminal state
 * (exit code, cancelled, truncation, full-output path). `excluded` marks `!!`,
 * whose output Pi keeps in the session but leaves out of the model context.
 * Used live (optimistic card, then the final frame) and from snapshots, so a
 * reload repaints the same card.
 */
/** State for the optimistic bash card shown before the hub answers. */
export function bashStartCard(command, excludeFromContext) {
	return {
		command,
		output: "",
		exitCode: null,
		cancelled: false,
		truncated: false,
		excludeFromContext,
		running: true,
	};
}

export function bashCardHtml(message) {
	const command = message.command ?? "";
	const output = textOf(message.output ?? message.content ?? "");
	const excluded = message.excludeFromContext === true;
	const meta = [];
	if (message.cancelled) meta.push("cancelled");
	else if (typeof message.exitCode === "number") meta.push(`exit ${message.exitCode}`);
	if (message.truncated) meta.push("truncated");
	if (message.fullOutputPath) meta.push(`full output: ${message.fullOutputPath}`);
	if (message.running) meta.push("running…");
	const classes = ["block", "bash"];
	if (excluded) classes.push("excluded");
	if (message.running) classes.push("running");
	if (message.cancelled || (typeof message.exitCode === "number" && message.exitCode !== 0)) classes.push("error");
	if (!output) classes.push("empty");
	const badge = excluded ? '<span class="badge excluded">excluded</span>' : "";
	const abort = message.running
		? '<button type="button" class="bash-abort" aria-label="Abort bash command">abort</button>'
		: "";
	return `<section class="${classes.join(" ")}"><div class="bash-head"><span class="bash-prompt">$</span><span class="bash-cmd">${escapeHtml(command)}</span>${badge}${abort}</div><pre class="bash-out">${escapeHtml(output)}</pre><div class="bash-meta">${escapeHtml(meta.join(" · "))}</div></section>`;
}

/**
 * Only the transient streamed indicator carries this marker. Finalized boxes
 * share the `thinking-indicator` class, so the live painter must never look one
 * up by that class alone: it would move or delete a finished thought.
 */
export const LIVE_THINKING_ATTR = "data-live";

export const LIVE_THINKING_SELECTOR = `.thinking-indicator[${LIVE_THINKING_ATTR}="1"]`;

/** Summary and classes for the one thought disclosure, live and finalized. */
export function thinkingStatus(active = true) {
	return active
		? { summary: "agent is thinking…", className: "block meta thinking-indicator active" }
		: { summary: "thinking", className: "block meta thinking-indicator done" };
}

/** Plain thought text from an assistant message: one stream, blank-line joined. */
export function thoughtTextOf(content) {
	if (!Array.isArray(content)) return "";
	return content
		.filter((block) => block && block.type === "thinking")
		.map((block) => (typeof block.thinking === "string" ? block.thinking : ""))
		.filter((part) => part.length > 0)
		.join("\n\n");
}

/**
 * The thought disclosure shared by the live stream and the finalized box, so a
 * completed trace keeps the line breaks, wrapping and ANSI styling it had while
 * streaming. Returns "" when the thought has no visible text.
 */
export function thinkingBoxHtml(text, options = {}) {
	const thought = typeof text === "string" ? text : "";
	const active = options.active === true;
	const status = thinkingStatus(active);
	const inner = ansiToHtml(thought);
	// ANSI-only and whitespace-only thoughts produce no visible text: no box.
	if (!inner.replace(/<[^>]*>/g, "").trim()) return "";
	const open = options.open === true ? " open" : "";
	const live = options.live === true ? ` ${LIVE_THINKING_ATTR}="1"` : "";
	return `<details class="${status.className}"${live}${open}><summary>${status.summary}</summary><div class="think-live">${inner}</div></details>`;
}

export function renderAssistant(content, includeTools = true, options = {}) {
	const thought = thinkingBoxHtml(thoughtTextOf(content), { open: options.openThinking === true });
	const body = renderAssistantBody(content, includeTools);
	const answer = body
		? `<section class="block assistant">${bylineHtml("pi", options.timestamp, options.now)}${body}</section>`
		: "";
	return `${thought}${answer}`;
}

/** Just the inside of an assistant block (no wrapper, no "pi" label). */
export function renderAssistantBody(content, includeTools = true) {
	let html = "";
	const text = [];
	const tools = [];
	for (const block of content) {
		if (!block) continue;
		if (block.type === "text") text.push(block.text ?? "");
		else if (block.type === "toolCall") tools.push(block);
	}
	const body = markdownToHtml(text.join(""));
	if (body.trim()) html += `<div class="text">${body}</div>`;
	if (includeTools) {
		for (const call of tools)
			html += toolBlock(call.name, summarizeArgs(call.name, call.arguments), "", "", null, call.id ?? "");
	}
	return html;
}

export function toolBlock(name, summary, output, extraClass, durationMs, callId, options = {}) {
	const head = `<span class="tool-name">${escapeHtml(name)}</span>${summary ? ` <span class="tool-arg">${escapeHtml(summary)}</span>` : ""}`;
	const timing = typeof durationMs === "number" ? `<span class="tool-time">${durationMs}ms</span>` : "";
	const attrs = `data-call="${escapeHtml(callId ?? "")}" data-name="${escapeHtml(name)}"${summary ? ` data-arg="${escapeHtml(summary)}"` : ""}`;
	const image = options.image;
	if (image) {
		// Visible while the text stays folded: the image is the point of the call.
		const thumb = `<button type="button" class="msg-image tool-image" aria-label="Open image shown by the agent"><img src="data:${escapeHtml(image.mimeType)};base64,${image.data}" alt="image shown by the agent" /></button>`;
		const text = output
			? `<details class="tool-text"><summary><span class="tool-text-label">output</span></summary><pre class="tool-out">${output}</pre></details>`
			: "";
		return `<section class="tool image-card${extraClass ?? ""}" ${attrs}><div class="tool-head">${head}${timing}</div><div class="msg-images tool-images">${thumb}</div>${text}</section>`;
	}
	const callText = toolCallText(name, options.args);
	const empty = output || callText ? "" : " empty";
	const openAttr = options.open === true ? " open" : "";
	if (options.sections === true) {
		const callSection = callText
			? `<section class="tool-section"><div class="tool-section-label">call</div><pre class="tool-in">${escapeHtml(callText)}</pre></section>`
			: "";
		const outputSection = `<section class="tool-section"><div class="tool-section-label">output</div><pre class="tool-out">${output}</pre></section>`;
		return `<details class="tool${extraClass ?? ""}${empty}" ${attrs}${openAttr}><summary>${head}${timing}</summary><div class="tool-body">${callSection}${outputSection}</div></details>`;
	}
	return `<details class="tool${extraClass ?? ""}${empty}" ${attrs}${openAttr}><summary>${head}${timing}</summary><pre class="tool-out">${output}</pre></details>`;
}

export function relativeTime(ms) {
	if (!ms) return "";
	const delta = Date.now() - ms;
	if (delta < 60_000) return "now";
	const minutes = Math.floor(delta / 60_000);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
}

/** Human-readable summary shape for the single-button activity affordance. */
export function activitySummaryText(items, options = {}) {
	const counts = { thinking: 0, tool: 0, bash: 0 };
	for (const item of Array.isArray(items) ? items : []) {
		if (item?.kind in counts) counts[item.kind] += 1;
	}
	const live = options.live === true || options.working === true;
	if (live) {
		const parts = [];
		if (counts.tool > 0) parts.push(counts.tool === 1 ? "made 1 tool call" : `made ${counts.tool} tool calls`);
		if (counts.bash > 0) parts.push(counts.bash === 1 ? "bash" : `${counts.bash} bash`);
		return parts.length > 0 ? `agent is working · ${parts.join(" · ")}` : "agent is working";
	}
	if (counts.tool > 0) return counts.tool === 1 ? "made with 1 tool call" : `made with ${counts.tool} tool calls`;
	return counts.thinking > 0 || counts.bash > 0 ? "activity" : "";
}

function truncateTitle(text, limit = 120) {
	const value = String(text ?? "")
		.replace(/\s+/g, " ")
		.trim();
	if (value.length <= limit) return value;
	return `${value.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

function chipOfItem(item) {
	if (item.kind === "thinking") {
		const active = item.active === true;
		const snippet = truncateTitle(item.text, 80);
		return {
			kind: "thinking",
			label: active ? "thinking…" : "thinking",
			title: snippet ? `thinking: ${snippet}` : "thinking",
			active,
			error: false,
		};
	}
	if (item.kind === "tool") {
		const running = item.running === true || (item.resultMessage == null && item.resultEntryId == null);
		const error = item.error === true;
		const name = item.name || item.toolName || "tool";
		const status = error ? "error" : running ? "running" : "done";
		const bits = [name];
		if (item.summary) bits.push(item.summary);
		bits.push(status);
		if (typeof item.durationMs === "number") bits.push(`${item.durationMs}ms`);
		const duration = typeof item.durationMs === "number" ? ` ${formatDuration(item.durationMs)}` : "";
		return {
			kind: "tool",
			label: running ? `${name}…` : error ? `${name} !` : `${name}${duration}`,
			title: bits.join(" · "),
			active: running,
			error,
		};
	}
	const message = item.message ?? {};
	const command = message.command ?? "";
	const running = message.running === true;
	const error =
		message.cancelled === true ||
		(typeof message.error === "string" && message.error.length > 0) ||
		(typeof message.exitCode === "number" && message.exitCode !== 0);
	const status = message.error
		? `failed: ${message.error}`
		: message.cancelled
			? "cancelled"
			: running
				? "running"
				: typeof message.exitCode === "number"
					? `exit ${message.exitCode}`
					: "done";
	const label = running ? "$ bash…" : error ? "$ bash !" : "$ bash";
	return {
		kind: "bash",
		label,
		title: truncateTitle(`bash: ${command} · ${status}`),
		active: running,
		error,
	};
}

/** Inner buttons of an activity affordance row: icon chips or one summary button. */
export function activityRowInnerHtml(ownerKey, items, options = {}) {
	const mode = options.mode === "summary" ? "summary" : "icons";
	const key = escapeHtml(ownerKey ?? "");
	const list = Array.isArray(items) ? items : [];
	const selected = options.selected === true;
	const live = options.live === true;
	const working = options.working === true;
	if (mode === "summary") {
		const text = activitySummaryText(list, { live, working });
		if (!text) return "";
		return `<button type="button" class="activity-summary" data-activity-owner="${key}" aria-label="${escapeHtml(text)}" aria-pressed="${selected}">${escapeHtml(text)}</button>`;
	}
	if (list.length === 0) {
		if (!live && !working) return "";
		return `<button type="button" class="activity-chip working active" data-activity-owner="${key}" aria-label="agent is working" aria-pressed="${selected}">working…</button>`;
	}
	return list
		.map((item) => {
			const chip = chipOfItem(item);
			const itemId = escapeHtml(item.id ?? "");
			const classes = ["activity-chip", chip.kind];
			if (chip.active) classes.push("active");
			if (chip.error) classes.push("error");
			return `<button type="button" class="${classes.join(" ")}" data-activity-owner="${key}" data-activity-item="${itemId}" aria-label="${escapeHtml(chip.title)}" title="${escapeHtml(chip.title)}" aria-pressed="${selected}">${escapeHtml(chip.label)}</button>`;
		})
		.join("");
}

/** Wrench-count affordance for one owner (tool calls, not thinking/bash). */
export function activityWrenchButtonHtml(ownerKey, items, options = {}) {
	const key = escapeHtml(ownerKey ?? "");
	const count = (Array.isArray(items) ? items : []).filter((item) => item?.kind === "tool").length;
	const label = count === 1 ? "1 tool call" : `${count} tool calls`;
	const selected = options.selected === true;
	const classes = ["activity-wrench"];
	if (selected) classes.push("selected");
	return `<button type="button" class="${classes.join(" ")}" data-activity-owner="${key}" aria-label="Activity: ${escapeHtml(label)}" title="${escapeHtml(label)}" aria-pressed="${selected}">🔧 ${count}</button>`;
}

/** Standalone trailing-activity wrench when no visible message owns the activity. */
export function activityTrailingHtml(ownerKey, items, options = {}) {
	const button = activityWrenchButtonHtml(ownerKey, items, options);
	if (!button) return "";
	return `<div class="activity-trailing" data-activity-owner="${escapeHtml(ownerKey ?? "")}">${button}</div>`;
}

/** Full activity row wrapper with stable owner/anchor attributes. */
export function activityRowHtml(ownerKey, items, options = {}) {
	const inner = activityRowInnerHtml(ownerKey, items, options);
	if (!inner) return "";
	const classes = ["activity-row"];
	if (options.selected === true) classes.push("selected");
	if (options.live === true) classes.push("live-temp");
	if (options.working === true) classes.push("working");
	if (options.trailing === true) classes.push("trailing");
	const key = escapeHtml(ownerKey ?? "");
	const anchor = options.anchor ? ` data-activity-anchor="${escapeHtml(options.anchor)}"` : "";
	const card = options.card ? ` data-activity-card="${escapeHtml(options.card)}"` : "";
	const live = options.live === true ? ' data-activity-live="1"' : "";
	return `<div class="${classes.join(" ")}" data-activity-owner="${key}"${anchor}${card}${live}>${inner}</div>`;
}

/**
 * One drawer log entry reusing the transcript collapsible components. Every
 * entry carries its stable activity item id and an optional `load full` button
 * for truncated snapshot entries.
 */
export function activityItemHtml(item, options = {}) {
	if (!item || typeof item !== "object") return "";
	const itemId = escapeHtml(item.id ?? "");
	const open = options.open === true;
	const truncated = item.resultTruncated === true || (item.truncated === true && !item.resultEntryId);
	const entryId = item.resultTruncated === true ? item.resultEntryId : (item.resultEntryId ?? item.entryId);
	const loadFull =
		truncated && entryId
			? `<button type="button" class="load-full activity-load-full" data-entry="${escapeHtml(entryId)}">load full</button>`
			: "";
	if (item.kind === "thinking") {
		const box = thinkingBoxHtml(item.text ?? "", { active: item.active === true, open });
		if (!box) return "";
		return `<div class="activity-entry thinking-entry" data-activity-item="${itemId}">${box}${loadFull}</div>`;
	}
	if (item.kind === "tool") {
		const running = item.running === true || (item.resultMessage == null && item.resultEntryId == null);
		const output =
			item.resultMessage != null || item.output
				? (item.output ?? "")
				: item.partialOutput
					? escapeHtml(item.partialOutput)
					: "";
		const card = toolBlock(
			item.name || item.toolName || "tool",
			item.summary || "",
			output,
			item.error === true ? " error" : "",
			typeof item.durationMs === "number" ? item.durationMs : null,
			item.callId ?? "",
			{ open, running, args: item.arguments, sections: true },
		);
		return `<div class="activity-entry tool-entry${running ? " running" : ""}" data-activity-item="${itemId}">${card}${loadFull}</div>`;
	}
	if (item.kind === "bash") {
		const message = item.message ?? {};
		const meta = message.error
			? `failed: ${message.error}`
			: message.cancelled
				? "cancelled"
				: message.running
					? "running…"
					: typeof message.exitCode === "number"
						? `exit ${message.exitCode}`
						: "done";
		const summary = `bash · ${meta}`;
		return `<div class="activity-entry bash-entry" data-activity-item="${itemId}"><details class="bash-disclosure"${open ? " open" : ""}><summary>${escapeHtml(summary)}</summary>${bashCardHtml(message)}</details>${loadFull}</div>`;
	}
	return "";
}
