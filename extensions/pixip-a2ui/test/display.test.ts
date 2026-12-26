import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PanelTransportError, type SurfaceChannel, type SurfaceOperation } from "pixip-panel";

import { executeA2uiDisplay, type A2uiDisplaySuccess } from "../src/display.ts";
import { A2UI_TOOL_NAME, createA2uiTool } from "../src/tool.ts";
import { A2UI_PARAMS } from "../src/schema.ts";
import type { PanelPayload } from "../src/surface.ts";
import pixipA2ui from "../src/index.ts";

const SURFACE = {
	operation: "show",
	surfaceId: "deploy",
	format: "tree",
	title: "Deploy",
	dataModel: { env: "staging" },
	root: {
		component: "Column",
		children: [
			{ component: "Text", text: { path: "/env" } },
			{
				component: "Button",
				child: { component: "Text", text: "Deploy" },
				action: { name: "deploy", context: { env: { path: "/env" } } },
			},
		],
	},
};

interface Call {
	operation: SurfaceOperation;
	surfaceId: string;
	payload: unknown;
}

function recordingChannel(onRequest?: (operation: SurfaceOperation, surfaceId: string, payload: unknown) => void): {
	channel: SurfaceChannel;
	calls: Call[];
} {
	const calls: Call[] = [];
	const channel: SurfaceChannel = {
		async request(operation, surfaceId, payload) {
			calls.push({ operation, surfaceId, payload });
			onRequest?.(operation, surfaceId, payload);
		},
	};
	return { channel, calls };
}

function resultText(result: { content?: Array<{ type?: string; text?: string }> }): string {
	const first = result.content?.[0];
	return first?.type === "text" ? (first.text ?? "") : "";
}

describe("a2ui action display show/update/delete", () => {
	it("shows a compiled surface by surfaceId and returns structured details immediately", async () => {
		const { channel, calls } = recordingChannel();
		const tool = createA2uiTool({ surface: { env: {}, channel } });
		const result = await tool.execute(
			"call-1",
			{ action: "display", ...SURFACE } as never,
			undefined,
			undefined,
			{} as never,
		);
		assert.equal(result.isError, undefined);
		const expected: A2uiDisplaySuccess = { ok: true, operation: "show", surfaceId: "deploy" };
		assert.deepEqual(result.details, expected);
		assert.equal(resultText(result), JSON.stringify(expected));
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.operation, "show");
		assert.equal(calls[0]?.surfaceId, "deploy");
		const payload = calls[0]?.payload as PanelPayload;
		assert.equal(payload.mode, "a2ui");
		assert.equal(payload.surfaceId, "deploy");
		const create = (payload.messages[0] as { createSurface?: Record<string, unknown> }).createSurface;
		assert.equal(create?.["catalogId"], "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json");
		assert.equal(create?.["sendDataModel"], false);
	});

	it("keeps format a2ui support and trims the surfaceId", async () => {
		const { channel, calls } = recordingChannel();
		const flat = {
			operation: "show",
			surfaceId: " status ",
			format: "a2ui",
			title: "Status",
			components: [{ id: "root", component: "Text", text: "All good" }],
		};
		const result = await executeA2uiDisplay(flat, undefined, { env: {}, channel });
		assert.equal(result.isError, undefined);
		assert.deepEqual(result.details, { ok: true, operation: "show", surfaceId: "status" });
		assert.equal(calls[0]?.surfaceId, "status");
	});

	it("updates an existing surface with full replacement payload", async () => {
		const { channel, calls } = recordingChannel();
		const update = {
			operation: "update",
			surfaceId: "deploy",
			format: "a2ui",
			title: "Deploy (step 2)",
			components: [{ id: "root", component: "Text", text: "Almost done" }],
		};
		const result = await executeA2uiDisplay(update, undefined, { env: {}, channel });
		assert.equal(result.isError, undefined);
		assert.deepEqual(result.details, { ok: true, operation: "update", surfaceId: "deploy" });
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.operation, "update");
		assert.equal(calls[0]?.surfaceId, "deploy");
		assert.equal((calls[0]?.payload as PanelPayload).title, "Deploy (step 2)");
	});

	it("deletes a surface and treats a missing id as an idempotent success", async () => {
		const { channel, calls } = recordingChannel();
		const result = await executeA2uiDisplay({ operation: "delete", surfaceId: "deploy" }, undefined, {
			env: {},
			channel,
		});
		assert.equal(result.isError, undefined);
		assert.deepEqual(result.details, { ok: true, operation: "delete", surfaceId: "deploy" });
		assert.equal(calls[0]?.operation, "delete");
		assert.equal(calls[0]?.payload, undefined);

		// The hub treats deleting a missing id as success; the tool simply forwards it.
		const again = await executeA2uiDisplay({ operation: "delete", surfaceId: "missing" }, undefined, {
			env: {},
			channel,
		});
		assert.equal(again.isError, undefined);
		assert.deepEqual(again.details, { ok: true, operation: "delete", surfaceId: "missing" });
	});

	it("forwards the abort signal to the surface transport", async () => {
		const seenSignals: Array<AbortSignal | undefined> = [];
		const channel: SurfaceChannel = {
			async request(_operation, _surfaceId, _payload, opts) {
				seenSignals.push(opts.signal);
			},
		};
		const controller = new AbortController();
		const result = await executeA2uiDisplay(SURFACE, controller.signal, { env: {}, channel });
		assert.equal(result.isError, undefined);
		assert.equal(seenSignals[0], controller.signal);
	});
});

