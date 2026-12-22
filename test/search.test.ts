import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { searchEntries, searchSessionFile } from "../src/search.ts";
import { cleanupRoots, fixtureRoot, hubFor, sessionFile } from "./helpers/harness.ts";

function user(id: string, text: string, at = "2026-11-21T00:00:01.000Z") {
	return {
		type: "message",
		id,
		timestamp: at,
		message: { role: "user", content: [{ type: "text", text }] },
	};
}

function assistant(id: string, content: unknown[], at = "2026-11-21T00:00:02.000Z") {
	return { type: "message", id, timestamp: at, message: { role: "assistant", content } };
}

function line(entry: unknown): string {
	return JSON.stringify(entry);
}

after(async () => {
	await cleanupRoots();
});

describe("message search", () => {
	it("searches human and assistant text with smart multi-term matching", () => {
		const entries = [
			user("u1", "Please review the Login Fix soon"),
			assistant("a1", [{ type: "text", text: "I checked the login flow and the fix is ready." }]),
			user("u2", "unrelated message"),
			assistant("a2", [{ type: "thinking", text: "hidden login fix thought" }]),
		];
		const response = searchEntries(entries, { query: "login fix" });
		assert.deepEqual(
			response.results.map((result) => result.id),
			["u1", "a1"],
		);
		assert.equal(response.total, 2);
		assert.equal(response.error, undefined);
		const snippet = response.results[0]?.snippets[0];
		assert.ok(snippet);
		for (const [start, end] of snippet.ranges) {
			assert.match(snippet.text.slice(start, end), /login|fix/i);
		}
	});

	it("respects case, whole-word, exact and regex modes", () => {
		const entries = [
			user("u1", "Login login LOGIN"),
			user("u2", "login loginAgain logout"),
			user("u3", "a.b literal dot"),
		];
		const sensitive = searchEntries(entries, { query: "Login", caseSensitive: true });
		assert.deepEqual(
			sensitive.results.map((result) => result.id),
			["u1"],
		);
		const whole = searchEntries(entries, { query: "login", wholeWord: true, role: "human" });
		assert.equal(whole.results[0]?.id, "u1");
		assert.equal(whole.occurrences, 4);
		const exact = searchEntries(entries, { query: "login flow", mode: "exact" });
		assert.equal(exact.total, 0);
		const regex = searchEntries(entries, { query: "a\\.b\\s+literal", mode: "regex" });
		assert.deepEqual(
			regex.results.map((result) => result.id),
			["u3"],
		);
		const bad = searchEntries(entries, { query: "[unclosed", mode: "regex" });
		assert.match(bad.error ?? "", /invalid regex/);
		assert.equal(bad.results.length, 0);
	});

	it("filters roles and optional thinking/tool/call/result fields", () => {
		const entries = [
			user("h1", "human needle"),
			user("g1", "[pixip-agent=peer-1]\nagent needle"),
			assistant("a1", [
				{ type: "text", text: "assistant needle" },
				{ type: "thinking", thinking: "thinking needle" },
				{ type: "toolCall", id: "t1", name: "read", arguments: { path: "/tmp/needle.txt" } },
			]),
			{
				type: "message",
				id: "t2",
				message: {
					role: "toolResult",
					toolName: "read",
					toolCallId: "t1",
					content: [{ type: "text", text: "tool output needle" }],
				},
			},
			{
				type: "message",
				id: "b1",
				message: { role: "bashExecution", command: "echo needle", output: "needle" },
			},
		];
		const human = searchEntries(entries, { query: "needle", role: "human" });
		assert.deepEqual(
			human.results.map((result) => result.id),
			["h1"],
		);
		const agent = searchEntries(entries, { query: "needle", role: "agent" });
		assert.deepEqual(
			agent.results.map((result) => result.id),
			["g1"],
		);
		assert.ok(!agent.results[0]?.snippets[0]?.text.includes("pixip-agent"));

		const plain = searchEntries(entries, { query: "needle", role: "assistant" });
		assert.deepEqual(
			plain.results.map((result) => result.id),
			["a1"],
		);
		const expanded = searchEntries(entries, {
			query: "needle",
			role: "assistant",
			includeThinking: true,
			includeTools: true,
		});
		assert.deepEqual(expanded.results.map((result) => result.id).sort(), ["a1", "b1", "t2"]);
		assert.equal(expanded.results.find((result) => result.id === "a1")?.occurrences, 3);
	});

	it("sorts, limits and reports truncation", () => {
		const entries = [
			user("old", "alpha alpha", "2026-01-01T00:00:00.000Z"),
			user("new", "alpha", "2026-02-01T00:00:00.000Z"),
			user("mid", "alpha alpha", "2026-01-15T00:00:00.000Z"),
		];
		const newest = searchEntries(entries, { query: "alpha", sort: "newest", limit: 2 });
		assert.deepEqual(
			newest.results.map((result) => result.id),
			["new", "mid"],
		);
		assert.equal(newest.truncated, true);
		assert.equal(newest.total, 3);
		const relevance = searchEntries(entries, { query: "alpha", sort: "relevance", limit: 2 });
		assert.deepEqual(
			relevance.results.map((result) => result.id),
			["mid", "old"],
		);
	});

	it("returns an empty response for empty queries and missing files", async () => {
		const empty = searchEntries([user("u1", "text")], { query: "  " });
		assert.equal(empty.total, 0);
		assert.equal(empty.scanned, 0);
		const missing = await searchSessionFile("/tmp/pixip-no-such-search-file.jsonl", { query: "x" });
		assert.equal(missing.total, 0);
		assert.equal(missing.error, undefined);
	});

	it("streams the whole JSONL history for hub search, not just the loaded tail", async () => {
		const paths = await fixtureRoot("pixip-search-", { flat: true });
		const lines = [line(user("m0", "ancient needle term"))];
		for (let index = 1; index < 320; index += 1) lines.push(line(user(`m${index}`, `filler ${index}`)));
		const { id, path } = await sessionFile(paths, lines);
		const hub = hubFor(paths);
		const response = await hub.search(id, { query: "needle term", role: "human" });
		assert.equal(response.total, 1);
		assert.equal(response.results[0]?.id, "m0");
		assert.ok(response.scanned >= 320);
		assert.ok(response.tookMs >= 0);
		// And the pure file reader sees the same result directly.
		const direct = await searchSessionFile(path, { query: "needle term" });
		assert.equal(direct.results[0]?.id, "m0");
	});
});
