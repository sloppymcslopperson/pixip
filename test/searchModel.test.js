import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	fieldBadge,
	formatSearchClock,
	highlightSnippet,
	mergeRanges,
	roleBadge,
	searchStatusText,
} from "../src/client/searchModel.js";

describe("search model", () => {
	it("escapes snippet text and wraps merged ranges in mark", () => {
		const html = highlightSnippet({
			text: "a <b> needle & needle",
			ranges: [
				[6, 12],
				[15, 21],
				[9, 16],
			],
		});
		assert.equal(html, "a &lt;b&gt; <mark>needle &amp; needle</mark>");
	});

	it("clamps invalid and out-of-range highlight ranges", () => {
		assert.deepEqual(mergeRanges([[5, 9], [1, 3], [-4, 2], [9, 4], null], 6), [
			[0, 3],
			[5, 6],
		]);
		assert.equal(highlightSnippet({ text: "hello", ranges: [[99, 120]] }), "hello");
	});

	it("formats status and labels", () => {
		assert.equal(searchStatusText({ query: "", results: [] }), "type to search messages");
		assert.equal(searchStatusText({ query: "x", total: 0, error: "invalid regex: bad" }), "invalid regex: bad");
		assert.equal(
			searchStatusText({
				query: "x",
				total: 3,
				occurrences: 4,
				truncated: true,
				results: [{}, {}],
				tookMs: 7,
			}),
			"3 messages · 4 hits · showing top 2 · 7 ms",
		);
		assert.equal(roleBadge({ role: "human" }), "you");
		assert.equal(roleBadge({ role: "assistant" }), "pi");
		assert.equal(fieldBadge("tool-call"), "tool call");
		assert.equal(formatSearchClock(0), "");
	});
});
