import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	ACTIVITY_MODE_KEY,
	LIVE_OWNER_KEY,
	activityCounts,
	activitySummaryParts,
	applyLiveThought,
	createLiveActivity,
	groupEntries,
	hasVisibleTranscriptEntries,
	isVisibleTool,
	liveToolEnd,
	liveBash,
	liveOwnerFrom,
	liveToolStart,
	liveToolUpdate,
	liveVisibleToolResult,
	hasElidedSearchFields,
	parseActivityMode,
	resolveActivityItem,
	splitFinalTrailingOwner,
	trailingOwnerKey,
} from "../src/client/activity.js";
import {
	activityRowHtml,
	activityRowInnerHtml,
	activitySummaryText,
	activityTrailingHtml,
	activityWrenchButtonHtml,
} from "../src/client/render.js";

function assistant(id, content, extra = {}) {
	return { id, type: "message", message: { role: "assistant", content, ...extra } };
}

function user(id, text, extra = {}) {
	return { id, type: "message", message: { role: "user", content: [{ type: "text", text }], ...extra } };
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

describe("visible transcript window detection", () => {
	it("ignores windows made only of elided thinking, tool and bash activity", () => {
		assert.equal(
			hasVisibleTranscriptEntries([
				assistant("a1", [{ type: "thinking", thinking: "plan" }]),
				assistant("a2", [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "x" } }]),
				toolResult("r1", "c1", "read", "contents"),
				bash("b1", "echo ok", "ok"),
			]),
			false,
		);
	});

	it("notices visible answers, user prompts, errors, image cards and boundaries", () => {
		assert.equal(hasVisibleTranscriptEntries([user("u1", "hello")]), true);
		assert.equal(hasVisibleTranscriptEntries([assistant("a1", [{ type: "text", text: "answer" }])]), true);
		assert.equal(
			hasVisibleTranscriptEntries([assistant("a1", [], { stopReason: "error", errorMessage: "provider failed" })]),
			true,
		);
		assert.equal(
			hasVisibleTranscriptEntries([
				assistant("a1", [{ type: "toolCall", id: "c1", name: "show_image_to_user", arguments: {} }]),
				toolResult("r1", "c1", "show_image_to_user", "caption"),
			]),
			true,
		);
		assert.equal(hasVisibleTranscriptEntries([{ id: "c1", type: "compaction", summary: "snapshot" }]), true);
	});
});

