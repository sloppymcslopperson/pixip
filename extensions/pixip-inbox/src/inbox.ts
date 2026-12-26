/**
 * Thin client for the pixip inbox endpoints. The extension never guesses an
 * address and never reads or writes inbox.json directly: the hub owns the file,
 * and PIXIP_DAEMON_URL/PIXIP_INBOX_TOKEN are injected by the hub into its
 * children. Offline resolution (no daemon) is the `pixip ref` CLI's job.
 */
import { parseRefTag, type InboxRef } from "../../../src/reftags.ts";

export const INBOX_TOOL = "inbox";
export const INBOX_ACTIONS = ["send", "report", "list", "read"] as const;
export type InboxAction = (typeof INBOX_ACTIONS)[number];
/** Legacy individual tool names; kept exported for callers that still reference them. */
export const INBOX_SEND_TOOL = "inbox_send";
export const REPORT_TOOL = "inbox_report";
export const INBOX_PURPOSES = ["attention-needed", "deliverable", "reports", "extra-info", "no-rush"] as const;
export type InboxPurpose = (typeof INBOX_PURPOSES)[number];
export const REPORT_ACTIONS = ["new", "write", "add_asset", "remove_asset", "show"] as const;
export type ReportAction = (typeof REPORT_ACTIONS)[number];
export const INBOX_LIST_FILTERS = ["all", "unread", "read"] as const;
export type InboxListFilter = (typeof INBOX_LIST_FILTERS)[number];
/** Same 4 KB cap as the offline `pixip ref` resolver. */
export const INBOX_REF_TEXT_CHARS = 4096;

export interface InboxSendInput {
	subject: string;
	body: string;
	purpose: InboxPurpose;
	reportName?: string;
}

export interface InboxReportInput {
	action?: string;
	name?: string;
	html?: string;
	existingHtml?: string;
	path?: string;
	filename?: string;
	asset?: string;
}

export interface ReportToolInput extends Omit<InboxReportInput, "action"> {
	reportAction?: string;
}

export interface InboxListInput {
	filter?: InboxListFilter;
	archived?: boolean;
	purpose?: InboxPurpose;
}

export interface InboxReadInput {
	ref: string;
	markRead?: boolean;
}

export const INBOX_HELP = `inbox: durable messages and HTML reports for the pixip dashboard inbox.

Actions:
  send    Leave a message for the user. Arguments: subject, body, purpose, reportName?
          purpose is attention-needed, deliverable, reports, extra-info or no-rush.
  report  Create and edit an HTML report attached to an inbox message.
          Arguments: reportAction (new, write, add_asset, remove_asset, show), name,
          html?, existingHtml?, path?, filename?, asset?. Call action "report" with no
          reportAction for the report help.
  list    List inbox message summaries (read-only; marks nothing read).
          Arguments: filter? (all, unread, read), archived? (boolean), purpose?.
  read    Read one inbox message, including by [pixip-ref=inbox/<id>] tag or bare id.
          Arguments: ref (full tag, bare id, or unique id prefix), markRead? (boolean, default false).

Use the inbox for something the user should see outside ordinary session conversation. Do not use it
instead of a blocking questionnaire: if you need the answer to continue the current turn, ask in-turn and
keep the session waiting.`;

export const REPORT_HELP = `inbox action "report": manage an HTML report for the pixip inbox.

Actions (reportAction):
  new          Create a report directory. Arguments: name.
  write        Validate and replace index.html. Arguments: name, html, existingHtml?
               existingHtml is required when the report already has HTML and must be the exact current text.
  add_asset    Copy a local file into the report (top level). Arguments: name, path, filename?
               Returns the filename to reference from HTML/CSS. Images/CSS/fonts/SVG only, 1 MiB each.
  remove_asset Remove an unused top-level asset. Arguments: name, asset.
               Refuses while the current HTML/CSS still references it.
  show         Read the current report. Arguments: name.
               Returns the exact HTML, asset filenames, attachment status and URL.

Limits: index.html 1 MiB, each asset 1 MiB, whole report 10 MiB. No JavaScript, iframes,
objects/embeds, event handlers, external resource loads, or form submission. External
navigation links (<a href="https://…">) are allowed; download external images and add them
with add_asset. Assets live at the top level, so reference them as <img src="chart.png">.
Send the report by calling inbox with action "send" and reportName set to this name.`;

