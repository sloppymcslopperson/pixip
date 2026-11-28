import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

// The store is pure; the activation dispatcher is installed by the composition
// root, so the tests install a recorder instead of a browser.
const {
	MAX_BACKGROUND_BYTES,
	MAX_BACKGROUND_FRAMES,
	appendFrameLog,
	backgroundGap,
	bufferBackgroundFrame,
	configureBackgroundStore,
	isTranscriptFrame,
	isWarm,
	logFrames,
	markSessionCold,
	markSessionWarm,
	resetFrameLog,
	replayBackgroundFrames,
	takeBackgroundFrames,
} = await import("../src/client/backgroundStore.js");
const { createSessionCache, snapshotSession } = await import("../src/client/sessionCache.js");

function cachedEntry() {
	const cache = createSessionCache(4);
	cache.set("s1", snapshotSession({ entries: [{ id: "e1" }] }));
	return { cache, cached: cache.get("s1") };
}

beforeEach(() => {
	configureBackgroundStore({});
});

describe("background gap detection", () => {
	it("treats a rekey and any status that leaves idle as a gap", () => {
		assert.equal(backgroundGap({ t: "opened", rekey: true }), true);
		assert.equal(backgroundGap({ t: "opened" }), false);
		assert.equal(backgroundGap({ t: "status", session: { state: "busy" } }), true);
		assert.equal(backgroundGap({ t: "status", session: { state: "stopped" } }), true);
		assert.equal(backgroundGap({ t: "status", session: { state: "error" } }), true);
		assert.equal(backgroundGap({ t: "status", session: { state: "idle" } }), false);
		assert.equal(backgroundGap({ t: "event", ev: { type: "message_end" } }), false);
		assert.equal(backgroundGap({ t: "footer", footer: {} }), false);
		assert.equal(backgroundGap(null), false);
	});
});

describe("background frame log", () => {
	it("starts cold and only accepts frames once a green park marks it warm", () => {
		const { cache, cached } = cachedEntry();
		assert.equal(isWarm(cached), false);
		assert.equal(bufferBackgroundFrame(cached, { t: "footer" }), false);
		assert.deepEqual(cached.frames, []);

		assert.equal(markSessionWarm(cache, "s1"), true);
		assert.equal(isWarm(cached), true);
		assert.equal(bufferBackgroundFrame(cached, { t: "footer", footer: { a: 1 } }), true);
		assert.deepEqual(
			cached.frames.map((item) => item.frame.t),
			["footer"],
		);
	});

	it("keeps frames verbatim in order for activation replay", () => {
		const { cache, cached } = cachedEntry();
		markSessionWarm(cache, "s1");
		bufferBackgroundFrame(cached, { t: "status", session: { state: "idle" } });
		bufferBackgroundFrame(cached, { t: "event", ev: { type: "message_end" } });
		assert.deepEqual(takeBackgroundFrames(cached), [
			{ t: "status", session: { state: "idle" } },
			{ t: "event", ev: { type: "message_end" } },
		]);
		// Taken atomically: a second activation cannot replay the same frames.
		assert.deepEqual(takeBackgroundFrames(cached), []);
		assert.equal(isWarm(cached), true);
	});

	it("goes cold and drops the log instead of applying a partial delta on overflow", () => {
		const { cache, cached } = cachedEntry();
		markSessionWarm(cache, "s1");
		assert.equal(bufferBackgroundFrame(cached, { t: "a" }, { maxFrames: 2, maxBytes: 1024 }), true);
		assert.equal(bufferBackgroundFrame(cached, { t: "b" }, { maxFrames: 2, maxBytes: 1024 }), true);
		assert.equal(bufferBackgroundFrame(cached, { t: "c" }, { maxFrames: 2, maxBytes: 1024 }), false);
		assert.equal(cached.warm, false);
		assert.deepEqual(cached.frames, []);
		assert.equal(cached.bytes, 0);
	});

	it("keeps a normal turn's large message frames", () => {
		const log = { frames: [], bytes: 0, overflow: false };
		// A fresh session's first user message can be tens of KB; the store must
		// still be warm after one real turn, not fall back on the first frame.
		const big = "x".repeat(36 * 1024);
		assert.equal(appendFrameLog(log, { t: "event", ev: { type: "message_start", message: big } }), true);
		assert.equal(appendFrameLog(log, { t: "event", ev: { type: "message_end", message: big } }), true);
		assert.equal(appendFrameLog(log, { t: "event", ev: { type: "agent_settled" } }), true);
		assert.equal(log.overflow, false);
		assert.equal(log.frames.length, 3);
	});

	it("bounds a long idle park by bytes as well as frame count", () => {
		const { cache, cached } = cachedEntry();
		markSessionWarm(cache, "s1");
		const padding = "x".repeat(80);
		let warm = true;
		for (let index = 0; index < 1000 && warm; index += 1) {
			warm = bufferBackgroundFrame(cached, { t: "event", ev: { text: padding } });
		}
		assert.equal(warm, false);
		assert.ok(cached.bytes === 0 && cached.frames.length === 0);
		assert.ok(MAX_BACKGROUND_FRAMES > 0 && MAX_BACKGROUND_BYTES > 0);
	});

	it("a cold marker keeps the repaint snapshot and clears the buffer", () => {
		const { cache, cached } = cachedEntry();
		markSessionWarm(cache, "s1");
		bufferBackgroundFrame(cached, { t: "footer" });
		assert.equal(markSessionCold(cache, "s1"), true);
		assert.equal(isWarm(cached), false);
		assert.deepEqual(cached.frames, []);
		assert.deepEqual(cached.entries, [{ id: "e1" }]);
	});
});