describe("snapshot live seeding split", () => {
	it("detaches only the final trailing owner and routes its search hits to live", () => {
		const model = groupEntries([
			assistant("a1", [{ type: "text", text: "first" }]),
			assistant("a2", [{ type: "thinking", thinking: "early trailing" }]),
			user("u2", "next"),
			assistant("a3", [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "x" } }]),
		]);
		assert.equal(model.owners.length, 3);
		assert.equal(model.owners[1].trailing, true);
		assert.equal(model.owners[2].trailing, true);
		const split = splitFinalTrailingOwner(model);
		assert.deepEqual(
			split.model.owners.map((owner) => owner.key),
			[model.owners[0].key, model.owners[1].key],
		);
		assert.deepEqual(
			split.items.map((item) => item.id),
			[model.owners[2].items[0].id],
		);
		assert.equal(split.model.ownerByKey.has(model.owners[2].key), false);
		assert.equal(split.model.byEntry.get("a3")[0].ownerKey, LIVE_OWNER_KEY);
		// Earlier trailing activity stays in the snapshot model untouched and resolvable.
		assert.equal(split.model.owners[1].items[0].text, "early trailing");
		assert.equal(split.model.ownerByKey.get(model.owners[1].key), split.model.owners[1]);
	});

	it("returns the model unchanged when the final owner is not trailing", () => {
		const model = groupEntries([assistant("a1", [{ type: "text", text: "answer" }])]);
		const split = splitFinalTrailingOwner(model);
		assert.equal(split.model, model);
		assert.equal(split.items, null);
	});
});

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

	it("registers trailing owners in ownerByKey and keys steer boundaries by user timestamp", () => {
		const model = groupEntries([
			user("u1", "go", { timestamp: 1000 }),
			assistant("a1", [{ type: "thinking", thinking: "pre steer" }]),
			user("u2", "change direction", { timestamp: 2000 }),
			assistant("a2", [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "x" } }]),
			user("u3", "stop", { timestamp: 3000 }),
		]);
		assert.deepEqual(
			model.owners.map((owner) => owner.key),
			["trailing-before:2000", "trailing-before:3000"],
		);
		for (const owner of model.owners) {
			assert.equal(owner.trailing, true);
			assert.equal(owner.entryId, null);
			assert.equal(model.ownerByKey.get(owner.key), owner);
		}
		assert.equal(model.byEntry.get("a1")[0].ownerKey, "trailing-before:2000");
		const hit = resolveActivityItem(model, { id: "a1", fields: ["thinking"] });
		assert.equal(hit.ownerKey, "trailing-before:2000");
		assert.equal(hit.kind, "thinking");
	});

	it("computes matching trailing keys for live and snapshot tool items", () => {
		assert.equal(trailingOwnerKey({ timestamp: 42 }), "trailing-before:42");
		assert.equal(trailingOwnerKey({ item: { id: "live:tool:c1" } }), "trailing:tool:c1");
		assert.equal(trailingOwnerKey({ item: { id: "tool:c1" } }), "trailing:tool:c1");
		assert.equal(trailingOwnerKey({}), "trailing:end");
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

	it("keeps one seeded snapshot tool when a live start and end replay for its callId", () => {
		let live = createLiveActivity();
		live = {
			...live,
			items: [
				{
					id: "tool:c1",
					kind: "tool",
					entryId: "a1",
					resultEntryId: null,
					callId: "c1",
					name: "read",
					arguments: { path: "x" },
					summary: "x",
					output: "",
					partialOutput: "",
					resultMessage: null,
					error: false,
					durationMs: null,
					running: false,
					live: true,
				},
			],
		};
		live = liveToolStart(live, { toolCallId: "c1", toolName: "read", args: { path: "y" } });
		assert.equal(live.items.length, 1);
		assert.equal(live.items[0].id, "tool:c1");
		assert.equal(live.items[0].running, true);
		assert.equal(live.items[0].summary, "y");
		live = liveToolEnd(live, {
			toolCallId: "c1",
			toolName: "read",
			result: { content: [{ type: "text", text: "done" }] },
			durationMs: 5,
		});
		assert.equal(live.items.length, 1);
		assert.equal(live.items[0].id, "tool:c1");
		assert.equal(live.items[0].output, "done");
		assert.equal(live.items[0].running, false);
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

describe("activity affordance", () => {
	it("parses the persisted mode with icons as the default and exports its key", () => {
		assert.equal(ACTIVITY_MODE_KEY, "pixip.activityAffordance");
		assert.equal(parseActivityMode("summary"), "summary");
		assert.equal(parseActivityMode("icons"), "icons");
		assert.equal(parseActivityMode(null), "icons");
		assert.equal(parseActivityMode("bogus"), "icons");
	});

	it("counts and summarizes activity items", () => {
		const items = [
			{ id: "t1", kind: "thinking", text: "plan" },
			{ id: "c1", kind: "tool", name: "read", summary: "a.js", running: false, durationMs: 4 },
			{ id: "c2", kind: "tool", name: "grep", running: true },
			{ id: "b1", kind: "bash", message: { command: "npm test", running: false, exitCode: 0 } },
		];
		assert.deepEqual(activityCounts(items), { thinking: 1, tool: 2, bash: 1 });
		assert.deepEqual(activitySummaryParts(items), ["made with 2 tool calls", "bash"]);
		assert.equal(activitySummaryText(items), "made with 2 tool calls");
		assert.equal(activitySummaryText(items, { live: true }), "agent is working · made 2 tool calls · bash");
		assert.equal(activitySummaryText([], { live: true }), "agent is working");
		assert.equal(activitySummaryText([{ id: "t1", kind: "thinking", text: "plan" }]), "activity");
		assert.equal(activitySummaryText([{ id: "c1", kind: "tool", name: "read" }]), "made with 1 tool call");
	});

	it("renders wrapping icon chips with labels, status and selected state", () => {
		const items = [
			{ id: "t1", kind: "thinking", text: "plan", active: false },
			{ id: "c1", kind: "tool", name: "read", summary: "a.js", running: true },
			{ id: "b1", kind: "bash", message: { command: "ls", running: false, exitCode: 1 } },
		];
		const html = activityRowHtml("entry:e1", items, { mode: "icons", selected: true, anchor: "e1" });
		assert.match(html, /class="activity-row selected"/);
		assert.match(html, /data-activity-owner="entry:e1"/);
		assert.match(html, /data-activity-anchor="e1"/);
		assert.match(html, /data-activity-item="t1"/);
		assert.match(html, /aria-label="thinking: plan"/);
		assert.match(html, />thinking</);
		assert.match(html, />read…</);
		assert.match(html, /title="bash: ls · exit 1"/);
		assert.match(html, /aria-pressed="true"/);
		assert.match(html, /class="activity-chip bash error"/);
	});

	it("renders one summary button, or a working chip for an empty live turn", () => {
		const items = [{ id: "c1", kind: "tool", name: "read", running: true }];
		const summary = activityRowInnerHtml("live", items, { mode: "summary", live: true });
		assert.match(summary, /class="activity-summary"/);
		assert.match(summary, />agent is working · made 1 tool call</);
		assert.equal(activityRowInnerHtml("entry:e1", [], { mode: "icons" }), "");
		assert.match(activityRowHtml("live", [], { mode: "icons", live: true }), /working…/);
		assert.equal(activityRowHtml("entry:e1", [], { mode: "summary" }), "");
	});

	it("renders a wrench count button and trailing wrench affordance", () => {
		const items = [
			{ id: "t1", kind: "thinking", text: "plan" },
			{ id: "c1", kind: "tool", name: "read" },
			{ id: "c2", kind: "tool", name: "grep" },
		];
		const button = activityWrenchButtonHtml("entry:e1", items, { selected: true });
		assert.match(button, /class="activity-wrench selected"/);
		assert.match(button, /data-activity-owner="entry:e1"/);
		assert.match(button, />🔧 2</);
		assert.match(button, /aria-label="Activity: 2 tool calls"/);
		assert.match(activityTrailingHtml("live-trailing:1", items), /class="activity-trailing"/);
	});
});

describe("live temp-row owner transitions", () => {
	it("freezes current items into an answer owner and resets cleanly", () => {
		let live = applyLiveThought(createLiveActivity(), { text: "plan", active: false, phase: 1 });
		live = liveToolStart(live, { toolCallId: "c1", toolName: "read", args: { path: "x" } });
		const owner = liveOwnerFrom(live, { key: "live-answer:1", kind: "assistant", timestamp: 1 });
		assert.equal(owner.key, "live-answer:1");
		assert.equal(owner.kind, "assistant");
		assert.equal(owner.timestamp, 1);
		assert.equal(owner.items.length, 2);
		assert.equal(owner.trailing, undefined);
		// Snapshot/update after the freeze does not mutate the owned list.
		const next = liveToolEnd(live, { toolCallId: "c1", toolName: "read", result: { content: [] } });
		assert.notEqual(next.items[1], owner.items[1]);
		assert.equal(owner.items[1].running, true);
	});

	it("marks a settled turn with no human message as a trailing owner", () => {
		let live = liveBash(createLiveActivity(), { bashId: "b1", message: { command: "ls", output: "" } });
		live = applyLiveThought(live, { text: "why", active: false, phase: 1 });
		const owner = liveOwnerFrom(live, { key: "live-trailing:3", kind: "trailing", trailing: true });
		assert.equal(owner.trailing, true);
		assert.equal(owner.entryId, null);
		assert.equal(owner.items.length, 2);
		assert.equal(createLiveActivity().items.length, 0);
	});
});

describe("search hit activity routing", () => {
	const model = groupEntries([
		assistant("a1", [
			{ type: "thinking", thinking: "needle thought about login" },
			{ type: "text", text: "visible answer" },
		]),
		assistant("a2", [
			{ type: "toolCall", id: "c1", name: "read", arguments: { path: "alpha.js" } },
			{ type: "toolCall", id: "c2", name: "grep", arguments: { pattern: "beta" } },
		]),
		toolResult("r1", "c1", "read", "alpha output"),
		toolResult("r2", "c2", "grep", "beta output"),
		assistant("a3", [{ type: "text", text: "done" }]),
		bash("b1", "echo gamma", "gamma"),
		assistant("a4", [{ type: "text", text: "after bash" }]),
	]);

	it("recognises elided fields only when thinking/tool/bash content is hit", () => {
		assert.equal(hasElidedSearchFields({ fields: ["text"] }), false);
		assert.equal(hasElidedSearchFields({ fields: ["meta"] }), false);
		assert.equal(hasElidedSearchFields({ fields: ["text", "thinking"] }), true);
		assert.equal(hasElidedSearchFields({ fields: ["tool-call"] }), true);
		assert.equal(hasElidedSearchFields({ fields: ["tool-result"] }), true);
		assert.equal(hasElidedSearchFields({ fields: ["bash"] }), true);
	});

	it("routes thinking, tool and bash hits to their owning message/item", () => {
		const thinking = resolveActivityItem(model, {
			id: "a1",
			fields: ["thinking"],
			snippets: [{ field: "thinking", text: "…needle thought about login…" }],
		});
		assert.equal(thinking.ownerKey, "entry:a1");
		assert.equal(thinking.kind, "thinking");

		const mixed = resolveActivityItem(model, { id: "a1", fields: ["text", "thinking"] });
		assert.equal(mixed.kind, "thinking");

		const tool = resolveActivityItem(model, {
			id: "a2",
			fields: ["tool-call"],
			snippets: [{ field: "tool-call", text: "grep\nbeta" }],
		});
		assert.equal(tool.ownerKey, "entry:a3");
		assert.equal(tool.kind, "tool");
		assert.equal(tool.item.callId, "c2");

		const toolResult = resolveActivityItem(model, {
			id: "r1",
			fields: ["tool-result"],
			snippets: [{ field: "tool-result", text: "read\nalpha output" }],
		});
		assert.equal(toolResult.ownerKey, "entry:a3");
		assert.equal(toolResult.item.callId, "c1");

		const bashHit = resolveActivityItem(model, {
			id: "b1",
			fields: ["bash"],
			snippets: [{ field: "bash", text: "echo gamma\ngamma" }],
		});
		assert.equal(bashHit.ownerKey, "entry:a4");
		assert.equal(bashHit.kind, "bash");
	});

	it("returns null for visible-only or unloaded entries", () => {
		assert.equal(resolveActivityItem(model, { id: "a1", fields: ["text"] }), null);
		assert.equal(resolveActivityItem(model, { id: "outside", fields: ["thinking"] }), null);
		assert.equal(resolveActivityItem(null, { id: "a1", fields: ["thinking"] }), null);
	});
});
