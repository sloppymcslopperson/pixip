import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

// The store is pure; the activation dispatcher is installed by the composition
// root, so the tests install a recorder instead of a browser.
const {
	MAX_BACKGROUND_BYTES,
	MAX_BACKGROUND_FRAMES,
	backgroundGap,
	bufferBackgroundFrame,
	configureBackgroundStore,
	isWarm,
	markSessionCold,
	markSessionWarm,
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
