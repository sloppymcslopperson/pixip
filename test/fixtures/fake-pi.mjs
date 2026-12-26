#!/usr/bin/env node
// Minimal `pi --mode rpc` peer for tests: same JSONL framing as Pi (split on LF
// only), but canned responses and no model calls. Every behaviour a test needs
// is driven by FAKE_PI_* environment variables; nothing here touches the real
// agent or the real session directory.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";

const argv = process.argv.slice(2);
const env = process.env;
const option = (name) => {
	const at = argv.indexOf(name);
	return at >= 0 ? argv[at + 1] : undefined;
};

// Cheap version probe (`pi --version`): tests can set, fail or delay it.
if (argv[0] === "--version") {
	if (env.FAKE_PI_LOG) {
		appendFileSync(env.FAKE_PI_LOG, `${JSON.stringify({ type: "version_probe", args: argv })}\n`);
	}
	const delay = Number(env.FAKE_PI_VERSION_DELAY_MS ?? 0);
	if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
	if (env.FAKE_PI_VERSION_FAIL === "1") {
		process.stderr.write("version unavailable\n");
		process.exit(1);
	}
	process.stdout.write(`${env.FAKE_PI_VERSION ?? "1.11.0"}\n`);
	process.exit(0);
}

// One-shot print mode: the title summarizer calls `pi --print` and must not
// touch the session store. Tests can set the reply, fail it, or delay it.
if (argv.includes("--print") || argv.includes("-p")) {
	const title = env.FAKE_PI_TITLE ?? "Fake session label";
	if (env.FAKE_PI_TITLE_REQUIRE_STDIN_END === "1" && !process.stdin.readableEnded) {
		await new Promise((resolve) => {
			process.stdin.once("end", resolve);
			process.stdin.resume();
		});
	}
	const logTitle = () => {
		if (env.FAKE_PI_LOG) {
			appendFileSync(env.FAKE_PI_LOG, `${JSON.stringify({ type: "title", args: argv, title, pid: process.pid })}\n`);
		}
	};
	if (env.FAKE_PI_TITLE_FAIL === "1") {
		logTitle();
		process.exit(1);
	}
	const failOnce = env.FAKE_PI_TITLE_FAIL_ONCE;
	if (failOnce && !existsSync(failOnce)) {
		writeFileSync(failOnce, "1");
		logTitle();
		process.exit(1);
	}
	const titleDelay = Number(env.FAKE_PI_TITLE_DELAY_MS ?? 0);
	if (titleDelay > 0) await new Promise((resolve) => setTimeout(resolve, titleDelay));
	logTitle();
	process.stdout.write(`${title}\n`);
	process.exit(0);
}

const sessionDir = option("--session-dir") ?? process.cwd();
const requested = option("--session");
let sessionName = option("--name") ?? env.FAKE_PI_NAME;
let model = {
	id: env.FAKE_PI_MODEL ?? "fake-model",
	provider: "fake",
	contextWindow: 100_000,
	reasoning: false,
};
let thinkingLevel = env.FAKE_PI_THINKING ?? "off";
const entries = JSON.parse(env.FAKE_PI_ENTRIES ?? "[]");
let messageCount = entries.filter((entry) => entry?.type === "message").length;
let leafId = env.FAKE_PI_LEAF ?? entries.at(-1)?.id ?? null;
const during = JSON.parse(env.FAKE_PI_DURING ?? "[]");
const duringEntry = env.FAKE_PI_DURING_ENTRY ? JSON.parse(env.FAKE_PI_DURING_ENTRY) : undefined;
const onFooter = JSON.parse(env.FAKE_PI_ON_FOOTER ?? "[]");
// Pending steering/follow-up queue: `queue_update` always carries the complete
// current queue, and `clear_queue` empties both lists and returns the texts.
const steering = [];
let followUp = JSON.parse(env.FAKE_PI_FOLLOW_UP ?? "[]");
const emitQueue = () => send({ type: "queue_update", steering: [...steering], followUp: [...followUp] });