describe("a2ui action display validation and limits", () => {
	it("rejects invalid operations and missing surfaceIds before touching the transport", async () => {
		const { channel, calls } = recordingChannel();
		const cases: unknown[] = [
			null,
			[],
			{},
			{ operation: "create", surfaceId: "x" },
			{ operation: "show", format: "tree", title: "T", root: { component: "Text", text: "x" } },
			{ operation: "show", surfaceId: "   ", format: "tree", title: "T", root: { component: "Text", text: "x" } },
			{ operation: "update", surfaceId: "", format: "tree", title: "T", root: { component: "Text", text: "x" } },
			{ operation: "delete" },
			{ operation: "delete", surfaceId: "  " },
			{ operation: "delete", surfaceId: "x".repeat(129) },
			{ operation: "delete", surfaceId: "bad\u0000id" },
		];
		for (const params of cases) {
			const result = await executeA2uiDisplay(params, undefined, { env: {}, channel });
			assert.equal(result.isError, true, JSON.stringify(params));
		}
		assert.equal(calls.length, 0);
	});

	it("returns surface validation failures without calling the transport", async () => {
		const { channel, calls } = recordingChannel();
		const bad = { ...SURFACE, title: "" };
		const result = await executeA2uiDisplay(bad, undefined, { env: {}, channel });
		assert.equal(result.isError, true);
		assert.match(resultText(result), /title/);
		assert.equal(calls.length, 0);
	});

	it("enforces the documented component, depth and payload limits", async () => {
		const { channel, calls } = recordingChannel();

		const many = {
			operation: "show",
			surfaceId: "many",
			format: "a2ui",
			title: "Many",
			components: Array.from({ length: 201 }, (_, index) => ({
				id: index === 0 ? "root" : `c${index}`,
				component: "Text",
				text: `Item ${index}`,
			})),
		};
		const tooMany = await executeA2uiDisplay(many, undefined, { env: {}, channel });
		assert.equal(tooMany.isError, true);
		assert.match(resultText(tooMany), /maximum is 200/);

		let deep: Record<string, unknown> = { component: "Text", text: "leaf" };
		for (let index = 0; index < 21; index += 1) {
			deep = { component: "Column", children: [deep] };
		}
		const tooDeep = await executeA2uiDisplay(
			{ operation: "show", surfaceId: "deep", format: "tree", title: "Deep", root: deep },
			undefined,
			{ env: {}, channel },
		);
		assert.equal(tooDeep.isError, true);
		assert.match(resultText(tooDeep), /depth/i);

		const huge = await executeA2uiDisplay(
			{
				operation: "show",
				surfaceId: "huge",
				format: "a2ui",
				title: "Huge",
				components: [{ id: "root", component: "Text", text: "x".repeat(300 * 1024) }],
			},
			undefined,
			{ env: {}, channel },
		);
		assert.equal(huge.isError, true);
		assert.match(resultText(huge), /256 KiB/);

		assert.equal(calls.length, 0);
	});

	it("documents the limits and blocking/display distinction in the tool description and prompt guidelines", () => {
		const tool = createA2uiTool({ surface: { env: {} } });
		const description = String(tool.description);
		assert.match(description, /200 components/);
		assert.match(description, /depth 20/);
		assert.match(description, /256 KiB/);
		assert.match(description, /16 display surfaces/);
		assert.match(description, /action:"show" \(blocking\)/);
		assert.match(description, /action:"display" \(non-blocking\)/);
		assert.equal(tool.name, A2UI_TOOL_NAME);
		assert.equal(tool.parameters, A2UI_PARAMS);
		const guidelines = tool.promptGuidelines as string[];
		assert.ok(guidelines.some((line) => line.includes("non-blocking")));
		assert.ok(guidelines.some((line) => line.includes("prompt/steer")));
		assert.ok(guidelines.some((line) => line.includes('action:"show"') && line.includes("blocking")));
	});
});

