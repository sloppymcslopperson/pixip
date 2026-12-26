/**
 * `agents`: discovery and messaging for pixip sessions through one tool.
 *
 * Opt-in by design. The hub spawns the real `pi` binary, so loading this
 * extension (project extension set, package install or `-e`) is the only way it
 * becomes available; pixip adds no private extension API and the tool only
 * speaks the normal REST endpoints.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import {
	AGENTS_TOOL,
	AGENT_STATES,
	runAgentListTool,
	runAgentSendTool,
	type AgentListInput,
	type AgentSendInput,
} from "./agents.ts";

const AgentsParams = Type.Object({
	action: Type.Union([Type.Literal("list"), Type.Literal("send")], {
		description:
			'What to do: "list" discovers pixip sessions; "send" messages one session. list uses all/cwd/repo/state/query; send requires target and message.',
	}),
	all: Type.Optional(
		Type.Boolean({
			description: 'For action "list": include archived and trash sessions, marked with their stored state',
		}),
	),
	cwd: Type.Optional(
		Type.String({
			description: 'For action "list": only agents whose cwd is exactly this path (relative or ~ allowed)',
		}),
	),
	repo: Type.Optional(
		Type.String({
			description:
				'For action "list": only agents in a git repository whose main root is exactly this path (relative or ~ allowed)',
		}),
	),
	state: Type.Optional(
		Type.String({
			enum: [...AGENT_STATES],
			description: 'For action "list": starting, idle, busy, stopped or error',
		}),
	),
	query: Type.Optional(
		Type.String({
			description: 'For action "list": case-insensitive substring over name, id, logical id, cwd, repo and branch',
		}),
	),
	target: Type.Optional(
		Type.String({
			description:
				'For action "send" (required): target session: exact id or logical id, or a unique active name or id prefix. Archived/trash targets require an explicit id.',
		}),
	),
	message: Type.Optional(
		Type.String({
			description:
				'For action "send" (required): message to deliver as a normal prompt, prefixed with the sender marker',
		}),
	),
});

const LIST_ONLY_FIELDS = ["all", "cwd", "repo", "state", "query"] as const;
const SEND_ONLY_FIELDS = ["target", "message"] as const;

type RawParams = Record<string, unknown>;

function hasValue(params: RawParams, key: string): boolean {
	return params[key] !== undefined;
}

function presentFields(params: RawParams, fields: readonly string[]): string[] {
	return fields.filter((field) => hasValue(params, field));
}

function actionError(message: string, action?: unknown, raw: RawParams = {}) {
	if (action === "send") {
		return {
			content: [{ type: "text" as const, text: message }],
			isError: true,
			details: {
				deliveryId: "",
				target: {
					id: typeof raw["target"] === "string" ? raw["target"] : "",
					name: "",
					url: "",
					stateBefore: "stopped" as const,
					stateAfter: "stopped" as const,
				},
				delivered: false,
				woken: false,
				streaming: false,
				at: "",
				error: message,
			},
		};
	}
	return {
		content: [{ type: "text" as const, text: message }],
		isError: true,
		details: { agents: [], count: 0, error: message },
	};
}

type ValidatedAction =
	| { kind: "list"; input: AgentListInput }
	| { kind: "send"; input: AgentSendInput }
	| { error: string; action?: unknown; raw?: RawParams };

function validateParams(raw: RawParams): ValidatedAction {
	const action = raw["action"];
	if (action === undefined || action === null) {
		return { error: 'action is required; expected "list" or "send"', action, raw };
	}
	if (action !== "list" && action !== "send") {
		return { error: `unknown action ${JSON.stringify(action)}; expected "list" or "send"`, action, raw };
	}

	if (action === "list") {
		const unsupported = presentFields(raw, SEND_ONLY_FIELDS);
		if (unsupported.length > 0) {
			return { error: `action "list" does not accept ${unsupported.join(", ")}`, action, raw };
		}
		const input: AgentListInput = {};
		if (hasValue(raw, "all")) {
			if (typeof raw["all"] !== "boolean") return { error: 'action "list" all must be a boolean', action, raw };
			input.all = raw["all"];
		}
		for (const field of ["cwd", "repo", "state", "query"] as const) {
			if (!hasValue(raw, field)) continue;
			const value = raw[field];
			if (typeof value !== "string") {
				return { error: `action "list" ${field} must be a string`, action, raw };
			}
			input[field] = value;
		}
		return { kind: "list", input };
	}

	const unsupported = presentFields(raw, LIST_ONLY_FIELDS);
	if (unsupported.length > 0) {
		return { error: `action "send" does not accept ${unsupported.join(", ")}`, action, raw };
	}
	const missing: string[] = [];
	if (!hasValue(raw, "target")) missing.push("target");
	if (!hasValue(raw, "message")) missing.push("message");
	if (missing.length > 0) {
		return { error: `action "send" requires ${missing.join(" and ")}`, action, raw };
	}
	if (typeof raw["target"] !== "string") return { error: 'action "send" target must be a string', action, raw };
	if (typeof raw["message"] !== "string") return { error: 'action "send" message must be a string', action, raw };
	return { kind: "send", input: { target: raw["target"], message: raw["message"] } };
}

export default function pixipAgents(pi: ExtensionAPI) {
	pi.registerTool<typeof AgentsParams>({
		name: AGENTS_TOOL,
		label: "Agents",
		description:
			"Discover and message other pixip sessions without opening the web UI. " +
			'action "list" returns active sessions (live, attached and stopped) with id, stable logical id, name, ' +
			"state, cwd, repo, branch/worktree, awaitingUser, lastActivity, isSelf and an absolute URL that opens " +
			"the session page. Archived and trash sessions are hidden unless all is true. Read-only: action " +
			'"list" never creates, wakes, stops, archives or deletes a session. ' +
			'action "send" sends a message to another pixip session exactly like a human prompt. Resolves the target ' +
			"by exact id/logical id first, then by unique active name or id prefix; archived and trash sessions " +
			"require an explicit id. A stopped target is attached, an archived/trash target is restored, and a busy " +
			"target is steered. It returns immediately with a delivery acknowledgement that includes the target URL; " +
			'it never waits for the target\'s turn. The target can reply by calling agents with action "send" back.',
		promptSnippet: "Discover other pixip sessions and their page URLs, or message one and get its page URL",
		promptGuidelines: [
			'Use agents({action:"list"}) to find another pixip session before asking the user to switch pages; the returned URL opens that session.',
			'Pass all:true to agents action "list" only when archived or trash sessions are relevant; the calling session is marked isSelf and listed first.',
			'Use agents({action:"send", target, message}) when another pixip session needs to act; keep the message self-contained because the target sees only the text and your sender marker.',
			'Use action "list" first when the target is unclear. Exact ids always win; ambiguous names or prefixes are refused with candidates.',
			'A successful send returns immediately. Check lastDelivery from a later action "list" if you need confirmation; no automatic receipt is sent.',
		],
		parameters: AgentsParams,
		async execute(_toolCallId, params) {
			const raw: RawParams = params && typeof params === "object" ? params : {};
			const validated = validateParams(raw);
			if ("error" in validated) {
				return actionError(validated.error, validated.action, validated.raw);
			}
			if (validated.kind === "list") return await runAgentListTool(validated.input);
			return await runAgentSendTool(validated.input);
		},
	});
}
