import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PanelChannel } from "pixip-panel";

import { compileSurface, type PanelPayload } from "../src/surface.ts";
import { A2UI_TOOL_NAME, createA2uiTool, decodeActionValue, executeA2uiShow } from "../src/tool.ts";
import pixipA2ui from "../src/index.ts";

const SURFACE = {
	format: "tree",
	title: "Confirm",
	dataModel: { name: "Ada" },
	root: {
		component: "Column",
		children: [
			{ component: "Text", text: "Hello" },
			{
				component: "Button",
				child: { component: "Text", text: "Confirm" },
				action: { name: "confirm", context: { name: { path: "/name" } } },
			},
		],
	},
};

const ACTION = {
	name: "confirm",
	surfaceId: "a2ui",
	sourceComponentId: "c2",
	timestamp: "2026-11-22T00:00:00.000Z",
	context: { name: "Ada" },
};

function channelReturning(value: unknown, seen?: { payload?: unknown; opts?: unknown }): PanelChannel {
	return {
		async request(payload, opts) {
			if (seen) {
				seen.payload = payload;
				seen.opts = opts;
			}
			return value;
		},
	};
}

describe("a2ui_show tool execution", () => {
	it("sends the compiled surface, forwards the signal, and returns the parsed action", async () => {
		const seen: { payload?: unknown; opts?: unknown } = {};
		const tool = createA2uiTool({ env: {}, channel: channelReturning(JSON.stringify(ACTION), seen) });
		const controller = new AbortController();
		const result = await tool.execute("call-1", SURFACE as never, controller.signal, undefined, {} as never);
		assert.equal(result.isError, undefined);
		assert.deepEqual(result.details, ACTION);
		assert.equal(result.content[0]?.type, "text");
		assert.equal(result.content[0]?.type === "text" ? result.content[0].text : "", JSON.stringify(ACTION));
		assert.deepEqual(seen.opts, { signal: controller.signal });
		const payload = seen.payload as PanelPayload;
		assert.equal(payload.mode, "a2ui");
		const create = (payload.messages[0] as { createSurface?: Record<string, unknown> }).createSurface;
		assert.equal(create?.["catalogId"], "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json");
		assert.equal(create?.["sendDataModel"], false);
	});

	it("accepts an already-parsed action object from the transport", async () => {
		const tool = createA2uiTool({ env: {}, channel: channelReturning(ACTION) });
		const result = await tool.execute("call-1", SURFACE as never, undefined, undefined, {} as never);
		assert.equal(result.isError, undefined);
		assert.deepEqual(result.details, ACTION);
	});

	it("treats an action named cancel as an error", async () => {
		const tool = createA2uiTool({
			env: {},
			channel: channelReturning(JSON.stringify({ ...ACTION, name: "cancel", context: {} })),
		});
		const result = await tool.execute("call-1", SURFACE as never, undefined, undefined, {} as never);
		assert.equal(result.isError, true);
		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		assert.match(text, /cancelled/i);
	});

	it("treats a cancelled transport flag as an error", () => {
		const result = decodeActionValue({ cancelled: true });
		assert.equal(result.isError, true);
	});

	it("treats a closed panel with no message as an error", async () => {
		const tool = createA2uiTool({ env: {}, channel: channelReturning(undefined) });
		const result = await tool.execute("call-1", SURFACE as never, undefined, undefined, {} as never);
		assert.equal(result.isError, true);
		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		assert.match(text, /closed without an answer/);
	});

	it("reports aborts distinctly from dismissal", async () => {
		const controller = new AbortController();
		const channel: PanelChannel = {
			request(_payload, opts) {
				return new Promise((_resolve, reject) => {
					opts.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
				});
			},
		};
		const tool = createA2uiTool({ env: {}, channel });
		const pending = tool.execute("call-1", SURFACE as never, controller.signal, undefined, {} as never);
		controller.abort();
		const result = await pending;
		assert.equal(result.isError, true);
		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		assert.match(text, /aborted/i);
	});

	it("returns a clear error for transport failures", async () => {
		const channel: PanelChannel = {
			async request() {
				throw new Error("boom");
			},
		};
		const tool = createA2uiTool({ env: {}, channel });
		const result = await tool.execute("call-1", SURFACE as never, undefined, undefined, {} as never);
		assert.equal(result.isError, true);
		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		assert.match(text, /transport failed/);
		assert.match(text, /boom/);
	});

	it("reports invalid action payloads as errors", async () => {
		for (const raw of ["not json", {}, { name: "" }, { name: "go", context: [] }]) {
			const result = decodeActionValue(raw);
			assert.equal(result.isError, true, JSON.stringify(raw));
		}
	});

	it("returns validation failures before touching the panel", async () => {
		let called = false;
		const channel: PanelChannel = {
			async request() {
				called = true;
				return undefined;
			},
		};
		const result = await executeA2uiShow(
			{ format: "tree", title: "", root: { component: "Text", text: "x" } },
			{},
			undefined,
			{ env: {}, channel },
		);
		assert.equal(called, false);
		assert.equal(result.isError, true);
		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		assert.match(text, /title/);
	});

	it("returns unavailable when no panel transport exists", async () => {
		const tool = createA2uiTool({ env: {} });
		const result = await tool.execute("call-1", SURFACE as never, undefined, undefined, {} as never);
		assert.equal(result.isError, true);
		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		assert.match(text, /unavailable/);
		assert.match(text, /questionnaire/);
	});

	it("uses the legacy ctx.ui.panel transport when no channel or env is present", async () => {
		const calls: Array<{ payload: unknown; signal: unknown }> = [];
		const ctx = {
			ui: {
				async panel(payload: unknown, opts?: { signal?: AbortSignal }) {
					calls.push({ payload, signal: opts?.signal });
					return JSON.stringify(ACTION);
				},
			},
		};
		const tool = createA2uiTool({ env: {} });
		const result = await tool.execute("call-1", SURFACE as never, undefined, undefined, ctx as never);
		assert.equal(result.isError, undefined);
		assert.deepEqual(result.details, ACTION);
		assert.equal(calls.length, 1);
		assert.equal((calls[0]?.payload as PanelPayload).mode, "a2ui");
	});
});