describe("a2ui action display transport failures and unavailable transports", () => {
	it("returns unavailable when no surface transport exists", async () => {
		const tool = createA2uiTool({ surface: { env: {} } });
		const result = await tool.execute(
			"call-1",
			{ action: "display", ...SURFACE } as never,
			undefined,
			undefined,
			{} as never,
		);
		assert.equal(result.isError, true);
		const text = resultText(result);
		assert.match(text, /unavailable/i);
		assert.match(text, /action "display"/);
		assert.match(text, /action "show"/);
	});

	it("does not fall back to legacy ctx.ui.panel", async () => {
		let legacyCalled = false;
		const ctx = {
			ui: {
				async panel() {
					legacyCalled = true;
					return undefined;
				},
			},
		};
		const tool = createA2uiTool({ surface: { env: {} } });
		const result = await tool.execute(
			"call-1",
			{ action: "display", ...SURFACE } as never,
			undefined,
			undefined,
			ctx as never,
		);
		assert.equal(result.isError, true);
		assert.match(resultText(result), /unavailable/i);
		assert.equal(legacyCalled, false);
	});

	it("returns a clear error for transport failures", async () => {
		const { channel } = recordingChannel(() => {
			throw new Error("boom");
		});
		const result = await executeA2uiDisplay(SURFACE, undefined, { env: {}, channel });
		assert.equal(result.isError, true);
		assert.match(resultText(result), /failed/);
		assert.match(resultText(result), /boom/);
	});

	it("explains an update 404 and suggests show", async () => {
		const { channel } = recordingChannel(() => {
			throw new PanelTransportError("http", "panel surface not found (404)", { status: 404 });
		});
		const result = await executeA2uiDisplay({ ...SURFACE, operation: "update" }, undefined, { env: {}, channel });
		assert.equal(result.isError, true);
		const text = resultText(result);
		assert.match(text, /status 404/);
		assert.match(text, /use operation "show"/);
	});

	it("reports an aborted call before touching the transport", async () => {
		const { channel, calls } = recordingChannel();
		const controller = new AbortController();
		controller.abort();
		const result = await executeA2uiDisplay(SURFACE, controller.signal, { env: {}, channel });
		assert.equal(result.isError, true);
		assert.match(resultText(result), /aborted/i);
		assert.equal(calls.length, 0);
	});
});

describe("a2ui registration", () => {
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

	function withEnv(env: Record<string, string | undefined>, fn: () => void): void {
		const keys = ["PIXIP_DAEMON_URL", "PIXIP_SESSION_TOKEN"];
		const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
		for (const key of keys) {
			if (env[key] === undefined) delete process.env[key];
			else process.env[key] = env[key];
		}
		try {
			fn();
		} finally {
			for (const key of keys) {
				if (original[key] === undefined) delete process.env[key];
				else process.env[key] = original[key];
			}
		}
	}

	it("registers the merged tool once when direct surface credentials exist", () => {
		withEnv({ PIXIP_DAEMON_URL: "http://127.0.0.1:8137/", PIXIP_SESSION_TOKEN: "token" }, () => {
			const { pi, handlers, tools } = fakePi();
			pixipA2ui(pi as never);
			const start = handlers.get("session_start");
			assert.ok(start);
			start({ type: "session_start" }, { ui: {}, mode: "rpc" });
			assert.deepEqual(
				tools.map((tool) => tool["name"]),
				[A2UI_TOOL_NAME],
			);
			start({ type: "session_start" }, { ui: {}, mode: "rpc" });
			assert.equal(tools.length, 1, "session_start does not double-register");
		});
	});

	it("registers the merged tool for a host with only legacy ctx.ui.panel", () => {
		withEnv({}, () => {
			const { pi, handlers, tools } = fakePi();
			pixipA2ui(pi as never);
			const start = handlers.get("session_start");
			assert.ok(start);
			start({ type: "session_start" }, { ui: { panel: async () => undefined }, mode: "rpc" });
			assert.deepEqual(
				tools.map((tool) => tool["name"]),
				[A2UI_TOOL_NAME],
			);
		});
	});

	it("registers nothing for a plain TUI host", () => {
		withEnv({}, () => {
			const { pi, handlers, tools } = fakePi();
			pixipA2ui(pi as never);
			const start = handlers.get("session_start");
			assert.ok(start);
			start({ type: "session_start" }, { ui: {}, mode: "tui" });
			assert.equal(tools.length, 0);
		});
	});
});
