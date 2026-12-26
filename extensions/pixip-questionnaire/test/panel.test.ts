import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PanelChannel } from "pixip-panel";

import { askWithDialogs, askWithPanel, moreInfoText } from "../src/index.ts";
import { validateQuestions, type Question } from "../src/questions.ts";

function questions(...input: unknown[]): Question[] {
	const parsed = validateQuestions(input);
	assert.equal(parsed.ok, true);
	return parsed.ok ? parsed.questions : [];
}

function queueUi(selects: Array<string | undefined>, inputs: Array<string | undefined> = []) {
	const calls: Array<{ title: string; options: string[]; opts?: unknown }> = [];
	const typed: string[] = [];
	return {
		calls,
		typed,
		select: async (title: string, options: string[], opts?: unknown) => {
			calls.push({ title, options, opts });
			return selects.shift();
		},
		input: async (title: string) => {
			typed.push(title);
			return inputs.shift();
		},
	};
}

describe("askWithPanel", () => {
	const list = questions({ id: "color", prompt: "Color", options: [{ value: "red", label: "Red" }] });

	function channelReturning(value: unknown): PanelChannel {
		return { request: async () => value };
	}

	function askWithChannel(list: Question[], value: unknown) {
		return askWithPanel({}, list, undefined, { env: {}, channel: channelReturning(value) });
	}

	it("sends the surface through the shared channel without a panel timeout and normalizes the action", async () => {
		let receivedPayload: unknown;
		let receivedOpts: unknown;
		const channel: PanelChannel = {
			async request(payload, opts) {
				receivedPayload = payload;
				receivedOpts = opts;
				return JSON.stringify({
					name: "submit",
					context: { answers: { color: { selected: ["red"] } } },
				});
			},
		};
		const result = await askWithPanel({}, list, undefined, { env: {}, channel });
		assert.equal((receivedPayload as { mode?: string }).mode, "a2ui");
		assert.deepEqual(receivedOpts, {});
		assert.equal(result.kind, "answered");
		if (result.kind === "answered") assert.equal(result.answers[0]?.selected[0], "red");
	});

	it("forwards the cancellation signal to the shared channel", async () => {
		const controller = new AbortController();
		let seen: AbortSignal | undefined;
		const result = await askWithPanel({}, list, controller.signal, {
			env: {},
			channel: {
				async request() {
					return undefined;
				},
			},
		});
		const channel: PanelChannel = {
			async request(_payload, opts) {
				seen = opts.signal;
				return { name: "cancel" };
			},
		};
		const cancelled = await askWithPanel({}, list, controller.signal, { env: {}, channel });
		assert.equal(seen, controller.signal);
		assert.deepEqual(result, {
			kind: "lost",
			error: "The questionnaire panel closed without an answer. Ask the question in plain text instead.",
		});
		assert.deepEqual(cancelled, { kind: "cancelled", answers: [] });
	});

	it("treats an explicit cancel action as a dismissal", async () => {
		const result = await askWithChannel(list, { name: "cancel" });
		assert.deepEqual(result, { kind: "cancelled", answers: [] });
	});

	it("reports a closed panel with no message and a failed transport as lost", async () => {
		const closed = await askWithChannel(list, undefined);
		assert.equal(closed.kind, "lost");
		if (closed.kind === "lost") assert.match(closed.error, /closed without an answer/);

		const failed = await askWithPanel({}, list, undefined, {
			env: {},
			channel: {
				async request() {
					throw new Error("boom");
				},
			},
		});
		assert.equal(failed.kind, "lost");
		if (failed.kind === "lost") assert.match(failed.error, /panel channel failed: boom/);
	});

	it("reports a malformed or unsupported action as lost", async () => {
		const result = await askWithChannel(list, { name: "unexpected" });
		assert.equal(result.kind, "lost");
	});

	it("decodes more_info and carries only the other collected answers", async () => {
		const list = questions(
			{ id: "color", prompt: "Pick a color", label: "Color", options: [{ value: "red", label: "Red" }] },
			{ id: "note", prompt: "Anything else?", label: "Notes", widget: "text" },
		);
		const result = await askWithChannel(
			list,
			JSON.stringify({
				name: "more_info",
				context: {
					questionId: "color",
					answers: {
						color: { selected: ["red"] },
						note: { custom: "hello" },
					},
				},
			}),
		);
		assert.equal(result.kind, "more_info");
		if (result.kind === "more_info") {
			assert.equal(result.question.id, "color");
			assert.deepEqual(
				result.answers.map((answer) => answer.id),
				["note"],
			);
			const text = moreInfoText(list, result);
			assert.match(text, /more information about Color/);
			assert.match(text, /"Pick a color"/);
			assert.match(text, /Its options are: 1\. Red/);
			assert.match(text, /wait for the user's reply/);
			assert.match(text, /Already answered:/);
			assert.match(text, /Notes: user wrote: hello/);
			assert.doesNotMatch(text, /Color: user selected/);
		}
	});

	it("rejects more_info for an unknown question", async () => {
		const result = await askWithChannel(list, { name: "more_info", context: { questionId: "nope" } });
		assert.equal(result.kind, "lost");
	});

	it("accepts a partial submit and leaves untouched questions unanswered", async () => {
		const list = questions(
			{ id: "color", prompt: "Color", options: [{ value: "red", label: "Red" }] },
			{ id: "note", prompt: "Note", widget: "text" },
		);
		const result = await askWithChannel(
			list,
			JSON.stringify({
				name: "submit",
				context: { answers: { color: { selected: ["red"], custom: "" } } },
			}),
		);
		assert.equal(result.kind, "answered");
		if (result.kind === "answered") {
			assert.equal(result.answers.length, 1);
			assert.equal(result.answers[0]?.id, "color");
		}
	});

	it("keeps a more-information checkbox as that question's answer on submit", async () => {
		const list = questions(
			{ id: "color", prompt: "Color", options: [{ value: "red", label: "Red" }] },
			{ id: "note", prompt: "Note", widget: "text" },
		);
		const result = await askWithChannel(
			list,
			JSON.stringify({
				name: "submit",
				context: {
					answers: {
						color: { selected: ["red"], custom: "", moreInfo: false },
						note: { selected: [], custom: "", moreInfo: true },
					},
				},
			}),
		);
		assert.equal(result.kind, "answered");
		if (result.kind === "answered") {
			assert.equal(result.answers[0]?.moreInfo, false);
			assert.equal(result.answers[1]?.moreInfo, true);
		}
	});

	it("reports a host without any panel transport as unavailable", async () => {
		const result = await askWithPanel({}, list, undefined, {
			env: {},
			fetch: () => {
				throw new Error("fetch must not run");
			},
		});
		assert.equal(result.kind, "unavailable");
	});

	it("uses the direct pixip channel from env with bearer auth and decodes its value", async () => {
		const calls: Array<{ url: URL; init: RequestInit }> = [];
		const fetchImpl: typeof fetch = async (input, init = {}) => {
			const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
			calls.push({ url, init: init ?? {} });
			return new Response(
				JSON.stringify({
					value: JSON.stringify({
						name: "submit",
						context: { answers: { color: { selected: ["red"] } } },
					}),
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		};
		const result = await askWithPanel({}, list, undefined, {
			env: {
				PIXIP_DAEMON_URL: "http://127.0.0.1:8137/",
				PIXIP_SESSION_TOKEN: "test-token",
			},
			fetch: fetchImpl,
		});
		assert.equal(result.kind, "answered");
		if (result.kind === "answered") assert.equal(result.answers[0]?.selected[0], "red");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.url.href, "http://127.0.0.1:8137/api/extension/ui");
		assert.equal(calls[0]?.init.method, "POST");
		const headers = calls[0]?.init.headers as Record<string, string>;
		assert.equal(headers.authorization, "Bearer test-token");
		assert.equal(headers["content-type"], "application/json");
		const body = JSON.parse(String(calls[0]?.init.body)) as { method: string; payload: { mode?: string } };
		assert.equal(body.method, "panel");
		assert.equal(body.payload.mode, "a2ui");
	});
});

describe("askWithDialogs", () => {
	it("asks a single choice through select", async () => {
		const ui = queueUi(["1. Red"]);
		const result = await askWithDialogs(
			ui,
			questions({ id: "color", prompt: "Color", options: [{ value: "red", label: "Red" }] }),
			undefined,
		);
		assert.equal(result.kind, "answered");
		if (result.kind === "answered") assert.deepEqual(result.answers[0]?.selected, ["red"]);
	});

	it("toggles a multi-select and records Done", async () => {
		const ui = queueUi(["[ ] 1. S", "Done"]);
		const result = await askWithDialogs(
			ui,
			questions({
				id: "sizes",
				prompt: "Sizes",
				multiple: true,
				options: [
					{ value: "s", label: "S" },
					{ value: "m", label: "M" },
				],
			}),
			undefined,
		);
		assert.equal(result.kind, "answered");
		if (result.kind === "answered") assert.deepEqual(result.answers[0]?.selected, ["s"]);
	});

	it("records a custom-only single answer as wasCustom", async () => {
		const ui = queueUi(["Type your own answer"], ["teal"]);
		const result = await askWithDialogs(
			ui,
			questions({ id: "color", prompt: "Color", options: [{ value: "red", label: "Red" }] }),
			undefined,
		);
		assert.equal(result.kind, "answered");
		if (result.kind === "answered") {
			assert.deepEqual(result.answers[0], {
				id: "color",
				selected: [],
				custom: "teal",
				wasCustom: true,
				moreInfo: false,
			});
		}
	});

	it("asks a text widget through input", async () => {
		const ui = queueUi(["Answer here"], ["  hello  "]);
		const result = await askWithDialogs(ui, questions({ id: "note", prompt: "Note", widget: "text" }), undefined);
		assert.equal(result.kind, "answered");
		if (result.kind === "answered") assert.equal(result.answers[0]?.custom, "hello");
	});

	it("keeps More information as that question's answer in a dialog fallback", async () => {
		const list = questions(
			{ id: "color", prompt: "Color", options: [{ value: "red", label: "Red" }] },
			{ id: "note", prompt: "Note", widget: "text" },
		);
		const ui = queueUi(["1. Red", "More information", "Submit answers"]);
		const result = await askWithDialogs(ui, list, undefined);
		assert.equal(result.kind, "answered");
		if (result.kind === "answered") {
			assert.deepEqual(
				result.answers.map((answer) => answer.id),
				["color", "note"],
			);
			assert.equal(result.answers[1]?.moreInfo, true);
		}
	});

	it("cancels when a dialog is dismissed", async () => {
		const ui = queueUi([undefined]);
		const result = await askWithDialogs(
			ui,
			questions({ id: "color", prompt: "Color", options: [{ value: "red", label: "Red" }] }),
			undefined,
		);
		assert.equal(result.kind, "cancelled");
	});

	it("asks every question and reviews before submitting", async () => {
		const ui = queueUi(["1. Red", "Answer here", "Submit answers"], ["later"]);
		const result = await askWithDialogs(
			ui,
			questions(
				{ id: "color", prompt: "Color", options: [{ value: "red", label: "Red" }] },
				{ id: "note", prompt: "Note", widget: "text" },
			),
			undefined,
		);
		assert.equal(result.kind, "answered");
		if (result.kind === "answered") {
			assert.equal(result.answers.length, 2);
			assert.equal(result.answers[1]?.custom, "later");
		}
		assert.match(ui.calls.at(-1)?.title ?? "", /Review/);
	});

	it("hands a typed-text question back to chat on ACP hosts", async () => {
		process.env.PIXIP_QUESTIONNAIRE_TYPED_TEXT = "0";
		try {
			const ui = queueUi(["Answer this in chat"]);
			const result = await askWithDialogs(
				ui,
				questions({ id: "color", prompt: "Color", options: [{ value: "red", label: "Red" }] }),
				undefined,
			);
			assert.equal(result.kind, "deferred");
			if (result.kind === "deferred") assert.deepEqual(result.ids, ["color"]);
		} finally {
			delete process.env.PIXIP_QUESTIONNAIRE_TYPED_TEXT;
		}
	});

	it("hands an add-an-item request back to chat with the current selection", async () => {
		process.env.PIXIP_QUESTIONNAIRE_TYPED_TEXT = "0";
		try {
			const ui = queueUi(["[ ] 1. S", "Add an item in chat"]);
			const result = await askWithDialogs(
				ui,
				questions({
					id: "sizes",
					prompt: "Sizes",
					multiple: true,
					options: [
						{ value: "s", label: "S" },
						{ value: "m", label: "M" },
					],
				}),
				undefined,
			);
			assert.equal(result.kind, "deferred");
			if (result.kind === "deferred") {
				assert.deepEqual(result.adding, { id: "sizes", labels: ["S"] });
				assert.deepEqual(result.answers[0]?.selected, ["s"]);
			}
		} finally {
			delete process.env.PIXIP_QUESTIONNAIRE_TYPED_TEXT;
		}
	});

	it("reports a host without select as unavailable", async () => {
		const result = await askWithDialogs(
			{},
			questions({ id: "color", prompt: "Color", options: [{ value: "red", label: "Red" }] }),
			undefined,
		);
		assert.equal(result.kind, "unavailable");
	});
});