describe("a2ui_show registration", () => {
	function fakePi() {
		const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
		const tools: Array<Record<string, unknown>> = [];
		const pi = {
			on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
				handlers.set(event, handler);
			},
			registerTool(tool: Record<string, unknown>) {
				tools.push(tool);
			},
		};
		return { pi, handlers, tools };
	}

	it("registers only on session_start when a panel transport exists, once", () => {
		const originalUrl = process.env["PIXIP_DAEMON_URL"];
		const originalToken = process.env["PIXIP_SESSION_TOKEN"];
		delete process.env["PIXIP_DAEMON_URL"];
		delete process.env["PIXIP_SESSION_TOKEN"];
		try {
			const { pi, handlers, tools } = fakePi();
			pixipA2ui(pi as never);
			const start = handlers.get("session_start");
			assert.ok(start);
			start({ type: "session_start" }, { ui: {}, mode: "tui" });
			assert.equal(tools.length, 0, "TUI host without a panel gets no tool");

			process.env["PIXIP_DAEMON_URL"] = "http://127.0.0.1:8137/";
			process.env["PIXIP_SESSION_TOKEN"] = "token";
			start({ type: "session_start" }, { ui: {}, mode: "rpc" });
			assert.equal(tools.length, 1);
			const tool = tools[0] as Record<string, unknown>;
			assert.equal(tool["name"], A2UI_TOOL_NAME);
			assert.match(String(tool["promptSnippet"] ?? ""), /A2UI/);
			const guidelines = tool["promptGuidelines"] as string[];
			assert.ok(guidelines.some((line) => line.includes("questionnaire")));
			assert.ok(guidelines.some((line) => line.includes("live-only")));
			assert.ok((tool["description"] as string).includes("256 KiB"));

			start({ type: "session_start" }, { ui: {}, mode: "rpc" });
			assert.equal(tools.length, 1, "session_start does not double-register");
		} finally {
			if (originalUrl === undefined) delete process.env["PIXIP_DAEMON_URL"];
			else process.env["PIXIP_DAEMON_URL"] = originalUrl;
			if (originalToken === undefined) delete process.env["PIXIP_SESSION_TOKEN"];
			else process.env["PIXIP_SESSION_TOKEN"] = originalToken;
		}
	});

	it("registers for a host with legacy ctx.ui.panel", () => {
		const originalUrl = process.env["PIXIP_DAEMON_URL"];
		const originalToken = process.env["PIXIP_SESSION_TOKEN"];
		delete process.env["PIXIP_DAEMON_URL"];
		delete process.env["PIXIP_SESSION_TOKEN"];
		try {
			const { pi, handlers, tools } = fakePi();
			pixipA2ui(pi as never);
			const start = handlers.get("session_start");
			assert.ok(start);
			start({ type: "session_start" }, { ui: { panel: async () => undefined }, mode: "rpc" });
			assert.equal(tools.length, 1);
		} finally {
			if (originalUrl === undefined) delete process.env["PIXIP_DAEMON_URL"];
			else process.env["PIXIP_DAEMON_URL"] = originalUrl;
			if (originalToken === undefined) delete process.env["PIXIP_SESSION_TOKEN"];
			else process.env["PIXIP_SESSION_TOKEN"] = originalToken;
		}
	});
});

it("compiles the README example surface", () => {
	const result = compileSurface(SURFACE);
	assert.equal(result.ok, true);
});
