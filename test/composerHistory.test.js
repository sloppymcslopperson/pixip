import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	HISTORY_LIMIT,
	createHistory,
	historyDown,
	historyStorageKey,
	historyUp,
	isBrowsing,
	leaveBrowsing,
	normalizeHistory,
	parseStoredHistory,
	recordEntry,
	resetCursor,
	serializeHistory,
} from "../src/client/composerHistory.js";

describe("composer history model", () => {
	it("keeps entries newest-first, skipping empty and consecutive duplicates, bounded", () => {
		assert.deepEqual(normalizeHistory(["  newest  ", "older", "older", "   ", "", "oldest"], 2), ["newest", "older"]);
		let history = createHistory();
		history = recordEntry(history, "one");
		history = recordEntry(history, "two");
		history = recordEntry(history, "two");
		history = recordEntry(history, "   ");
		history = recordEntry(history, "three");
		assert.deepEqual(history.entries, ["three", "two", "one"]);
		assert.ok(history.entries.length <= HISTORY_LIMIT);
		for (let i = 0; i < 6; i += 1) history = recordEntry(history, `line ${i}`, 4);
		assert.deepEqual(history.entries, ["line 5", "line 4", "line 3", "line 2"]);
	});

	it("does nothing on empty history", () => {
		const empty = createHistory();
		assert.deepEqual(historyUp(empty, "draft"), { model: empty, text: "draft", handled: false });
		assert.deepEqual(historyDown(empty, "draft"), { model: empty, text: "draft", handled: false });
		assert.equal(isBrowsing(empty), false);
	});

	it("walks from draft to newest and older, then back to the saved draft", () => {
		let history = createHistory(["newest", "older", "oldest"]);
		const up1 = historyUp(history, "unsent draft");
		assert.equal(up1.handled, true);
		assert.equal(up1.text, "newest");
		assert.equal(up1.model.draft, "unsent draft");
		history = up1.model;
		const up2 = historyUp(history, "newest");
		assert.equal(up2.text, "older");
		history = up2.model;
		const up3 = historyUp(history, "older");
		assert.equal(up3.text, "oldest");
		history = up3.model;
		const up4 = historyUp(history, "oldest");
		assert.equal(up4.text, "oldest");
		assert.equal(up4.handled, true);
		history = up4.model;
		const down1 = historyDown(history, "oldest");
		assert.equal(down1.text, "older");
		history = down1.model;
		const down2 = historyDown(history, "older");
		assert.equal(down2.text, "newest");
		history = down2.model;
		const down3 = historyDown(history, "newest");
		assert.equal(down3.text, "unsent draft");
		assert.equal(down3.model.cursor, -1);
		assert.equal(down3.model.draft, "");
		history = down3.model;
		assert.equal(isBrowsing(history), false);
		assert.equal(historyDown(history, "unsent draft").handled, false);
	});

	it("typing resets the cursor without losing the stored entries", () => {
		const history = createHistory(["newest", "older"]);
		const recalled = historyUp(history, "draft");
		const edited = resetCursor(recalled.model);
		assert.equal(isBrowsing(edited), false);
		assert.deepEqual(edited.entries, ["newest", "older"]);
		assert.equal(historyUp(edited, "edited draft").text, "newest");
	});

	it("leaving the field restores the draft only while browsing", () => {
		const history = createHistory(["newest"]);
		assert.equal(leaveBrowsing(history), null);
		const recalled = historyUp(history, "my draft");
		const left = leaveBrowsing(recalled.model);
		assert.equal(left.text, "my draft");
		assert.equal(isBrowsing(left.model), false);
	});

	it("round-trips durable entries and ignores malformed storage", () => {
		const raw = serializeHistory(["newest", "older", "older", ""]);
		assert.equal(raw, JSON.stringify(["newest", "older"]));
		assert.deepEqual(parseStoredHistory(raw), ["newest", "older"]);
		assert.deepEqual(parseStoredHistory("not json"), []);
		assert.deepEqual(parseStoredHistory(JSON.stringify({ nope: true })), []);
		assert.deepEqual(parseStoredHistory(JSON.stringify(["a", 7, null, "b"])), ["a", "b"]);
		assert.equal(historyStorageKey("logical-1"), "pixip.composerHistory.logical-1");
	});
});
