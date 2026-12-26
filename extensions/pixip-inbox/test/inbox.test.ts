import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { after, describe, it } from "node:test";

import pixipInbox from "../src/index.ts";
import {
	announceInbox,
	INBOX_TOOL,
	listInbox,
	parseInboxRefInput,
	readInboxMessage,
	runInboxListTool,
	runInboxReadTool,
	runInboxTool,
	runReportTool,
	sendToInbox,
} from "../src/inbox.ts";

interface Captured {
	method: string;
	url: string;
	headers: IncomingMessage["headers"];
	body: Record<string, unknown>;
}

interface TestServer {
	url: string;
	captured: Captured[];
	close: () => Promise<void>;
}

async function server(
	status = 200,
	reply: Record<string, unknown> = { ok: true, message: { id: "abcdef123456", subject: "hello", purpose: "no-rush" } },
): Promise<TestServer> {
	const captured: Captured[] = [];
	const instance = createServer((req: IncomingMessage, res: ServerResponse) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			let body: Record<string, unknown> = {};
			try {
				body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
			} catch {}
			captured.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify(reply));
		});
	});
	await new Promise<void>((resolve) => instance.listen(0, "127.0.0.1", () => resolve()));
	const address = instance.address();
	assert.ok(address && typeof address === "object");
	return {
		url: `http://127.0.0.1:${address.port}/`,
		captured,
		close: () => new Promise<void>((resolve, reject) => instance.close((error) => (error ? reject(error) : resolve()))),
	};
}

const servers: TestServer[] = [];

async function boot(status = 200, reply?: Record<string, unknown>): Promise<TestServer> {
	const instance = await server(status, reply);
	servers.push(instance);
	return instance;
}

after(async () => {
	await Promise.all(servers.splice(0).map((instance) => instance.close()));
});

