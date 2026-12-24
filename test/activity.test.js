import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	LIVE_OWNER_KEY,
	applyLiveThought,
	createLiveActivity,
	groupEntries,
	isVisibleTool,
	liveToolEnd,
	liveBash,
	liveToolStart,
	liveToolUpdate,
	liveVisibleToolResult,
} from "../src/client/activity.js";

function assistant(id, content, extra = {}) {
	return { id, type: "message", message: { role: "assistant", content, ...extra } };
}

function user(id, text) {
	return { id, type: "message", message: { role: "user", content: [{ type: "text", text }] } };
}

function toolResult(id, callId, toolName, content = "", extra = {}) {
	return {
		id,
		type: "message",
		message: {
			role: "toolResult",
			toolCallId: callId,
			toolName,
			content: Array.isArray(content) ? content : [{ type: "text", text: content }],
			...extra,
		},
	};
}

function bash(id, command, output = "") {
	return { id, type: "message", message: { role: "bashExecution", command, output } };
}

describe("activity visible tool policy", () => {
	it("keeps show_image_to_user visible and elides unknown/future tools by default", () => {
		assert.equal(isVisibleTool("show_image_to_user"), true);
		assert.equal(isVisibleTool("read"), false);
		assert.equal(isVisibleTool("future_tool"), false);
		assert.equal(isVisibleTool(""), false);
		assert.equal(isVisibleTool(undefined), false);
	});
});