export interface InboxSendResult {
	id: string;
	subject: string;
	purpose: string;
	reportName?: string;
}

export interface InboxToolDetails extends InboxSendResult {
	error?: string;
}

export interface InboxDeps {
	env?: NodeJS.ProcessEnv;
	fetch?: typeof fetch;
	timeoutMs?: number;
}

export class InboxToolError extends Error {}

function isPurpose(value: string): value is InboxPurpose {
	return (INBOX_PURPOSES as readonly string[]).includes(value);
}

function daemonBase(env: NodeJS.ProcessEnv): string {
	const base = env["PIXIP_DAEMON_URL"]?.trim();
	if (!base) {
		throw new InboxToolError(
			"PIXIP_DAEMON_URL is not set. Run this agent inside a pixip session, or set PIXIP_DAEMON_URL to the daemon URL (for example http://127.0.0.1:8137/). Without a daemon, resolve offline with `pixip ref '[pixip-ref=inbox/<id>]'` against the same --data-dir.",
		);
	}
	return base.endsWith("/") ? base : `${base}/`;
}

function authHeaders(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): Record<string, string> {
	const headers: Record<string, string> = { ...extra };
	const token = env["PIXIP_INBOX_TOKEN"]?.trim();
	if (token) headers["authorization"] = `Bearer ${token}`;
	return headers;
}

