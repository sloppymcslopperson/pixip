import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	activeDisplaySurface,
	applyDisplayActive,
	applyDisplayDelete,
	applyDisplayFrame,
	applyDisplayReset,
	applyDisplayShow,
	applyDisplayState,
	copyDisplayState,
	createDisplayState,
	displaySurfaceLabel,
} from "../src/client/displayState.js";

const surface = (surfaceId, title = surfaceId, extra = {}) => ({
	surfaceId,
	payload: { title, mode: "a2ui", messages: [] },
	...extra,
});

describe("display surface state", () => {
	it("replaces the cache from a reset frame and picks a valid active id", () => {
		const state = createDisplayState();
		applyDisplayReset(state, {
			surfaces: [surface("b", "Beta"), surface("a", "Alpha"), surface("a", "Duplicate")],
			activeId: "a",
		});
		assert.deepEqual(
			state.surfaces.map((item) => item.surfaceId),
			["b", "a"],
		);
		assert.equal(state.activeId, "a");
		assert.equal(activeDisplaySurface(state)?.surfaceId, "a");

		applyDisplayReset(state, { surfaces: [surface("b")], activeId: "missing" });
		assert.equal(state.activeId, "b");
		applyDisplayReset(state, { surfaces: [], activeId: "missing" });
		assert.equal(state.activeId, null);
	});

	it("upserts on show, deletes with fallback, and moves the selected surface to MRU front", () => {
		const state = createDisplayState();
		applyDisplayShow(state, { surface: surface("a", "Alpha"), activeId: "a" });
		applyDisplayShow(state, { surface: surface("b", "Beta"), activeId: "b" });
		assert.deepEqual(
			state.surfaces.map((item) => item.surfaceId),
			["b", "a"],
		);
		assert.equal(state.activeId, "b");

		applyDisplayShow(state, { surface: surface("a", "Alpha v2"), activeId: "a" });
		assert.deepEqual(
			state.surfaces.map((item) => item.surfaceId),
			["a", "b"],
		);
		assert.equal(state.activeId, "a");
		assert.equal(state.surfaces[0].payload.title, "Alpha v2");

		applyDisplayActive(state, { surfaceId: "b" });
		assert.deepEqual(
			state.surfaces.map((item) => item.surfaceId),
			["b", "a"],
		);
		assert.equal(state.activeId, "b");

		applyDisplayDelete(state, { surfaceId: "b", activeId: "a" });
		assert.deepEqual(
			state.surfaces.map((item) => item.surfaceId),
			["a"],
		);
		assert.equal(state.activeId, "a");
		applyDisplayDelete(state, { surfaceId: "a", activeId: null });
		assert.equal(state.activeId, null);
		assert.equal(activeDisplaySurface(state), undefined);
	});

	it("updates cached state without reordering or changing the active surface", () => {
		const state = createDisplayState();
		applyDisplayShow(state, { surface: surface("a"), activeId: "a" });
		applyDisplayShow(state, { surface: surface("b"), activeId: "b" });
		applyDisplayState(state, { surfaceId: "a", state: { note: "kept" } });
		assert.deepEqual(state.surfaces[1].state, { note: "kept" });
		assert.equal(state.activeId, "b");
		applyDisplayState(state, { surfaceId: "a", state: undefined });
		assert.equal("state" in state.surfaces[1], false);
	});

	it("copies state for the session cache without aliasing", () => {
		const state = createDisplayState();
		applyDisplayShow(state, { surface: surface("a"), activeId: "a" });
		applyDisplayState(state, { surfaceId: "a", state: { nested: { value: 1 } } });
		const copy = copyDisplayState(state);
		state.surfaces[0].state.nested.value = 2;
		state.surfaces.push(surface("b"));
		assert.deepEqual(copy.surfaces[0].state, { nested: { value: 1 } });
		assert.equal(copy.surfaces.length, 1);
		assert.equal(copy.activeId, "a");
	});

	it("dispatches only display frame types and labels by payload title or id", () => {
		const state = createDisplayState();
		assert.equal(applyDisplayFrame(state, { t: "status" }), false);
		assert.equal(applyDisplayFrame(state, { t: "display_show", surface: surface("a", "Title"), activeId: "a" }), true);
		assert.equal(displaySurfaceLabel(state.surfaces[0]), "Title");
		assert.equal(displaySurfaceLabel(surface("only-id", "   ")), "only-id");
	});
});
