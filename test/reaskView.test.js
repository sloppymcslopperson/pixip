import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { reaskHint, reaskLabel, reaskTitle } from "../src/client/reaskView.js";

const request = { type: "extension_ui_request", id: "ui-1", method: "confirm", title: "Deploy?" };

describe("re-ask card copy", () => {
	it("says a timed-out request timed out", () => {
		const hint = reaskHint({ id: "ui-1", method: "confirm", request, timeoutMs: 7_200_000 });
		assert.equal(hint, "Deploy? timed out after 2h with no answer. Ask the agent to show it again?");
	});

	it("does not claim a recovered live request timed out", () => {
		const hint = reaskHint({ id: "ui-1", method: "confirm", state: "live", request });
		assert.match(hint, /was still waiting for an answer when pixip restarted/);
		assert.doesNotMatch(hint, /timed out/);
	});

	it("falls back to the message, payload title or method for the label", () => {
		assert.equal(reaskLabel({ method: "input", request: { message: "Name?" } }), "Name?");
		assert.equal(reaskLabel({ method: "panel", request: { payload: { title: "Settings" } } }), "Settings");
		assert.equal(reaskLabel({ method: "select", request: {} }), "select");
		assert.equal(reaskTitle({ method: "select", request: { title: "Pick" } }), "Re-ask: Pick");
	});
});