describe("background activation", () => {
	it("replays the taken frames through the installed adapter", () => {
		const seen = [];
		configureBackgroundStore({ dispatch: (id, frame) => seen.push([id, frame.t]) });
		const { cache, cached } = cachedEntry();
		markSessionWarm(cache, "s1");
		bufferBackgroundFrame(cached, { t: "status", session: { state: "idle" } });
		bufferBackgroundFrame(cached, { t: "event", ev: { type: "message_end" } });
		replayBackgroundFrames("s1", takeBackgroundFrames(cached));
		assert.deepEqual(seen, [
			["s1", "status"],
			["s1", "event"],
		]);
	});

	it("replays nothing from a cold store, so a resume delta cannot race it", () => {
		const seen = [];
		configureBackgroundStore({ dispatch: (id, frame) => seen.push([id, frame.t]) });
		const { cache, cached } = cachedEntry();
		markSessionWarm(cache, "s1");
		bufferBackgroundFrame(cached, { t: "footer" });
		markSessionCold(cache, "s1");
		assert.deepEqual(takeBackgroundFrames(cached), []);
		replayBackgroundFrames("s1", takeBackgroundFrames(cached));
		assert.deepEqual(seen, []);
	});
});

describe("transcript tail", () => {
	it("keeps only frames that paint transcript DOM", () => {
		assert.equal(isTranscriptFrame({ t: "event", ev: { type: "message_end" } }), true);
		assert.equal(isTranscriptFrame({ t: "event", ev: { type: "tool_execution_end" } }), true);
		assert.equal(isTranscriptFrame({ t: "live_thinking", text: "hm" }), true);
		// A replayed dialog would re-open, and compaction_end would re-request.
		assert.equal(isTranscriptFrame({ t: "event", ev: { type: "extension_ui_request" } }), false);
		assert.equal(isTranscriptFrame({ t: "event", ev: { type: "compaction_end" } }), false);
		assert.equal(isTranscriptFrame({ t: "snapshot" }), false);
		assert.equal(isTranscriptFrame(null), false);
	});

	it("copies the live tail into the cached snapshot", () => {
		const tail = { frames: [], bytes: 0, overflow: false };
		appendFrameLog(tail, { t: "event", ev: { type: "message_end" } });
		const cached = snapshotSession({ entries: [], tail });
		appendFrameLog(tail, { t: "event", ev: { type: "message_end" } });
		assert.equal(cached.tail.frames.length, 1, "cache and live log cannot alias");
		assert.deepEqual(logFrames(cached.tail), [{ t: "event", ev: { type: "message_end" } }]);
	});

	it("stays cold when the tail overflowed so the delta repaints the pane", () => {
		const cache = createSessionCache(2);
		const tail = { frames: [], bytes: 0, overflow: false };
		assert.equal(appendFrameLog(tail, { t: "a" }, { maxFrames: 1, maxBytes: 1024 }), true);
		assert.equal(appendFrameLog(tail, { t: "b" }, { maxFrames: 1, maxBytes: 1024 }), false);
		assert.equal(tail.overflow, true);
		cache.set("s1", snapshotSession({ entries: [], tail }));
		assert.equal(markSessionWarm(cache, "s1"), false);
		assert.equal(isWarm(cache.get("s1")), false);
	});

	it("resets a log so a route change cannot duplicate the tail", () => {
		const log = { frames: [], bytes: 0, overflow: true };
		appendFrameLog(log, { t: "event", ev: { type: "message_end" } });
		resetFrameLog(log);
		assert.deepEqual(log, { frames: [], bytes: 0, overflow: false });
	});
});
