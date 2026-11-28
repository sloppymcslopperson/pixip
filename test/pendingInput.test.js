import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	MAX_PENDING_INPUTS,
	addPending,
	applyPendingFrame,
	copyPending,
	matchPendingEcho,
	matchPendingQueue,
	removePending,
} from "../src/client/pendingInput.js";

const input = (id, text, kind = "prompt") => ({ id, text, kind, at: 1 });

describe("pending input reducer", () => {
	it("adds in accept order and dedupes by request id", () => {
		let list = addPending([], input("a", "one"));
		list = addPending(list, input("b", "two", "steer"));
		assert.deepEqual(
			list.map((entry) => entry.id),
			["a", "b"],
		);
		// The sending tab's own block is already there: the hub's add is a no-op.
		list = addPending(list, input("a", "one"));
		assert.equal(list.length, 2);
		assert.deepEqual(
			list.map((entry) => entry.id),
			["b", "a"],
		);
	});

	it("keeps identical text from two clients distinct while pending", () => {
		let list = addPending([], input("first", "same"));
		list = addPending(list, input("second", "same"));
		assert.deepEqual(
			list.map((entry) => entry.id),
			["first", "second"],
		);
		const echoed = matchPendingEcho(list, "same");
		assert.equal(echoed.removed.id, "first", "FIFO retires the oldest matching text");
		assert.deepEqual(
			echoed.list.map((entry) => entry.id),
			["second"],
		);
	});

	it("ignores an echo that matches no pending input", () => {
		const list = [input("a", "one")];
		const result = matchPendingEcho(list, "another client");
		assert.equal(result.removed, null);
		assert.equal(result.list, list);
	});

	it("folds a queued steer into its queue chip and leaves other texts alone", () => {
		const list = [input("a", "queued", "steer"), input("b", "running")];
		const result = matchPendingQueue(list, { steering: ["queued"], followUp: [] });
		assert.deepEqual(
			result.removed.map((entry) => entry.id),
			["a"],
		);
		assert.deepEqual(
			result.list.map((entry) => entry.id),
			["b"],
		);
	});

	it("applies add, remove and reset frames idempotently", () => {
		let list = applyPendingFrame([], { t: "pending_input", op: "add", id: "a", text: "one", kind: "prompt" });
		assert.deepEqual(
			list.map((entry) => entry.id),
			["a"],
		);
		list = applyPendingFrame(list, { t: "pending_input", op: "add", id: "a", text: "one", kind: "prompt" });
		assert.equal(list.length, 1);
		list = applyPendingFrame(list, { t: "pending_input", op: "remove", id: "a" });
		assert.deepEqual(list, []);
		list = applyPendingFrame(list, { t: "pending_input", op: "remove", id: "a" });
		assert.deepEqual(list, []);
		list = applyPendingFrame(list, {
			t: "pending_input",
			op: "reset",
			session: "s1",
			inputs: [
				{ id: "old", text: "stale", kind: "prompt" },
				{ id: "new", text: "fresh", kind: "steer" },
			],
		});
		assert.deepEqual(
			list.map((entry) => entry.id),
			["old", "new"],
		);
		assert.equal(list[0].session, "s1");
	});

	it("bounds the accepted list and copies without aliasing", () => {
		let list = [];
		for (let at = 0; at < MAX_PENDING_INPUTS + 3; at += 1) list = addPending(list, input(`r${at}`, `text ${at}`));
		assert.equal(list.length, MAX_PENDING_INPUTS);
		assert.equal(list[0].id, "r3");
		const copied = copyPending(list);
		copied.push(input("later", "later"));
		assert.equal(list.length, MAX_PENDING_INPUTS);
		assert.deepEqual(removePending(list, "r3").length, MAX_PENDING_INPUTS - 1);
	});
});