describe("inbox send", () => {
	it("posts subject, body, purpose, session and token to the hub endpoint", async () => {
		const hub = await boot();
		const result = await sendToInbox(
			{ subject: "  Review  ", body: "the body", purpose: "attention-needed" },
			{
				env: {
					PIXIP_DAEMON_URL: hub.url,
					PIXIP_SESSION_ID: "logical-1",
					PIXIP_INBOX_TOKEN: "secret",
				},
			},
		);
		assert.equal(result.id, "abcdef123456");
		const call = hub.captured[0];
		assert.ok(call);
		assert.equal(call.method, "POST");
		assert.equal(call.url, "/api/inbox");
		assert.equal(call.headers["authorization"], "Bearer secret");
		assert.deepEqual(call.body, {
			subject: "Review",
			body: "the body",
			purpose: "attention-needed",
			sessionId: "logical-1",
		});
	});

	it("forwards reportName when attaching an existing report", async () => {
		const hub = await boot();
		const result = await sendToInbox(
			{ subject: "Review", body: "see report", purpose: "deliverable", reportName: "demo" },
			{ env: { PIXIP_DAEMON_URL: hub.url } },
		);
		assert.equal(result.reportName, "demo");
		assert.equal(hub.captured[0]?.body["reportName"], "demo");
	});

	it("omits the bearer header and session id when the environment is bare", async () => {
		const hub = await boot();
		await sendToInbox({ subject: "hello", body: "body", purpose: "no-rush" }, { env: { PIXIP_DAEMON_URL: hub.url } });
		const call = hub.captured[0];
		assert.ok(call);
		assert.equal("authorization" in call.headers, false);
		assert.equal("sessionId" in call.body, false);
	});

	it("explains a missing PIXIP_DAEMON_URL instead of guessing an address", async () => {
		await assert.rejects(
			() => sendToInbox({ subject: "x", body: "y", purpose: "extra-info" }, { env: {} }),
			/PIXIP_DAEMON_URL is not set/,
		);
	});

	it("validates purpose, subject and body before a request", async () => {
		await assert.rejects(
			() =>
				sendToInbox(
					{ subject: "x", body: "y", purpose: "urgent" as never },
					{ env: { PIXIP_DAEMON_URL: "http://127.0.0.1:1/" } },
				),
			/purpose must be one of/,
		);
		await assert.rejects(
			() => sendToInbox({ subject: "  ", body: "y", purpose: "no-rush" }, { env: {} }),
			/subject is required/,
		);
		await assert.rejects(
			() => sendToInbox({ subject: "x", body: " ", purpose: "no-rush" }, { env: {} }),
			/body is required/,
		);
	});

	it("turns a wrong token into an actionable error", async () => {
		const hub = await boot(401, { error: "inbox token required" });
		await assert.rejects(
			() =>
				sendToInbox(
					{ subject: "x", body: "y", purpose: "no-rush" },
					{ env: { PIXIP_DAEMON_URL: hub.url, PIXIP_INBOX_TOKEN: "wrong" } },
				),
			/rejected PIXIP_INBOX_TOKEN/,
		);
	});

	it("reports an unreachable daemon with the URL and remedy", async () => {
		await assert.rejects(
			() =>
				sendToInbox(
					{ subject: "x", body: "y", purpose: "no-rush" },
					{ env: { PIXIP_DAEMON_URL: "http://127.0.0.1:1/" }, timeoutMs: 500 },
				),
			/could not reach the pixip daemon/,
		);
	});

	it("announces itself so an empty inbox bar can appear, and never throws", async () => {
		const hub = await boot();
		assert.equal(await announceInbox({ env: { PIXIP_DAEMON_URL: hub.url } }), true);
		const call = hub.captured[0];
		assert.ok(call);
		assert.equal(call.method, "POST");
		assert.equal(call.url, "/api/inbox/extension");
		assert.equal("authorization" in call.headers, false);

		const token = await boot();
		await announceInbox({ env: { PIXIP_DAEMON_URL: token.url, PIXIP_INBOX_TOKEN: "secret" } });
		assert.equal(token.captured[0]?.headers["authorization"], "Bearer secret");

		// No daemon URL, or a daemon that is not listening: silently no report.
		assert.equal(await announceInbox({ env: {} }), false);
		assert.equal(await announceInbox({ env: { PIXIP_DAEMON_URL: "http://127.0.0.1:1/" }, timeoutMs: 500 }), false);
	});

	it("posts report actions and turns failures into actionable tool errors", async () => {
		const hub = await boot(200, { ok: true, report: { name: "demo", url: "/reports/demo/", asset: "chart.png" } });
		const added = await runReportTool(
			{ action: "add_asset", name: "demo", path: "/tmp/chart.png" },
			{ env: { PIXIP_DAEMON_URL: hub.url, PIXIP_INBOX_TOKEN: "secret" } },
		);
		assert.equal("isError" in added, false);
		assert.equal(hub.captured[0]?.url, "/api/inbox/reports");
		assert.equal(hub.captured[0]?.headers["authorization"], "Bearer secret");
		assert.deepEqual(hub.captured[0]?.body, { action: "add_asset", name: "demo", path: "/tmp/chart.png" });
		assert.match((added.content[0] as { text: string }).text, /chart\.png/);

		const missing = await runReportTool({ action: "write", name: "demo", html: "<p>x</p>" }, { env: {} });
		assert.equal("isError" in missing && missing.isError, true);
		assert.match((missing.content[0] as { text: string }).text, /PIXIP_DAEMON_URL/);
	});

	it("prints the report help text when called without an action", async () => {
		const help = await runReportTool({}, { env: {} });
		assert.equal("isError" in help, false);
		assert.match((help.content[0] as { text: string }).text, /inbox action "report": manage an HTML report/);
		assert.match((help.content[0] as { text: string }).text, /add_asset/);
	});

	it("returns a tool result, and a tool error instead of throwing", async () => {
		const hub = await boot();
		const success = await runInboxTool(
			{ subject: "hello", body: "body", purpose: "no-rush" },
			{ env: { PIXIP_DAEMON_URL: hub.url } },
		);
		assert.equal("isError" in success, false);
		assert.match((success.content[0] as { text: string }).text, /pixip inbox/);

		const bad = await runInboxTool({ subject: "hello", body: "body", purpose: "no-rush" }, { env: {} });
		assert.equal("isError" in bad && bad.isError, true);
		assert.match((bad.content[0] as { text: string }).text, /PIXIP_DAEMON_URL/);
	});
});