// Pi allocates a fresh session id on every spawn (even when reattached at an
// existing path); a file that already has a header keeps its id.
let sessionId = env.FAKE_PI_SESSION_ID;
if (!sessionId && requested && existsSync(requested)) {
	try {
		sessionId = JSON.parse(readFileSync(requested, "utf8").split("\n")[0] ?? "{}").id;
	} catch {
		// unreadable file: fall through to a new id, like Pi does for an empty path
	}
}
sessionId ??= env.FAKE_PI_NEW_SESSION_ID ?? randomUUID();
let sessionFile = requested ?? `${sessionDir}/2026-11-21T00-00-00-000Z_${sessionId}.jsonl`;

if (env.FAKE_PI_LOG) {
	appendFileSync(
		env.FAKE_PI_LOG,
		`${JSON.stringify({
			type: "spawn",
			pid: process.pid,
			args: argv,
			sessionId,
			pixipSessionId: env.PIXIP_SESSION_ID ?? null,
			pixipSessionToken: env.PIXIP_SESSION_TOKEN ?? null,
			pixipDaemonUrl: env.PIXIP_DAEMON_URL ?? null,
			pixipPublicUrl: env.PIXIP_PUBLIC_URL ?? null,
			pixipInboxToken: env.PIXIP_INBOX_TOKEN ?? null,
			piSessionId: env.PI_SESSION_ID ?? null,
			piSessionFile: env.PI_SESSION_FILE ?? null,
			piboltNoAutoUpdate: env.PIBOLT_NO_AUTO_UPDATE ?? null,
		})}\n`,
	);
}

/** One line per command the hub sent; tests assert on the recorded payload. */
const logRecord = (record) => {
	if (env.FAKE_PI_LOG) appendFileSync(env.FAKE_PI_LOG, `${JSON.stringify(record)}\n`);
};

const send = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const ok = (id, command, data) => send({ type: "response", id, command, success: true, data });
const fail = (id, command, error) => send({ type: "response", id, command, success: false, error });

// Crash/recovery knob, kept in its own block. FAKE_PI_CRASH=ready exits shortly
// after the RPC loop starts; FAKE_PI_CRASH=prompt exits mid-turn after a prompt
// (agent_start is emitted first so the hub sees an unsettled turn).
// FAKE_PI_CRASH_ONCE names a marker file so only the first child crashes.
const crashMode = env.FAKE_PI_CRASH;
const crashOnce = env.FAKE_PI_CRASH_ONCE;
const crashDelay = Number(env.FAKE_PI_CRASH_DELAY_MS ?? 40);
const shouldCrash = () => {
	if (!crashMode) return false;
	if (crashOnce) {
		if (existsSync(crashOnce)) return false;
		writeFileSync(crashOnce, "1");
	}
	return true;
};
const crashSoon = () => {
	logRecord({ type: "crash", mode: crashMode, pid: process.pid });
	setTimeout(() => process.exit(1), crashDelay);
};

let duringSent = false;
// A delayed compaction keeps its command id so `abort` can cancel it and answer
// the still-pending `compact` the way Pi does (an error response, no boundary).
let pendingCompaction = null;
// A delayed bash keeps its respond closure so `abort_bash` can settle it as
// cancelled (the RPC contract real Pi provides) instead of firing later.
let pendingBash = null;

