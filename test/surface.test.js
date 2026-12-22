import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createSurfaceQueue, enqueueSurface, nextComposerState, settleSurface } from "../src/client/surfaceQueue.js";

const request = (id) => ({ id, method: "select", title: id, options: ["a", "b"] });

describe("inline surface queue", () => {
	it("mounts the first request and queues later ones without orphaning it", () => {
		const queue = createSurfaceQueue();
		enqueueSurface(queue, request("one"));
		enqueueSurface(queue, request("two"));
		assert.equal(queue.active?.id, "one");
		assert.deepEqual(
			queue.queued.map((entry) => entry.id),
			["two"],
		);
		// A duplicate replay of the active request is ignored.
		enqueueSurface(queue, request("one"));
		enqueueSurface(queue, request("two"));
		assert.deepEqual(
			queue.queued.map((entry) => entry.id),
			["two"],
		);
	});

	it("promotes the queued request when the active one settles", () => {
		const queue = createSurfaceQueue();
		enqueueSurface(queue, request("one"));
		enqueueSurface(queue, request("two"));
		enqueueSurface(queue, request("three"));
		assert.equal(settleSurface(queue, "one")?.id, "two");
		assert.deepEqual(
			queue.queued.map((entry) => entry.id),
			["three"],
		);
		assert.equal(settleSurface(queue, "two")?.id, "three");
		assert.equal(settleSurface(queue, "three"), null);
	});

	it("removing an active request without a queue clears the surface", () => {
		const queue = createSurfaceQueue();
		enqueueSurface(queue, request("one"));
		assert.equal(settleSurface(queue, "one"), null);
	});
});

describe("blocking surface composer", () => {
	it("hides while a request is active and restores the previous state", () => {
		const hidden = nextComposerState({ id: "one" }, false, null);
		assert.deepEqual(hidden, { hidden: true, saved: false });
		assert.deepEqual(nextComposerState(null, true, hidden.saved), { hidden: false, saved: null });
	});

	it("leaves a composer that was already hidden hidden", () => {
		const hidden = nextComposerState({ id: "one" }, true, null);
		assert.deepEqual(hidden, { hidden: true, saved: true });
		assert.deepEqual(nextComposerState(null, true, hidden.saved), { hidden: true, saved: null });
	});
});

describe("inline surface withdraw/drop", () => {
	it("drops the active or queued request without sending an answer", async () => {
		const previousDocument = globalThis.document;
		const previousWindow = globalThis.window;
		globalThis.document = { querySelector: () => null };
		globalThis.window = { matchMedia: () => ({ matches: false }) };
		try {
			const { dropSurface, openSurfaceRequest, surfaceStatus } = await import("../src/client/surface.js");
			openSurfaceRequest({ id: "direct-1", method: "panel", payload: { title: "Withdraw me" } });
			openSurfaceRequest({ id: "direct-2", method: "panel", payload: { title: "Queued" } });
			openSurfaceRequest({ id: "direct-3", method: "panel", payload: { title: "Also queued" } });
			assert.equal(surfaceStatus().active?.id, "direct-1");
			assert.deepEqual(
				surfaceStatus().queued.map((entry) => entry.id),
				["direct-2", "direct-3"],
			);

			// A late/duplicate drop is a no-op; dropping a queued request leaves the active one.
			dropSurface("direct-3");
			assert.equal(surfaceStatus().active?.id, "direct-1");
			assert.deepEqual(
				surfaceStatus().queued.map((entry) => entry.id),
				["direct-2"],
			);
			dropSurface("direct-1");
			assert.equal(surfaceStatus().active?.id, "direct-2");
			assert.deepEqual(surfaceStatus().queued, []);
			dropSurface("direct-1");
			assert.equal(surfaceStatus().active?.id, "direct-2");
			dropSurface("direct-2");
			assert.equal(surfaceStatus().active, null);
			assert.deepEqual(surfaceStatus().queued, []);
		} finally {
			if (previousDocument === undefined) delete globalThis.document;
			else globalThis.document = previousDocument;
			if (previousWindow === undefined) delete globalThis.window;
			else globalThis.window = previousWindow;
		}
	});
});