interface RoutedServer {
	url: string;
	captured: Captured[];
	close: () => Promise<void>;
}

async function routedServer(
	handler: (req: IncomingMessage, url: string, body: Record<string, unknown>) => { status?: number; body: unknown },
): Promise<RoutedServer> {
	const captured: Captured[] = [];
	const instance = createServer((req: IncomingMessage, res: ServerResponse) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			let body: Record<string, unknown> = {};
			try {
				body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
			} catch {}
			const url = req.url ?? "";
			captured.push({ method: req.method ?? "", url, headers: req.headers, body });
			const reply = handler(req, url, body);
			res.writeHead(reply.status ?? 200, { "content-type": "application/json" });
			res.end(JSON.stringify(reply.body));
		});
	});
	await new Promise<void>((resolve) => instance.listen(0, "127.0.0.1", () => resolve()));
	const address = instance.address();
	assert.ok(address && typeof address === "object");
	const server: RoutedServer = {
		url: `http://127.0.0.1:${address.port}/`,
		captured,
		close: () => new Promise<void>((resolve, reject) => instance.close((error) => (error ? reject(error) : resolve()))),
	};
	servers.push(server);
	return server;
}

const inboxMessage = {
	id: "abcdef123456",
	subject: "Review the migration",
	body: "the staging build is green",
	purpose: "attention-needed",
	createdAt: "2026-12-25T10:00:00.000Z",
	readAt: null,
	archivedAt: null,
	sender: { logicalId: "logical-1", name: "fix transcript" },
	senderStatus: "idle",
};