describe("activity grouping", () => {
	it("attaches thinking and non-visible tools to the answer that follows them", () => {
		const model = groupEntries([
			user("u1", "do it"),
			assistant("a1", [{ type: "thinking", thinking: "plan" }]),
			assistant("a1b", [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "src/a.js" } }]),
			toolResult("r1", "c1", "read", "contents"),
			assistant("a2", [{ type: "text", text: "done" }], { stopReason: "stop" }),
		]);
		assert.equal(model.owners.length, 1);
		const owner = model.owners[0];
		assert.equal(owner.key, "entry:a2");
		assert.equal(owner.kind, "assistant");
		assert.equal(owner.entryId, "a2");
		assert.deepEqual(
			owner.items.map((item) => item.kind),
			["thinking", "tool"],
		);
		assert.equal(owner.items[0].text, "plan");
		assert.equal(owner.items[1].callId, "c1");
		assert.equal(owner.items[1].summary, "src/a.js");
		assert.equal(owner.items[1].resultEntryId, "r1");
		assert.equal(owner.items[1].output, "contents");
		assert.equal(owner.items[1].error, false);
		// Thinking, call and result entry ids resolve to their owning message/item.
		assert.equal(model.byEntry.get("a1")[0].ownerKey, "entry:a2");
		assert.equal(model.byEntry.get("a1b")[0].itemId, owner.items[1].id);
		assert.equal(model.byEntry.get("r1")[0].itemId, owner.items[1].id);
	});

	it("paints no owner for tool-only/thinking-only assistant messages and no empty bubble", () => {
		const model = groupEntries([
			assistant("a1", [
				{ type: "thinking", thinking: "thinking only" },
				{ type: "toolCall", id: "c1", name: "read", arguments: { path: "x" } },
			]),
			toolResult("r1", "c1", "read", "ok"),
			assistant("a2", [{ type: "text", text: "final" }]),
		]);
		assert.deepEqual(
			model.owners.map((owner) => owner.key),
			["entry:a2"],
		);
		assert.deepEqual(
			model.owners[0].items.map((item) => item.kind),
			["thinking", "tool"],
		);
		assert.equal(model.owners[0].items[1].entryId, "a1");
	});

	it("treats visible tool results as boundaries without duplicating their call", () => {
		const image = {
			id: "r_img",
			type: "message",
			message: {
				role: "toolResult",
				toolCallId: "c_img",
				toolName: "show_image_to_user",
				content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
				details: { path: "/tmp/a.png", bytes: 5 },
			},
		};
		const model = groupEntries([
			assistant("a1", [
				{ type: "thinking", thinking: "before image" },
				{ type: "toolCall", id: "c_img", name: "show_image_to_user", arguments: { path: "/tmp/a.png" } },
			]),
			image,
			assistant("a2", [{ type: "toolCall", id: "c2", name: "read", arguments: { path: "after" } }]),
			assistant("a3", [{ type: "text", text: "after activity" }]),
		]);
		assert.deepEqual(
			model.owners.map((owner) => owner.key),
			["entry:r_img", "entry:a3"],
		);
		const imageOwner = model.owners[0];
		assert.equal(imageOwner.kind, "tool");
		assert.deepEqual(
			imageOwner.items.map((item) => item.kind),
			["thinking"],
		);
		assert.equal(
			imageOwner.items.some((item) => item.kind === "tool" && item.callId === "c_img"),
			false,
		);
		// Activity after the image belongs to the next human message, not earlier prose.
		assert.deepEqual(
			model.owners[1].items.map((item) => item.callId),
			["c2"],
		);
	});

	it("keeps consecutive visible tool boundaries and their own activity separate", () => {
		const visible = (id, callId) => ({
			id,
			type: "message",
			message: { role: "toolResult", toolCallId: callId, toolName: "show_image_to_user", content: [] },
		});
		const model = groupEntries([
			assistant("a1", [
				{ type: "thinking", thinking: "one" },
				{ type: "toolCall", id: "c1", name: "show_image_to_user", arguments: {} },
				{ type: "toolCall", id: "c2", name: "show_image_to_user", arguments: {} },
			]),
			visible("r1", "c1"),
			visible("r2", "c2"),
		]);
		assert.deepEqual(
			model.owners.map((owner) => owner.key),
			["entry:r1", "entry:r2"],
		);
		assert.equal(model.owners[0].items.length, 1);
		assert.equal(model.owners[1].items.length, 0);
	});

	it("combines call and result by toolCallId, handles missing call/result and number order", () => {
		const model = groupEntries([
			assistant("a1", [
				{ type: "toolCall", id: "c1", name: "read", arguments: { path: "one" } },
				{ type: "toolCall", id: "c2", name: "bash", arguments: { command: "ls" } },
			]),
			toolResult("r2", "c2", "bash", "listing", { isError: true }),
			toolResult("r3", "c3", "grep", "late result"),
			assistant("a2", [{ type: "text", text: "answer" }]),
		]);
		assert.equal(model.owners.length, 1);
		const items = model.owners[0].items;
		// Call order is preserved even though r2 ended before r3.
		assert.deepEqual(
			items.map((item) => item.callId),
			["c1", "c2", "c3"],
		);
		assert.equal(items[0].resultMessage, null);
		assert.equal(items[0].summary, "one");
		assert.equal(items[1].error, true);
		assert.equal(items[1].output, "listing");
		assert.equal(items[2].entryId, "r3");
		assert.equal(items[2].resultEntryId, "r3");
		assert.equal(items[2].output, "late result");
	});

	it("handles missing/empty args and skips empty thoughts", () => {
		const model = groupEntries([
			assistant("a1", [
				{ type: "thinking", thinking: "   \n" },
				{ type: "thinking", thinking: "\u001b[31m\u001b[0m" },
				{ type: "toolCall", id: "c1", name: "read" },
			]),
			assistant("a2", [{ type: "text", text: "hi" }]),
		]);
		assert.equal(model.owners[0].key, "entry:a2");
		assert.equal(model.owners[0].items.length, 1);
		assert.equal(model.owners[0].items[0].summary, "");
		assert.equal(model.owners[0].items[0].arguments, null);
	});

	it("gives trailing activity an owner row and user messages close without owning activity", () => {
		const model = groupEntries([
			assistant("a1", [{ type: "text", text: "first" }]),
			assistant("a2", [{ type: "thinking", thinking: "unfinished work" }]),
			user("u2", "next"),
			bash("b1", "echo hi", "hi"),
			assistant("a3", [{ type: "thinking", thinking: "before error" }], {
				stopReason: "error",
				errorMessage: "boom",
			}),
		]);
		assert.deepEqual(
			model.owners.map((owner) => owner.key),
			["entry:a1", `trailing:${model.owners[1].items[0].id}`, "entry:a3"],
		);
		assert.equal(model.owners[1].trailing, true);
		assert.equal(model.owners[1].kind, "trailing");
		assert.equal(model.owners[1].items[0].text, "unfinished work");
		// Bash before the error belongs to the error boundary, not to the user.
		assert.deepEqual(
			model.owners[2].items.map((item) => item.kind),
			["bash", "thinking"],
		);
		assert.equal(model.owners[2].items[0].entryId, "b1");
		assert.equal(model.byEntry.get("b1")[0].ownerKey, "entry:a3");
	});

	it("keeps compaction, branch summaries and custom notes visible without splitting activity", () => {
		const model = groupEntries([
			assistant("a1", [{ type: "thinking", thinking: "one" }]),
			{ id: "c1", type: "compaction", summary: "summary" },
			{ id: "br1", type: "branchSummary", summary: "branch" },
			{ id: "cu1", type: "message", message: { role: "custom", customType: "note", content: "custom" } },
			assistant("a2", [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "x" } }]),
			assistant("a3", [{ type: "text", text: "answer" }]),
		]);
		assert.equal(model.owners.length, 1);
		assert.equal(model.owners[0].key, "entry:a3");
		assert.deepEqual(
			model.owners[0].items.map((item) => item.kind),
			["thinking", "tool"],
		);
	});

	it("keeps keys stable across windowed snapshots and full-entry replacement", () => {
		const entries = [
			user("u1", "go"),
			assistant("a1", [
				{ type: "thinking", thinking: "thought" },
				{ type: "toolCall", id: "c1", name: "read", arguments: { path: "x" } },
			]),
			toolResult("r1", "c1", "read", "old"),
			assistant("a2", [{ type: "text", text: "answer" }]),
		];
		const full = groupEntries(entries);
		const windowed = groupEntries(entries.slice(2));
		const replaced = groupEntries(
			entries.map((entry) => (entry.id === "r1" ? toolResult("r1", "c1", "read", "full text") : entry)),
		);
		assert.equal(windowed.owners.at(-1).key, full.owners.at(-1).key);
		assert.equal(replaced.owners.at(-1).key, full.owners.at(-1).key);
		const fullTool = full.owners.at(-1).items.find((item) => item.kind === "tool");
		const replacedTool = replaced.owners.at(-1).items.find((item) => item.kind === "tool");
		const windowedTool = windowed.owners.at(-1).items.find((item) => item.kind === "tool");
		assert.equal(replacedTool.id, fullTool.id);
		assert.equal(windowedTool.id, fullTool.id);
		assert.match(replacedTool.output, /full text/);
	});
});