function handle(line) {
	let command;
	try {
		command = JSON.parse(line);
	} catch {
		return;
	}
	switch (command.type) {
		case "get_state":
			return ok(command.id, "get_state", {
				sessionId,
				sessionFile,
				sessionName,
				model,
				thinkingLevel,
				messageCount,
				isStreaming: env.FAKE_PI_IS_STREAMING === "1",
				autoCompactionEnabled: true,
			});
		case "get_entries": {
			if (duringEntry) {
				entries.push(duringEntry);
				leafId = duringEntry.id ?? leafId;
			}
			// The records a test wants to land *inside* the snapshot window: emitted
			// before the response, exactly like Pi appends an entry then emits it.
			if (!duringSent) {
				duringSent = true;
				for (const event of during) send(event);
			}
			if (command.since !== undefined) {
				const at = entries.findIndex((entry) => entry?.id === command.since);
				if (at === -1) return fail(command.id, "get_entries", `Entry not found: ${command.since}`);
				return ok(command.id, "get_entries", { entries: entries.slice(at + 1), leafId });
			}
			return ok(command.id, "get_entries", { entries, leafId });
		}
		case "get_session_stats":
			for (const event of onFooter) send(event);
			return ok(command.id, "get_session_stats", {
				tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				cost: 0,
				contextUsage: { percent: 0, contextWindow: 100_000 },
			});
		case "get_available_models":
			if (env.FAKE_PI_RENAME_TO) send({ type: "session_info_changed", name: env.FAKE_PI_RENAME_TO });
			return ok(command.id, "get_available_models", {
				models: JSON.parse(env.FAKE_PI_MODELS ?? "[]"),
			});
		case "get_available_thinking_levels": {
			const levels = (env.FAKE_PI_THINKING_LEVELS ?? "off").split(",").filter(Boolean);
			return ok(command.id, "get_available_thinking_levels", {
				levels,
				current: thinkingLevel,
			});
		}
		case "get_last_assistant_text":
			return ok(command.id, "get_last_assistant_text", { text: env.FAKE_PI_LAST_TEXT ?? null });
		case "get_commands":
			logRecord({ type: "get_commands" });
			return ok(command.id, "get_commands", { commands: JSON.parse(env.FAKE_PI_COMMANDS ?? "[]") });
		case "get_tree":
			logRecord({ type: "get_tree" });
			return ok(command.id, "get_tree", JSON.parse(env.FAKE_PI_TREE ?? '{"tree":[],"leafId":null}'));
		case "fork": {
			logRecord({ type: "fork", entryId: command.entryId });
			if (env.FAKE_PI_FORK_CANCELLED === "1") return ok(command.id, "fork", { cancelled: true });
			sessionId = env.FAKE_PI_FORK_SESSION_ID ?? randomUUID();
			sessionFile = `${sessionDir}/2026-11-21T00-00-00-000Z_${sessionId}.jsonl`;
			return ok(command.id, "fork", { text: env.FAKE_PI_FORK_TEXT ?? "the original prompt", cancelled: false });
		}
		case "clone":
			logRecord({ type: "clone" });
			if (env.FAKE_PI_CLONE_CANCELLED === "1") return ok(command.id, "clone", { cancelled: true });
			sessionId = env.FAKE_PI_CLONE_SESSION_ID ?? randomUUID();
			sessionFile = `${sessionDir}/2026-11-21T00-00-00-000Z_${sessionId}.jsonl`;
			return ok(command.id, "clone", { cancelled: false });
		case "switch_session": {
			logRecord({ type: "switch_session", sessionPath: command.sessionPath });
			if (env.FAKE_PI_SWITCH_CANCELLED === "1") return ok(command.id, "switch_session", { cancelled: true });
			const path = String(command.sessionPath);
			const lines = readFileSync(path, "utf8")
				.split("\n")
				.filter((line) => line.trim());
			let header = {};
			try {
				header = JSON.parse(lines[0] ?? "{}");
			} catch {
				// fall through with no header, like a corrupt file
			}
			if (typeof header.id === "string") sessionId = header.id;
			sessionFile = path;
			entries.length = 0;
			for (const line of lines.slice(1)) {
				try {
					entries.push(JSON.parse(line));
				} catch {
					// skip a corrupt record
				}
			}
			leafId = entries.at(-1)?.id ?? null;
			messageCount = entries.filter((entry) => entry?.type === "message").length;
			sessionName = entries.filter((entry) => entry?.type === "session_info").at(-1)?.name;
			return ok(command.id, "switch_session", { cancelled: false });
		}
		case "export_html": {
			const path = command.outputPath ?? `${sessionDir}/export.html`;
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, env.FAKE_PI_EXPORT_CONTENT ?? "<!doctype html><title>exported</title>\n");
			logRecord({ type: "export_html", outputPath: path });
			return ok(command.id, "export_html", { path });
		}
		case "set_session_name":
			logRecord({ type: "set_session_name", name: command.name });
			sessionName = command.name;
			send({ type: "session_info_changed", name: command.name });
			return ok(command.id, "set_session_name", {});
		case "set_model": {
			logRecord({ type: "set_model", provider: command.provider, modelId: command.modelId });
			const available = JSON.parse(env.FAKE_PI_MODELS ?? "[]");
			const found = available.find((item) => item?.id === command.modelId && item?.provider === command.provider);
			model = { ...model, id: command.modelId, provider: command.provider, ...(found ?? {}) };
			return ok(command.id, "set_model", { id: command.modelId, provider: command.provider });
		}
		case "set_thinking_level":
			logRecord({ type: "set_thinking_level", level: command.level });
			thinkingLevel = command.level;
			return ok(command.id, "set_thinking_level", {});
		case "new_session": {
			logRecord({ type: "new_session" });
			sessionId = env.FAKE_PI_NEW_SESSION_ID_AFTER ?? randomUUID();
			sessionFile = `${sessionDir}/2026-11-21T00-00-00-000Z_${sessionId}.jsonl`;
			sessionName = undefined;
			messageCount = 0;
			entries.length = 0;
			leafId = null;
			return ok(command.id, "new_session", { cancelled: false });
		}
		case "compact": {
			logRecord({
				type: "compact",
				customInstructions: command.customInstructions ?? null,
			});
			const delayMs = Number(env.FAKE_PI_COMPACTION_DELAY_MS ?? 0);
			const durationMs = Number(env.FAKE_PI_COMPACTION_DURATION_MS ?? 0);
			const compaction = () => {
				const id = `cmp-${randomUUID()}`;
				const firstKeptEntryId = entries.at(-1)?.id ?? id;
				const finish = () => {
					if (env.FAKE_PI_COMPACTION !== "0") {
						entries.push({
							type: "compaction",
							id,
							parentId: leafId,
							timestamp: new Date().toISOString(),
							summary: "compacted",
							firstKeptEntryId,
							tokensBefore: 100,
						});
						leafId = id;
						send({
							type: "compaction_end",
							reason: "manual",
							aborted: false,
							result: { summary: "compacted", tokensBefore: 100, estimatedTokensAfter: 10 },
						});
					}
					return ok(command.id, "compact", {
						summary: "compacted",
						firstKeptEntryId,
						tokensBefore: 100,
						estimatedTokensAfter: 10,
					});
				};
				if (env.FAKE_PI_COMPACTION !== "0") {
					send({ type: "compaction_start", reason: "manual" });
					if (durationMs > 0) {
						pendingCompaction = { id: command.id, timer: setTimeout(finish, durationMs) };
						return;
					}
				}
				return finish();
			};
			if (delayMs > 0) {
				setTimeout(compaction, delayMs);
				return;
			}
			return compaction();
		}
		case "abort": {
			logRecord({ type: "abort" });
			if (pendingCompaction) {
				clearTimeout(pendingCompaction.timer);
				const { id } = pendingCompaction;
				pendingCompaction = null;
				send({ type: "compaction_end", reason: "manual", aborted: true, result: undefined });
				return fail(id, "compact", "Compaction cancelled");
			}
			return ok(command.id, "abort", {});
		}
		case "prompt": {
			logRecord({
				type: "prompt",
				id: command.id,
				text: command.message,
				images: command.images ?? null,
				streamingBehavior: command.streamingBehavior ?? null,
			});
			if (crashMode === "prompt" && shouldCrash()) {
				send({ type: "agent_start" });
				crashSoon();
			}
			const timeoutPrompt = String(command.message ?? "").includes("Should it be offered again");
			// Fire-and-forget records a test wants to arrive while a subscriber is live.
			// The hub's timeout follow-up is separate so it can answer YES/NO without
			// replaying the original extension request.
			const replay = timeoutPrompt ? env.FAKE_PI_ON_TIMEOUT_PROMPT : env.FAKE_PI_ON_PROMPT;
			for (const event of JSON.parse(replay ?? "[]")) send(event);
			const settle = JSON.parse(env.FAKE_PI_SETTLE ?? "[]");
			if (settle.length) {
				setTimeout(
					() => {
						for (const event of settle) send(event);
					},
					Number(env.FAKE_PI_SETTLE_DELAY_MS ?? 100),
				);
			}
			// `prompt` with a streaming behavior models a busy run: the text joins
			// the pending queue (real Pi would also start a turn when idle, which the
			// fixture cannot model; tests assert the command and the queue, not a run).
			if (command.streamingBehavior === "steer" && typeof command.message === "string") {
				steering.push(command.message);
				emitQueue();
			} else if (command.streamingBehavior === "followUp" && typeof command.message === "string") {
				followUp.push(command.message);
				emitQueue();
			}
			// A slow handler stands in for an extension command blocked on a dialog.
			const promptDelay = Number(env.FAKE_PI_PROMPT_DELAY_MS ?? 0);
			const promptFail = env.FAKE_PI_PROMPT_RESPONSE_FAIL === "1";
			const prompt = () =>
				promptFail
					? fail(command.id, "prompt", "prompt rejected by test fixture")
					: ok(command.id, "prompt", { disposition: "started" });
			if (promptDelay > 0) return void setTimeout(prompt, promptDelay);
			return prompt();
		}
		case "steer":
			logRecord({ type: "steer", id: command.id, text: command.message, images: command.images ?? null });
			steering.push(command.message);
			emitQueue();
			return ok(command.id, "steer", {});
		case "clear_queue": {
			logRecord({ type: "clear_queue" });
			const data = { steering: [...steering], followUp: [...followUp] };
			steering.length = 0;
			followUp = [];
			emitQueue();
			return ok(command.id, "clear_queue", data);
		}
		case "extension_ui_response": {
			const logged = { type: "extension_ui_response", id: command.id };
			for (const key of ["value", "confirmed", "cancelled"]) {
				if (key in command) logged[key] = command[key];
			}
			logRecord(logged);
			return;
		}
		case "bash": {
			logRecord({
				type: "bash",
				id: command.id,
				command: command.command,
				excludeFromContext: command.excludeFromContext === true,
			});
			const chunks = env.FAKE_PI_BASH_DELTA ? [env.FAKE_PI_BASH_DELTA] : ["out-1\n", "out-2\n"];
			for (const delta of chunks) send({ type: "bash_execution_update", id: command.id, delta });
			const respond = (aborted = false) => {
				const cancelled = aborted || env.FAKE_PI_BASH_CANCELLED === "1";
				ok(command.id, "bash", {
					output: env.FAKE_PI_BASH_OUTPUT ?? chunks.join(""),
					...(cancelled ? {} : { exitCode: Number(env.FAKE_PI_BASH_EXIT ?? 0) }),
					cancelled,
					truncated: env.FAKE_PI_BASH_TRUNCATED === "1",
					...(env.FAKE_PI_BASH_FULL_OUTPUT ? { fullOutputPath: env.FAKE_PI_BASH_FULL_OUTPUT } : {}),
				});
			};
			const bashDelay = Number(env.FAKE_PI_BASH_DELAY_MS ?? 0);
			if (bashDelay > 0) {
				const timer = setTimeout(() => {
					pendingBash = null;
					respond(false);
				}, bashDelay);
				pendingBash = { id: command.id, timer, respond };
				return;
			}
			return respond(false);
		}
		case "abort_bash": {
			logRecord({ type: "abort_bash", id: command.id });
			if (pendingBash) {
				clearTimeout(pendingBash.timer);
				const { respond } = pendingBash;
				pendingBash = null;
				respond(true);
			}
			return ok(command.id, "abort_bash", {});
		}
		default:
			return ok(command.id, command.type, {});
	}
}

const decoder = new StringDecoder("utf8");
let buffer = "";
process.stdin.on("data", (chunk) => {
	buffer += decoder.write(chunk);
	let at = buffer.indexOf("\n");
	while (at !== -1) {
		const line = buffer.slice(0, at).replace(/\r$/, "");
		buffer = buffer.slice(at + 1);
		if (line.length > 0) handle(line);
		at = buffer.indexOf("\n");
	}
});
process.stdin.on("end", () => process.exit(0));

// A ready child exits after the RPC loop is live, so attach/recovery sees a
// normal spawn followed by an unexpected exit (never a startup failure).
if (crashMode === "ready" && shouldCrash()) crashSoon();
