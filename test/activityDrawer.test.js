import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	closeDrawerState,
	createDrawerState,
	drawerStatusText,
	isDrawerFollowing,
	openDrawerState,
	rekeyDrawerState,
	resetLiveDrawerState,
	scrollDrawerState,
	toggleDrawerItem,
} from "../src/client/activityDrawerModel.js";
import { activityItemHtml } from "../src/client/render.js";

const metrics = (scrollTop, scrollHeight = 500, clientHeight = 200) => ({ scrollTop, scrollHeight, clientHeight });

describe("activity drawer state", () => {
	it("opens live owners in follow mode and historical owners without follow", () => {
		let state = createDrawerState();
		assert.equal(state.open, false);
		assert.equal(isDrawerFollowing(state), false);
		state = openDrawerState(state, "entry:a1");
		assert.equal(state.open, true);
		assert.equal(state.ownerKey, "entry:a1");
		assert.equal(state.live, false);
		assert.equal(state.follow, false);
		assert.equal(isDrawerFollowing(state), false);
		state = openDrawerState(state, "live", { live: true });
		assert.equal(state.live, true);
		assert.equal(state.follow, true);
		assert.equal(isDrawerFollowing(state), true);
		state = closeDrawerState(state);
		assert.equal(state.open, false);
		assert.equal(state.ownerKey, null);
		assert.equal(isDrawerFollowing(state), false);
	});

	it("pauses follow when a live reader scrolls up and resumes at the bottom", () => {
		let state = openDrawerState(createDrawerState(), "live", { live: true });
		assert.equal(isDrawerFollowing(state), true);
		// Scrolled up: follow pauses.
		state = scrollDrawerState(state, metrics(20));
		assert.equal(state.atBottom, false);
		assert.equal(isDrawerFollowing(state), false);
		// Back at the bottom: follow resumes.
		state = scrollDrawerState(state, metrics(300));
		assert.equal(state.atBottom, true);
		assert.equal(isDrawerFollowing(state), true);
		// Historical owners never follow.
		const history = openDrawerState(createDrawerState(), "entry:a1");
		const scrolled = scrollDrawerState(history, metrics(300));
		assert.equal(scrolled.follow, false);
	});

	it("stops following and keeps the drawer open with message sent on live rekey", () => {
		let state = openDrawerState(createDrawerState(), "live", { live: true });
		state = rekeyDrawerState(state, "live", "live-answer:1");
		assert.equal(state.open, true);
		assert.equal(state.ownerKey, "live-answer:1");
		assert.equal(state.live, false);
		assert.equal(state.follow, false);
		assert.equal(state.messageSent, true);
		assert.equal(drawerStatusText(state, 2), "message sent");
		// A historical drawer is not hijacked by an unrelated live turn end.
		const history = openDrawerState(createDrawerState(), "entry:a1");
		const same = rekeyDrawerState(history, "live", "live-answer:1");
		assert.equal(same, history);
	});

	it("resets follow and the sent state when a visible tool boundary resets live", () => {
		let state = openDrawerState(createDrawerState(), "live", { live: true });
		state = { ...state, follow: false, atBottom: false, messageSent: true };
		state = resetLiveDrawerState(state);
		assert.equal(state.open, true);
		assert.equal(state.live, true);
		assert.equal(state.follow, true);
		assert.equal(state.atBottom, true);
		assert.equal(state.messageSent, false);
		const history = openDrawerState(createDrawerState(), "entry:a1");
		assert.equal(resetLiveDrawerState(history), history);
	});

	it("toggles expanded entries and reports status text", () => {
		let state = openDrawerState(createDrawerState(), "entry:a1");
		state = toggleDrawerItem(state, "tool:c1", true);
		assert.equal(state.expanded.has("tool:c1"), true);
		state = toggleDrawerItem(state, "tool:c1", false);
		assert.equal(state.expanded.has("tool:c1"), false);
		assert.equal(drawerStatusText(state, 1), "1 activity");
		assert.equal(drawerStatusText(state, 3), "3 activities");
		assert.equal(drawerStatusText(createDrawerState(), 0), "");
		assert.equal(drawerStatusText(openDrawerState(createDrawerState(), "live", { live: true }), 0), "agent is working");
	});
});