describe("live activity helpers", () => {
	it("updates streaming thinking and starts tools in order", () => {
		let live = createLiveActivity();
		assert.equal(live.key, LIVE_OWNER_KEY);
		live = applyLiveThought(live, { text: "thin", active: true, phase: 1 });
		live = applyLiveThought(live, { text: "thinking", active: true, phase: 1 });
		assert.equal(live.items.length, 1);
		assert.equal(live.items[0].kind, "thinking");
		assert.equal(live.items[0].text, "thinking");
		assert.equal(live.items[0].active, true);

		live = liveToolStart(live, { toolCallId: "c1", toolName: "read", args: { path: "x" } });
		live = liveToolStart(live, { toolCallId: "c1", toolName: "read", args: { path: "x" }, summary: "x" });
		assert.equal(live.items.length, 2);
		assert.equal(live.items[1].callId, "c1");
		assert.equal(live.items[1].running, true);
		assert.equal(live.items[1].summary, "x");

		live = liveToolUpdate(live, { toolCallId: "c1", partialResult: { content: [{ type: "text", text: "part" }] } });
		assert.equal(live.items[1].partialOutput, "part");

		live = liveToolEnd(live, {
			toolCallId: "c1",
			toolName: "read",
			result: { content: [{ type: "text", text: "done" }] },
			durationMs: 12,
		});
		assert.equal(live.items[1].running, false);
		assert.equal(live.items[1].output, "done");
		assert.equal(live.items[1].durationMs, 12);
	});

	it("ignores visible tool starts, then resets live when the visible result lands", () => {
		let live = createLiveActivity();
		live = applyLiveThought(live, { text: "before", active: false, phase: 1 });
		live = liveToolStart(live, { toolCallId: "img1", toolName: "show_image_to_user", args: {} });
		assert.equal(live.items.length, 1);
		const { finished, live: next } = liveVisibleToolResult(live, { toolCallId: "img1", resultEntryId: "r_img" });
		assert.equal(finished.key, "entry:r_img");
		assert.equal(finished.items.length, 1);
		assert.equal(finished.items[0].kind, "thinking");
		assert.equal(next.items.length, 0);
	});

	it("upserts bash cards by id and keeps missing tool results", () => {
		let live = createLiveActivity();
		live = liveBash(live, { bashId: "b1", message: { command: "echo", running: true, output: "" } });
		live = liveBash(live, { bashId: "b1", message: { command: "echo", running: false, output: "ok", exitCode: 0 } });
		assert.equal(live.items.length, 1);
		assert.equal(live.items[0].message.output, "ok");
		live = liveToolEnd(live, {
			toolCallId: "orphan",
			toolName: "grep",
			result: { content: [{ type: "text", text: "found" }] },
			isError: true,
		});
		const tool = live.items.find((item) => item.callId === "orphan");
		assert.equal(tool.error, true);
		assert.equal(tool.output, "found");
	});
});
