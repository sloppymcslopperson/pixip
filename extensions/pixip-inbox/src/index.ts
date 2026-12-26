/**
 * `inbox`: durable messages and HTML reports for the pixip dashboard inbox.
 *
 * Opt-in by design. The hub spawns the real `pi` binary, so loading this
 * extension (project extension set, package install or `-e`) is the only way it
 * becomes available; pixip adds no private extension API and the tool only
 * speaks the normal REST endpoints.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import {
	announceInbox,
	INBOX_ACTIONS,
	INBOX_HELP,
	INBOX_LIST_FILTERS,
	INBOX_PURPOSES,
	INBOX_TOOL,
	type InboxAction,
	type InboxListFilter,
	type InboxListInput,
	type InboxPurpose,
	type InboxReadInput,
	type InboxSendInput,
	REPORT_ACTIONS,
	REPORT_HELP,
	type ReportToolInput,
	runInboxListTool,
	runInboxReadTool,
	runInboxTool,
	runReportTool,
} from "./inbox.ts";

const PurposeSchema = Type.String({
	enum: [...INBOX_PURPOSES],
	description:
		'For action "send" (required) or "list" (optional filter): attention-needed, deliverable, reports, extra-info or no-rush',
});

const InboxParams = Type.Object({
	action: Type.Union([Type.Literal("send"), Type.Literal("report"), Type.Literal("list"), Type.Literal("read")], {
		description:
			'What to do: "send" leaves a message; "report" creates/edits an HTML report; "list" lists inbox summaries; "read" reads one message by ref.',
	}),
	subject: Type.Optional(
		Type.String({
			description: 'For action "send" (required): short subject the user scans in the inbox list (one line)',
		}),
	),
	body: Type.Optional(
		Type.String({
			description:
				'For action "send" (required): the message itself. Plain text, up to 8 KB. Put details, links and next steps here.',
		}),
	),
	purpose: Type.Optional(PurposeSchema),
	reportName: Type.Optional(
		Type.String({
			description: 'For action "send": attach this existing HTML report; the message gets a view-report link',
		}),
	),
	reportAction: Type.Optional(
		Type.String({
			enum: [...REPORT_ACTIONS],
			description:
				'For action "report": new, write, add_asset, remove_asset or show. Omit it to print the report help.',
		}),
	),
	name: Type.Optional(
		Type.String({ description: 'For action "report": report name: letters, digits, dash, underscore or dot' }),
	),
	html: Type.Optional(Type.String({ description: 'For action "report" write: complete index.html (max 1 MiB)' })),
	existingHtml: Type.Optional(
		Type.String({
			description:
				'For action "report" write: exact current HTML from reportAction show. Required when overwriting an existing report; omit on the first write.',
		}),
	),
	path: Type.Optional(Type.String({ description: 'For action "report" add_asset: absolute path to a local file' })),
	filename: Type.Optional(
		Type.String({
			description:
				'For action "report" add_asset: optional top-level destination filename; defaults to the source name',
		}),
	),
	asset: Type.Optional(
		Type.String({ description: 'For action "report" remove_asset: top-level asset filename to remove' }),
	),
	filter: Type.Optional(
		Type.String({
			enum: [...INBOX_LIST_FILTERS],
			description: 'For action "list": all (default), unread or read',
		}),
	),
	archived: Type.Optional(
		Type.Boolean({ description: 'For action "list": list archived messages instead of active ones' }),
	),
	ref: Type.Optional(
		Type.String({
			description:
				'For action "read" (required): full [pixip-ref=inbox/<id>] tag, bare message id, or a unique id prefix',
		}),
	),
	markRead: Type.Optional(
		Type.Boolean({
			description:
				'For action "read": mark the message read in the dashboard inbox (default false; read is non-mutating)',
		}),
	),
});

const FIELD_ACTIONS: Record<string, readonly InboxAction[]> = {
	subject: ["send"],
	body: ["send"],
	purpose: ["send", "list"],
	reportName: ["send"],
	reportAction: ["report"],
	name: ["report"],
	html: ["report"],
	existingHtml: ["report"],
	path: ["report"],
	filename: ["report"],
	asset: ["report"],
	filter: ["list"],
	archived: ["list"],
	ref: ["read"],
	markRead: ["read"],
};

const REPORT_REQUIRED_FIELDS: Record<string, readonly string[]> = {
	new: ["name"],
	write: ["name", "html"],
	add_asset: ["name", "path"],
	remove_asset: ["name", "asset"],
	show: ["name"],
};

type RawParams = Record<string, unknown>;

function hasValue(params: RawParams, key: string): boolean {
	return params[key] !== undefined;
}

function errorResult(message: string, details: Record<string, unknown> = {}) {
	return {
		content: [{ type: "text" as const, text: message }],
		isError: true,
		details: { ...details, error: message },
	};
}

function helpResult(text: string) {
	return {
		content: [{ type: "text" as const, text }],
		details: { help: true },
	};
}

type ValidatedAction =
	| { kind: "send"; input: InboxSendInput }
	| { kind: "report"; input: ReportToolInput }
	| { kind: "list"; input: InboxListInput }
	| { kind: "read"; input: InboxReadInput }
	| { kind: "help"; text: string }
	| { error: string; action?: unknown; raw?: RawParams };

function validateParams(raw: RawParams): ValidatedAction {
	const action = raw["action"];
	if (action === undefined || action === null) {
		return { kind: "help", text: INBOX_HELP };
	}
	if (typeof action !== "string" || !(INBOX_ACTIONS as readonly string[]).includes(action)) {
		return {
			error: `unknown action ${JSON.stringify(action)}; expected "send", "report", "list" or "read"`,
			action,
			raw,
		};
	}
	const kind = action as InboxAction;

	const unsupported = Object.entries(FIELD_ACTIONS)
		.filter(([field, actions]) => hasValue(raw, field) && !actions.includes(kind))
		.map(([field]) => field);
	if (unsupported.length > 0) {
		return { error: `action "${kind}" does not accept ${unsupported.join(", ")}`, action, raw };
	}

	if (kind === "send") {
		const missing: string[] = [];
		for (const field of ["subject", "body", "purpose"] as const) {
			if (!hasValue(raw, field)) missing.push(field);
		}
		if (missing.length > 0) {
			return { error: `action "send" requires ${missing.join(", ")}`, action, raw };
		}
		if (typeof raw["subject"] !== "string") return { error: 'action "send" subject must be a string', action, raw };
		if (typeof raw["body"] !== "string") return { error: 'action "send" body must be a string', action, raw };
		if (typeof raw["purpose"] !== "string") return { error: 'action "send" purpose must be a string', action, raw };
		if (!(INBOX_PURPOSES as readonly string[]).includes(raw["purpose"])) {
			return { error: `action "send" purpose must be one of ${INBOX_PURPOSES.join(", ")}`, action, raw };
		}
		if (hasValue(raw, "reportName") && typeof raw["reportName"] !== "string") {
			return { error: 'action "send" reportName must be a string', action, raw };
		}
		return {
			kind: "send",
			input: {
				subject: raw["subject"],
				body: raw["body"],
				purpose: raw["purpose"] as InboxPurpose,
				...(typeof raw["reportName"] === "string" && raw["reportName"] ? { reportName: raw["reportName"] } : {}),
			},
		};
	}

	if (kind === "report") {
		if (!hasValue(raw, "reportAction")) return { kind: "help", text: REPORT_HELP };
		if (
			typeof raw["reportAction"] !== "string" ||
			!(REPORT_ACTIONS as readonly string[]).includes(raw["reportAction"])
		) {
			return {
				error: `action "report" reportAction must be one of ${REPORT_ACTIONS.join(", ")}, got ${JSON.stringify(raw["reportAction"])}`,
				action,
				raw,
			};
		}
		const reportAction = raw["reportAction"];
		const required = REPORT_REQUIRED_FIELDS[reportAction] ?? [];
		const missing = required.filter((field) => !hasValue(raw, field));
		if (missing.length > 0) {
			return {
				error: `action "report" reportAction "${reportAction}" requires ${missing.join(", ")}`,
				action,
				raw,
			};
		}
		const input: ReportToolInput = { reportAction };
		for (const field of ["name", "html", "existingHtml", "path", "filename", "asset"] as const) {
			if (!hasValue(raw, field)) continue;
			if (typeof raw[field] !== "string") {
				return { error: `action "report" ${field} must be a string`, action, raw };
			}
			input[field] = raw[field];
		}
		return { kind: "report", input };
	}

	if (kind === "list") {
		const input: InboxListInput = {};
		if (hasValue(raw, "filter")) {
			if (typeof raw["filter"] !== "string" || !(INBOX_LIST_FILTERS as readonly string[]).includes(raw["filter"])) {
				return {
					error: `action "list" filter must be one of ${INBOX_LIST_FILTERS.join(", ")}, got ${JSON.stringify(raw["filter"])}`,
					action,
					raw,
				};
			}
			input.filter = raw["filter"] as InboxListFilter;
		}
		if (hasValue(raw, "archived")) {
			if (typeof raw["archived"] !== "boolean") {
				return { error: 'action "list" archived must be a boolean', action, raw };
			}
			input.archived = raw["archived"];
		}
		if (hasValue(raw, "purpose")) {
			if (typeof raw["purpose"] !== "string" || !(INBOX_PURPOSES as readonly string[]).includes(raw["purpose"])) {
				return {
					error: `action "list" purpose must be one of ${INBOX_PURPOSES.join(", ")}, got ${JSON.stringify(raw["purpose"])}`,
					action,
					raw,
				};
			}
			input.purpose = raw["purpose"] as InboxPurpose;
		}
		return { kind: "list", input };
	}

	// read
	if (!hasValue(raw, "ref")) return { error: 'action "read" requires ref', action, raw };
	if (typeof raw["ref"] !== "string") return { error: 'action "read" ref must be a string', action, raw };
	if (hasValue(raw, "markRead") && typeof raw["markRead"] !== "boolean") {
		return { error: 'action "read" markRead must be a boolean', action, raw };
	}
	return {
		kind: "read",
		input: {
			ref: raw["ref"],
			...(typeof raw["markRead"] === "boolean" ? { markRead: raw["markRead"] } : {}),
		},
	};
}

export default function pixipInbox(pi: ExtensionAPI) {
	// Tell the hub this agent can reach the inbox, so the dashboard shows the bar
	// even before the first message. Fire-and-forget: load must never fail here.
	void announceInbox();

	pi.registerTool<typeof InboxParams>({
		name: INBOX_TOOL,
		label: "Inbox",
		description:
			"Leave a durable message in the user's pixip dashboard inbox, manage an HTML report for it, or list and " +
			'read inbox messages. action "send" posts one message with subject, body, purpose and optional reportName; ' +
			'use it for something notable outside ordinary session conversation. Do not use "send" as a substitute ' +
			"for a blocking questionnaire call when you need the answer to continue the current turn: an inbox reply " +
			"reaches you only after you stop and the user answers, and clicking the message's sender is what reopens " +
			"this session with a pointer to it. Purposes: attention-needed (the user should act or decide), " +
			"deliverable (a finished result), reports (a message carrying an HTML report), extra-info (useful context), " +
			'no-rush (read later). action "report" creates and edits an HTML report hosted by pixip for the inbox; ' +
			"reports are sandboxed (no JavaScript, iframes, external resource loads or form submission). " +
			'action "list" returns inbox summaries and marks nothing read. action "read" resolves ' +
			"[pixip-ref=inbox/<id>] tags or bare ids and returns the message metadata and body. Read is non-mutating " +
			"unless markRead is true. Call with no action, or action report without reportAction, for help.",
		promptSnippet: "Leave, list or read durable pixip inbox messages, or manage an inbox HTML report",
		promptGuidelines: [
			'Use inbox({action:"send", subject, body, purpose}) for something the user should see outside ordinary session conversation, including from their phone after this session ends or stops.',
			"Do not use the inbox instead of a blocking questionnaire: if you need the answer to continue the current turn, ask in-turn and keep the session waiting.",
			"A time-sensitive ask is a good inbox message: surface it, then continue with whatever does not depend on the answer.",
			"Keep the subject short, put the detail in the body, and choose the purpose that matches how soon the user needs to look.",
			'Use inbox({action:"list"}) to see messages; use inbox({action:"read", ref:"[pixip-ref=inbox/<id>]"}) or a bare id to read one. Outside a pixip session, resolve offline with `pixip ref`.',
			'Use inbox({action:"report", reportAction:"new"|"write"|"add_asset"|"remove_asset"|"show", ...}) to manage an HTML report, then send it with action "send" and reportName. Pass existingHtml from reportAction show when overwriting.',
			"Call inbox with action report and no reportAction for the report help. Keep reports self-contained: add local images with reportAction add_asset instead of external image URLs.",
		],
		parameters: InboxParams,
		async execute(_toolCallId, params) {
			const raw: RawParams = params && typeof params === "object" ? params : {};
			const validated = validateParams(raw);
			if ("error" in validated) {
				return errorResult(validated.error, {
					action: typeof validated.action === "string" ? validated.action : "",
				});
			}
			if (validated.kind === "help") return helpResult(validated.text);
			if (validated.kind === "send") return await runInboxTool(validated.input);
			if (validated.kind === "report") return await runReportTool(validated.input);
			if (validated.kind === "list") return await runInboxListTool(validated.input);
			return await runInboxReadTool(validated.input);
		},
	});
}