describe("activity drawer entries", () => {
	it("reuses thinking, tool and bash collapsible rendering in item order", () => {
		const thinking = activityItemHtml(
			{ id: "thinking:e1:0", kind: "thinking", entryId: "e1", text: "line one\nline two", active: false },
			{ open: true },
		);
		assert.match(thinking, /data-activity-item="thinking:e1:0"/);
		assert.match(thinking, /thinking-indicator done" open>/);
		assert.match(thinking, /line one\nline two/);

		const tool = activityItemHtml(
			{
				id: "tool:c1",
				kind: "tool",
				entryId: "a1",
				resultEntryId: "r1",
				callId: "c1",
				name: "read",
				summary: "a.js",
				output: "ok",
				resultMessage: { content: [] },
				error: true,
				durationMs: 12,
			},
			{ open: false },
		);
		assert.match(tool, /class="activity-entry tool-entry"/);
		assert.match(tool, /class="tool error"/);
		assert.match(tool, /data-call="c1"/);
		assert.match(tool, /12ms/);
		assert.match(tool, /<pre class="tool-out">ok<\/pre>/);

		const partial = activityItemHtml({
			id: "live:tool:c2",
			kind: "tool",
			callId: "c2",
			name: "grep",
			summary: "needle",
			partialOutput: "<raw>",
			running: true,
		});
		assert.match(partial, /activity-entry tool-entry running/);
		assert.match(partial, /&lt;raw&gt;/);

		const bash = activityItemHtml({
			id: "bash:b1:0",
			kind: "bash",
			entryId: "b1",
			message: { command: "npm test", output: "all green", exitCode: 0 },
		});
		assert.match(bash, /class="bash-disclosure"/);
		assert.match(bash, /bash · exit 0/);
		assert.match(bash, /npm test/);
		assert.match(bash, /all green/);
		assert.doesNotMatch(bash, /bash-abort/);

		const runningBash = activityItemHtml({
			id: "live:bash:b2",
			kind: "bash",
			bashId: "b2",
			message: { command: "sleep 30", output: "", running: true },
		});
		assert.match(runningBash, /bash · running…/);
		assert.match(runningBash, /class="bash-abort"/);
	});

	it("renders the complete call arguments from a drawer item", () => {
		const command = `echo "${"y".repeat(120)}"\nsecond line`;
		const bash = activityItemHtml(
			{
				id: "tool:c1",
				kind: "tool",
				callId: "c1",
				name: "bash",
				summary: "echo",
				arguments: { command },
				output: "done",
			},
			{ open: true },
		);
		assert.match(bash, /class="tool-section-label">call</);
		assert.match(bash, /class="tool-section-label">output</);
		assert.ok(bash.includes("y".repeat(120)));
		assert.ok(bash.includes("\nsecond line"));
		const read = activityItemHtml({
			id: "tool:c2",
			kind: "tool",
			callId: "c2",
			name: "read",
			arguments: { path: "/tmp/a.js", limit: 5 },
			output: "ok",
		});
		assert.ok(read.includes("path: /tmp/a.js\nlimit: 5"));
	});

	it("adds load full for truncated thinking/tool/bash entries using their entry ids", () => {
		const thinking = activityItemHtml({
			id: "thinking:e1:0",
			kind: "thinking",
			entryId: "e1",
			text: "partial",
			truncated: true,
		});
		assert.match(thinking, /class="load-full activity-load-full" data-entry="e1"/);
		const tool = activityItemHtml({
			id: "tool:c1",
			kind: "tool",
			entryId: "a1",
			resultEntryId: "r1",
			callId: "c1",
			name: "read",
			resultMessage: { content: [] },
			resultTruncated: true,
		});
		assert.match(tool, /data-entry="r1"/);
		const bash = activityItemHtml({
			id: "bash:b1:0",
			kind: "bash",
			entryId: "b1",
			message: { command: "ls", output: "x" },
			truncated: true,
		});
		assert.match(bash, /data-entry="b1"/);
		// Completed result replaces the truncated result flag: no stale button.
		const loaded = activityItemHtml({
			id: "tool:c1",
			kind: "tool",
			entryId: "a1",
			resultEntryId: "r1",
			callId: "c1",
			name: "read",
			resultMessage: { content: [] },
			resultTruncated: false,
		});
		assert.equal(loaded.includes("load full"), false);
	});
});