describe("inbox tool actions", () => {
	it("registers one inbox tool with send/report/list/read actions", () => {
		const tools: { name: string; description: string; promptGuidelines?: string[] }[] = [];
		const pi = { registerTool: (tool: (typeof tools)[number]) => tools.push(tool) } as never;
		pixipInbox(pi);
		assert.equal(tools.length, 1);
		assert.equal(tools[0]?.name, INBOX_TOOL);
		assert.equal(INBOX_TOOL, "inbox");
		assert.match(tools[0]?.description ?? "", /\[pixip-ref=inbox\/<id>\]/);
		assert.ok(tools[0]?.promptGuidelines?.some((line) => line.includes('action:"read"')));
	});

	it("reports schema validation errors naming the action and fields, without throwing", async () => {
		const tool = registeredTool();
		const unknown = await tool.execute({ action: "frobnicate" });
		assert.equal(unknown.isError, true);
		assert.match(textOf(unknown), /unknown action "frobnicate".*"send", "report", "list" or "read"/);

		const missingSend = await tool.execute({ action: "send", subject: "x" });
		assert.equal(missingSend.isError, true);
		assert.match(textOf(missingSend), /action "send" requires body, purpose/);

		const foreign = await tool.execute({ action: "list", ref: "abc" });
		assert.equal(foreign.isError, true);
		assert.match(textOf(foreign), /action "list" does not accept ref/);

		const missingReport = await tool.execute({ action: "report", reportAction: "write", name: "demo" });
		assert.equal(missingReport.isError, true);
		assert.match(textOf(missingReport), /action "report" reportAction "write" requires html/);

		const badFilter = await tool.execute({ action: "list", filter: "bogus" });
		assert.equal(badFilter.isError, true);
		assert.match(textOf(badFilter), /action "list" filter must be one of/);

		const missingRef = await tool.execute({ action: "read" });
		assert.equal(missingRef.isError, true);
		assert.match(textOf(missingRef), /action "read" requires ref/);
	});

	it("prints help with no action, and report help with action report and no reportAction", async () => {
		const tool = registeredTool();
		const help = await tool.execute({});
		assert.equal("isError" in help, false);
		assert.match(textOf(help), /^inbox: durable messages/);
		const reportHelp = await tool.execute({ action: "report" });
		assert.equal("isError" in reportHelp, false);
		assert.match(textOf(reportHelp), /inbox action "report": manage an HTML report/);
	});

	it("lists summaries with filters, auth and no read mutation", async () => {
		const hub = await routedServer(() => ({
			body: { messages: [inboxMessage], unread: 1, total: 1, limit: 200 },
		}));
		const result = await listInbox(
			{ filter: "unread", purpose: "attention-needed" },
			{ env: { PIXIP_DAEMON_URL: hub.url, PIXIP_INBOX_TOKEN: "secret" } },
		);
		assert.equal(result.messages.length, 1);
		assert.equal(result.messages[0]?.ref, "[pixip-ref=inbox/abcdef123456]");
		assert.equal(result.messages[0]?.read, false);
		assert.equal(result.messages[0]?.archived, false);
		const call = hub.captured[0];
		assert.ok(call);
		assert.equal(call.method, "GET");
		assert.equal(call.url, "/api/inbox?filter=unread&purpose=attention-needed");
		assert.equal(call.headers["authorization"], "Bearer secret");
		assert.equal(hub.captured.length, 1);

		const archived = await routedServer(() => ({ body: { messages: [], unread: 0, total: 0, limit: 200 } }));
		await listInbox({ archived: true, filter: "all" }, { env: { PIXIP_DAEMON_URL: archived.url } });
		assert.equal(archived.captured[0]?.url, "/api/inbox?archived=1&filter=all");

		const tool = await runInboxListTool({}, { env: { PIXIP_DAEMON_URL: hub.url } });
		assert.equal("isError" in tool, false);
		assert.match(textOf(tool), /\[pixip-ref=inbox\/abcdef123456\] Review the migration/);
		assert.match(textOf(tool), /purpose: attention-needed, sender: fix transcript, status: idle/);
	});

	it("reads by full ref tag, bare id and unique prefix, preserving metadata and truncation", async () => {
		const longBody = "x".repeat(5000);
		const hub = await routedServer(() => ({
			body: {
				messages: [{ ...inboxMessage, body: longBody, archivedAt: "2026-12-25T11:00:00.000Z" }],
				deleted: [],
				unread: 0,
				total: 1,
				limit: 200,
			},
		}));
		const byTag = await readInboxMessage(
			{ ref: "[pixip-ref=inbox/abcdef123456]" },
			{ env: { PIXIP_DAEMON_URL: hub.url } },
		);
		assert.equal(byTag.subject, "Review the migration");
		assert.equal(byTag.purpose, "attention-needed");
		assert.equal(byTag.sender.name, "fix transcript");
		assert.equal(byTag.archived, true);
		assert.equal(byTag.truncated, true);
		assert.match(byTag.body, /… truncated \(904 characters omitted\)/);
		assert.equal(hub.captured[0]?.url, "/api/inbox?all=1&filter=all");

		const byBare = await readInboxMessage({ ref: "abcdef123456" }, { env: { PIXIP_DAEMON_URL: hub.url } });
		assert.equal(byBare.id, "abcdef123456");
		const byPrefix = await readInboxMessage({ ref: "abcdef1" }, { env: { PIXIP_DAEMON_URL: hub.url } });
		assert.equal(byPrefix.id, "abcdef123456");

		const tool = await runInboxReadTool(
			{ ref: "[pixip-ref=inbox/abcdef123456]" },
			{ env: { PIXIP_DAEMON_URL: hub.url } },
		);
		assert.equal("isError" in tool, false);
		assert.match(textOf(tool), /subject: Review the migration/);
		assert.match(textOf(tool), /time: 2026-12-25T10:00:00.000Z/);
		assert.match(textOf(tool), /state: archived, unread/);
	});

	it("distinguishes deleted, unknown and ambiguous refs and rejects malformed ones", async () => {
		assert.deepEqual(parseInboxRefInput("[pixip-ref=inbox/abc-1]"), { kind: "inbox", id: "abc-1" });
		assert.deepEqual(parseInboxRefInput(" abc-1 "), { kind: "inbox", id: "abc-1" });
		assert.throws(() => parseInboxRefInput("[pixip-ref=history/s/e]"), /inbox ref, not a history ref/);
		assert.throws(() => parseInboxRefInput("has space"), /must be \[pixip-ref=inbox/);

		const ambiguous = await routedServer(() => ({
			body: {
				messages: [
					{ ...inboxMessage, id: "abc111" },
					{ ...inboxMessage, id: "abc222" },
				],
				deleted: [],
				unread: 0,
				total: 2,
				limit: 200,
			},
		}));
		await assert.rejects(
			() => readInboxMessage({ ref: "abc" }, { env: { PIXIP_DAEMON_URL: ambiguous.url } }),
			/ambiguous; matches abc111, abc222/,
		);

		const deleted = await routedServer(() => ({
			body: {
				messages: [],
				deleted: [{ id: "gone1234", deletedAt: "2026-12-25T10:00:00.000Z" }],
				unread: 0,
				total: 0,
				limit: 200,
			},
		}));
		await assert.rejects(
			() => readInboxMessage({ ref: "[pixip-ref=inbox/gone1234]" }, { env: { PIXIP_DAEMON_URL: deleted.url } }),
			/inbox message gone1234 was deleted/,
		);
		await assert.rejects(
			() => readInboxMessage({ ref: "missing" }, { env: { PIXIP_DAEMON_URL: deleted.url } }),
			/unknown inbox message missing/,
		);

		const tool = await runInboxReadTool({ ref: "missing" }, { env: { PIXIP_DAEMON_URL: deleted.url } });
		assert.equal("isError" in tool && tool.isError, true);
	});

	it("marks read only when markRead is true and turns 401 into an actionable error", async () => {
		const hub = await routedServer((_req, url) => {
			if (url.endsWith("/read")) return { body: { ok: true, read: 1 } };
			return { body: { messages: [inboxMessage], deleted: [], unread: 1, total: 1, limit: 200 } };
		});
		const unread = await readInboxMessage({ ref: "abcdef123456" }, { env: { PIXIP_DAEMON_URL: hub.url } });
		assert.equal(unread.read, false);
		assert.equal(
			hub.captured.some((call) => call.url.endsWith("/read")),
			false,
		);

		const marked = await readInboxMessage(
			{ ref: "abcdef123456", markRead: true },
			{ env: { PIXIP_DAEMON_URL: hub.url, PIXIP_INBOX_TOKEN: "secret" } },
		);
		assert.equal(marked.read, true);
		const readCall = hub.captured.find((call) => call.url.endsWith("/read"));
		assert.ok(readCall);
		assert.equal(readCall.method, "POST");
		assert.equal(readCall.url, "/api/inbox/abcdef123456/read");
		assert.equal(readCall.headers["authorization"], "Bearer secret");

		const denied = await routedServer(() => ({ status: 401, body: { error: "inbox token required" } }));
		await assert.rejects(
			() => listInbox({}, { env: { PIXIP_DAEMON_URL: denied.url, PIXIP_INBOX_TOKEN: "wrong" } }),
			/rejected PIXIP_INBOX_TOKEN/,
		);
		const errorTool = await runInboxListTool({}, { env: {} });
		assert.equal(errorTool.isError, true);
		assert.match(textOf(errorTool), /PIXIP_DAEMON_URL is not set/);
	});
});

function registeredTool() {
	let registered:
		{ execute: (id: string, params: Record<string, unknown>) => Promise<Record<string, unknown>> } | undefined;
	const pi = {
		registerTool: (tool: {
			execute: (id: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;
		}) => {
			registered = tool;
		},
	} as never;
	pixipInbox(pi);
	assert.ok(registered);
	const tool = registered;
	return { execute: (params: Record<string, unknown>) => tool.execute("call-1", params) };
}

function textOf(result: Record<string, unknown>): string {
	const content = result["content"] as { text?: string }[] | undefined;
	return content?.[0]?.text ?? "";
}