async function responseBody(response: Response): Promise<Record<string, unknown>> {
	const text = await response.text();
	try {
		const parsed: unknown = text ? JSON.parse(text) : {};
		return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

function failureMessage(status: number, body: Record<string, unknown>, action = "inbox"): string {
	const detail = typeof body["error"] === "string" ? body["error"] : `request failed (${status})`;
	if (status === 401) {
		return "the pixip daemon rejected PIXIP_INBOX_TOKEN (401). Check that it matches the daemon's --inbox-token, or unset it when the daemon has no token.";
	}
	if (status === 413) {
		return `the pixip inbox rejected the message: ${detail}. Shorten the body and try again.`;
	}
	return `${action} failed: ${detail}`;
}

/** POST one message; the caller turns failures into tool errors. */
export async function sendToInbox(input: InboxSendInput, deps: InboxDeps = {}): Promise<InboxSendResult> {
	const env = deps.env ?? process.env;
	const fetchImpl = deps.fetch ?? fetch;
	const subject = input.subject.trim();
	if (!subject) throw new InboxToolError("subject is required");
	if (!input.body.trim()) throw new InboxToolError("body is required");
	if (!isPurpose(input.purpose)) {
		throw new InboxToolError(`purpose must be one of ${INBOX_PURPOSES.join(", ")}`);
	}

	const base = daemonBase(env);
	const url = new URL("api/inbox", base);
	const headers = authHeaders(env, { "content-type": "application/json" });
	const sessionId = env["PIXIP_SESSION_ID"]?.trim();

	let response: Response;
	try {
		response = await fetchImpl(url, {
			method: "POST",
			headers,
			body: JSON.stringify({
				subject,
				body: input.body,
				purpose: input.purpose,
				...(sessionId ? { sessionId } : {}),
				...(input.reportName ? { reportName: input.reportName } : {}),
			}),
			signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
		});
	} catch (error) {
		throw new InboxToolError(
			`could not reach the pixip daemon at ${url.origin} (${error instanceof Error ? error.message : String(error)}). Check that pixip is running; PIXIP_DAEMON_URL normally comes from the hub.`,
		);
	}

	const body = await responseBody(response);
	if (!response.ok) throw new InboxToolError(failureMessage(response.status, body, "inbox send"));
	const message = body["message"];
	if (!message || typeof message !== "object") {
		throw new InboxToolError("the pixip daemon returned an unexpected inbox response");
	}
	const created = message as { id?: unknown; subject?: unknown; purpose?: unknown };
	if (typeof created.id !== "string") {
		throw new InboxToolError("the pixip daemon returned an inbox message without an id");
	}
	return {
		id: created.id,
		subject: typeof created.subject === "string" ? created.subject : subject,
		purpose: typeof created.purpose === "string" ? created.purpose : input.purpose,
		...(input.reportName ? { reportName: input.reportName } : {}),
	};
}

function reportResultText(input: InboxReportInput, report: Record<string, unknown>): string {
	const name = typeof report["name"] === "string" ? report["name"] : (input.name ?? "");
	const url = typeof report["url"] === "string" ? report["url"] : "";
	const action = input.action;
	if (action === "new") {
		return `Created report "${name}". Write its HTML with inbox({action:"report", reportAction:"write", name:"${name}", html:"…"}), then send it with inbox({action:"send", reportName:"${name}", …}).`;
	}
	if (action === "write") {
		const bytes = typeof report["bytes"] === "number" ? ` (${report["bytes"]} bytes)` : "";
		return `Wrote report "${name}"${bytes}. View it at ${url}. Keep the returned HTML as existingHtml for the next overwrite.`;
	}
	if (action === "add_asset") {
		const asset = typeof report["asset"] === "string" ? report["asset"] : (input.filename ?? "");
		return `Added asset "${asset}" to report "${name}". Reference it as src="${asset}" in HTML, or url("${asset}") in CSS.`;
	}
	if (action === "remove_asset") {
		const asset = typeof report["asset"] === "string" ? report["asset"] : (input.asset ?? "");
		return `Removed asset "${asset}" from report "${name}".`;
	}
	if (action === "show") {
		const assets = Array.isArray(report["assets"]) ? report["assets"].join(", ") : "";
		const attached =
			Array.isArray(report["attached"]) && report["attached"].length > 0 ? report["attached"].join(", ") : "none";
		const html = typeof report["html"] === "string" ? report["html"] : "";
		return [
			`Report "${name}" at ${url}`,
			`Attached messages: ${attached}`,
			`Assets: ${assets || "none"}`,
			"",
			"HTML (exact; pass as existingHtml when overwriting):",
			html,
		].join("\n");
	}
	return JSON.stringify(report);
}

/** POST one report action; the caller turns failures into tool errors. */
export async function reportAction(input: InboxReportInput, deps: InboxDeps = {}): Promise<Record<string, unknown>> {
	const env = deps.env ?? process.env;
	const fetchImpl = deps.fetch ?? fetch;
	const base = daemonBase(env);
	const url = new URL("api/inbox/reports", base);
	const headers = authHeaders(env, { "content-type": "application/json" });

	let response: Response;
	try {
		response = await fetchImpl(url, {
			method: "POST",
			headers,
			body: JSON.stringify(input),
			signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
		});
	} catch (error) {
		throw new InboxToolError(
			`could not reach the pixip daemon at ${url.origin} (${error instanceof Error ? error.message : String(error)}). Check that pixip is running.`,
		);
	}
	const body = await responseBody(response);
	if (!response.ok) {
		const detail = typeof body["error"] === "string" ? body["error"] : `request failed (${response.status})`;
		throw new InboxToolError(`inbox report failed: ${detail}`);
	}
	const report = body["report"];
	if (!report || typeof report !== "object")
		throw new InboxToolError("the pixip daemon returned an unexpected report response");
	return report as Record<string, unknown>;
}

/**
 * Best-effort "I am loaded" report, so the dashboard shows an empty inbox bar
 * only when some agent actually has the inbox tool. Never throws: a daemon that
 * is down, restarting or token-mismatched must not turn an extension load into
 * an error; the bar then stays hidden until a message arrives or the next load.
 */
export async function announceInbox(deps: InboxDeps = {}): Promise<boolean> {
	const env = deps.env ?? process.env;
	const fetchImpl = deps.fetch ?? fetch;
	const base = env["PIXIP_DAEMON_URL"]?.trim();
	if (!base) return false;
	const headers = authHeaders(env);
	try {
		const url = new URL("api/inbox/extension", base.endsWith("/") ? base : `${base}/`);
		const response = await fetchImpl(url, {
			method: "POST",
			headers,
			signal: AbortSignal.timeout(deps.timeoutMs ?? 5_000),
		});
		return response.ok;
	} catch {
		return false;
	}
}

interface InboxListedSender {
	logicalId: string | null;
	name: string | null;
	cwd: string | null;
	branch: string | null;
}

export interface InboxListedMessage {
	id: string;
	ref: string;
	subject: string;
	purpose: string;
	sender: InboxListedSender;
	senderStatus: string | null;
	createdAt: string;
	read: boolean;
	readAt: string | null;
	archived: boolean;
	archivedAt: string | null;
	reportName: string | null;
}

export interface InboxReadResult extends InboxListedMessage {
	body: string;
	truncated: boolean;
	omittedChars: number;
}

interface RawSender {
	logicalId?: unknown;
	name?: unknown;
	cwd?: unknown;
	branch?: unknown;
}

function senderSummary(raw: unknown): InboxListedSender {
	const sender = (raw && typeof raw === "object" ? raw : {}) as RawSender;
	return {
		logicalId: typeof sender.logicalId === "string" ? sender.logicalId : null,
		name: typeof sender.name === "string" ? sender.name : null,
		cwd: typeof sender.cwd === "string" ? sender.cwd : null,
		branch: typeof sender.branch === "string" ? sender.branch : null,
	};
}

function listedMessage(raw: Record<string, unknown>): InboxListedMessage {
	const id = typeof raw["id"] === "string" ? raw["id"] : "";
	return {
		id,
		ref: `[pixip-ref=inbox/${id}]`,
		subject: typeof raw["subject"] === "string" ? raw["subject"] : "",
		purpose: typeof raw["purpose"] === "string" ? raw["purpose"] : "",
		sender: senderSummary(raw["sender"]),
		senderStatus: typeof raw["senderStatus"] === "string" ? raw["senderStatus"] : null,
		createdAt: typeof raw["createdAt"] === "string" ? raw["createdAt"] : "",
		read: typeof raw["readAt"] === "string",
		readAt: typeof raw["readAt"] === "string" ? raw["readAt"] : null,
		archived: typeof raw["archivedAt"] === "string",
		archivedAt: typeof raw["archivedAt"] === "string" ? raw["archivedAt"] : null,
		reportName: typeof raw["reportName"] === "string" && raw["reportName"] ? raw["reportName"] : null,
	};
}

function capText(text: string): { text: string; truncated: boolean; omittedChars: number } {
	if (text.length <= INBOX_REF_TEXT_CHARS) return { text, truncated: false, omittedChars: 0 };
	const omittedChars = text.length - INBOX_REF_TEXT_CHARS;
	return {
		text: `${text.slice(0, INBOX_REF_TEXT_CHARS)}\n… truncated (${omittedChars} characters omitted)`,
		truncated: true,
		omittedChars,
	};
}

/** Parse a full `[pixip-ref=inbox/<id>]` tag or a bare id/prefix using the shared grammar. */
export function parseInboxRefInput(value: string): InboxRef {
	const trimmed = value.trim();
	const exact = parseRefTag(trimmed);
	if (exact?.kind === "inbox" && typeof exact.id === "string") return { kind: "inbox", id: exact.id };
	if (exact) {
		throw new InboxToolError(`action "read" ref must be an inbox ref, not a ${exact.kind} ref`);
	}
	if (!trimmed) throw new InboxToolError('action "read" requires ref');
	const bare = parseRefTag(`[pixip-ref=inbox/${trimmed}]`);
	if (bare?.kind === "inbox" && typeof bare.id === "string" && bare.id === trimmed)
		return { kind: "inbox", id: trimmed };
	throw new InboxToolError(
		`action "read" ref must be [pixip-ref=inbox/<id>] or a bare inbox id, got ${JSON.stringify(value)}`,
	);
}

async function getInboxList(params: URLSearchParams, deps: InboxDeps): Promise<Record<string, unknown>> {
	const env = deps.env ?? process.env;
	const fetchImpl = deps.fetch ?? fetch;
	const base = daemonBase(env);
	const url = new URL("api/inbox", base);
	url.search = params.toString();
	let response: Response;
	try {
		response = await fetchImpl(url, {
			method: "GET",
			headers: authHeaders(env),
			signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
		});
	} catch (error) {
		throw new InboxToolError(
			`could not reach the pixip daemon at ${url.origin} (${error instanceof Error ? error.message : String(error)}). Check that pixip is running; PIXIP_DAEMON_URL normally comes from the hub.`,
		);
	}
	const body = await responseBody(response);
	if (!response.ok) throw new InboxToolError(failureMessage(response.status, body, "inbox list"));
	return body;
}

export interface InboxListResult {
	messages: InboxListedMessage[];
	unread: number;
	total: number;
	limit: number;
}

/** GET inbox summaries; never marks anything read. */
export async function listInbox(input: InboxListInput = {}, deps: InboxDeps = {}): Promise<InboxListResult> {
	if (input.filter !== undefined && !(INBOX_LIST_FILTERS as readonly string[]).includes(input.filter)) {
		throw new InboxToolError(`action "list" filter must be one of ${INBOX_LIST_FILTERS.join(", ")}`);
	}
	const params = new URLSearchParams();
	if (input.archived) params.set("archived", "1");
	if (input.filter) params.set("filter", input.filter);
	if (input.purpose) params.set("purpose", input.purpose);
	const body = await getInboxList(params, deps);
	const rawMessages = Array.isArray(body["messages"]) ? body["messages"] : [];
	return {
		messages: rawMessages
			.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
			.map(listedMessage),
		unread: typeof body["unread"] === "number" ? body["unread"] : 0,
		total: typeof body["total"] === "number" ? body["total"] : rawMessages.length,
		limit: typeof body["limit"] === "number" ? body["limit"] : 0,
	};
}

/** Resolve and read one inbox message through the daemon REST API. */
export async function readInboxMessage(input: InboxReadInput, deps: InboxDeps = {}): Promise<InboxReadResult> {
	const ref = parseInboxRefInput(input.ref ?? "");
	const params = new URLSearchParams({ all: "1", filter: "all" });
	const body = await getInboxList(params, deps);
	const rawMessages = (Array.isArray(body["messages"]) ? body["messages"] : []).filter(
		(item): item is Record<string, unknown> => Boolean(item) && typeof item === "object",
	);
	const rawDeleted = (Array.isArray(body["deleted"]) ? body["deleted"] : []).filter(
		(item): item is Record<string, unknown> => Boolean(item) && typeof item === "object",
	);

	const exactMessage = rawMessages.find((item) => item["id"] === ref.id);
	const exactDeleted = rawDeleted.find((item) => item["id"] === ref.id);
	if (!exactMessage && !exactDeleted) {
		const messageMatches = rawMessages.filter(
			(item) => typeof item["id"] === "string" && item["id"].startsWith(ref.id),
		);
		const deletedMatches = rawDeleted.filter((item) => typeof item["id"] === "string" && item["id"].startsWith(ref.id));
		const candidates = [
			...messageMatches.map((item) => item["id"]),
			...deletedMatches.map((item) => `deleted:${item["id"]}`),
		];
		if (candidates.length > 1) {
			throw new InboxToolError(
				`inbox ref ${ref.id} is ambiguous; matches ${candidates.join(", ")}. Use more characters or the full id.`,
			);
		}
		if (messageMatches.length === 1) {
			return await readFound(messageMatches[0] as Record<string, unknown>, input, deps);
		}
		if (deletedMatches.length === 1) {
			throw new InboxToolError(`inbox message ${deletedMatches[0]?.["id"] as string} was deleted`);
		}
		throw new InboxToolError(`unknown inbox message ${ref.id}`);
	}
	if (exactDeleted && !exactMessage) {
		throw new InboxToolError(`inbox message ${ref.id} was deleted`);
	}
	return await readFound(exactMessage as Record<string, unknown>, input, deps);
}

async function readFound(
	raw: Record<string, unknown>,
	input: InboxReadInput,
	deps: InboxDeps,
): Promise<InboxReadResult> {
	const listed = listedMessage(raw);
	const id = listed.id;
	if (input.markRead) {
		const env = deps.env ?? process.env;
		const fetchImpl = deps.fetch ?? fetch;
		const base = daemonBase(env);
		const url = new URL(`api/inbox/${encodeURIComponent(id)}/read`, base);
		let response: Response;
		try {
			response = await fetchImpl(url, {
				method: "POST",
				headers: authHeaders(env),
				signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
			});
		} catch (error) {
			throw new InboxToolError(
				`could not reach the pixip daemon at ${url.origin} (${error instanceof Error ? error.message : String(error)}). Check that pixip is running.`,
			);
		}
		const body = await responseBody(response);
		if (!response.ok) throw new InboxToolError(failureMessage(response.status, body, "inbox read"));
		if (!listed.read) {
			listed.read = true;
			listed.readAt = new Date().toISOString();
		}
	}
	const capped = capText(typeof raw["body"] === "string" ? raw["body"] : "");
	return { ...listed, body: capped.text, truncated: capped.truncated, omittedChars: capped.omittedChars };
}

function readResultText(result: InboxReadResult): string {
	const sender = result.sender.name ?? "unknown";
	const logical = result.sender.logicalId ? ` (${result.sender.logicalId})` : "";
	const lines = [
		`subject: ${result.subject}`,
		`purpose: ${result.purpose}`,
		`sender: ${sender}${logical}`,
		`time: ${result.createdAt}`,
		`state: ${result.archived ? "archived" : "active"}, ${result.read ? "read" : "unread"}`,
	];
	if (result.senderStatus) lines.push(`sender status: ${result.senderStatus}`);
	if (result.reportName) lines.push(`report: ${result.reportName} at /reports/${result.reportName}/`);
	lines.push("", result.body);
	return lines.join("\n");
}

function listResultText(result: InboxListResult): string {
	if (result.messages.length === 0) {
		return `No inbox messages (unread ${result.unread}, total ${result.total}).`;
	}
	const lines = [`${result.messages.length} inbox message(s) (unread ${result.unread}, total ${result.total}):`, ""];
	for (const message of result.messages) {
		const sender = message.sender.name ?? "unknown";
		const state = `${message.read ? "read" : "unread"}, ${message.archived ? "archived" : "active"}`;
		const report = message.reportName ? `, report: ${message.reportName}` : "";
		lines.push(
			`${message.ref} ${message.subject}`,
			`  id: ${message.id}`,
			`  purpose: ${message.purpose}, sender: ${sender}, status: ${message.senderStatus ?? "unknown"}, time: ${message.createdAt}, ${state}${report}`,
		);
	}
	return lines.join("\n");
}

/** Pi tool result: success is informational, failure is an actionable tool error. */
export async function runReportTool(input: ReportToolInput | InboxReportInput, deps: InboxDeps = {}) {
	const action =
		"reportAction" in input && input.reportAction !== undefined
			? input.reportAction
			: "action" in input
				? input.action
				: undefined;
	const reportInput: InboxReportInput = {
		action,
		...(input.name !== undefined ? { name: input.name } : {}),
		...(input.html !== undefined ? { html: input.html } : {}),
		...(input.existingHtml !== undefined ? { existingHtml: input.existingHtml } : {}),
		...(input.path !== undefined ? { path: input.path } : {}),
		...(input.filename !== undefined ? { filename: input.filename } : {}),
		...(input.asset !== undefined ? { asset: input.asset } : {}),
	};
	if (!reportInput.action || !(REPORT_ACTIONS as readonly string[]).includes(reportInput.action)) {
		return {
			content: [{ type: "text" as const, text: REPORT_HELP }],
			details: { help: true },
		};
	}
	try {
		const report = await reportAction(reportInput, deps);
		return {
			content: [{ type: "text" as const, text: reportResultText(reportInput, report) }],
			details: report,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			content: [{ type: "text" as const, text: message }],
			isError: true,
			details: { error: message },
		};
	}
}

/** Pi tool result: success is informational, failure is an actionable tool error. */
export async function runInboxTool(input: InboxSendInput, deps: InboxDeps = {}) {
	try {
		const result = await sendToInbox(input, deps);
		return {
			content: [
				{
					type: "text" as const,
					text: `Sent “${result.subject}” to the pixip inbox (${result.purpose}, id ${result.id.slice(0, 8)}).`,
				},
			],
			details: result,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			content: [{ type: "text" as const, text: message }],
			isError: true,
			details: { id: "", subject: input.subject, purpose: input.purpose, error: message },
		};
	}
}

/** Pi tool result for action "list". */
export async function runInboxListTool(input: InboxListInput, deps: InboxDeps = {}) {
	try {
		const result = await listInbox(input, deps);
		return {
			content: [{ type: "text" as const, text: listResultText(result) }],
			details: { ...result, error: undefined },
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			content: [{ type: "text" as const, text: message }],
			isError: true,
			details: { messages: [], unread: 0, total: 0, limit: 0, error: message },
		};
	}
}

/** Pi tool result for action "read". */
export async function runInboxReadTool(input: InboxReadInput, deps: InboxDeps = {}) {
	try {
		const result = await readInboxMessage(input, deps);
		return {
			content: [{ type: "text" as const, text: readResultText(result) }],
			details: result,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			content: [{ type: "text" as const, text: message }],
			isError: true,
			details: { ref: input.ref ?? "", error: message },
		};
	}
}
