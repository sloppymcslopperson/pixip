import assert from "node:assert/strict";
import { describe, it } from "node:test";

import pixipWait from "../src/index.ts";
import {
	interruptReasonForInput,
	isAgentMessageText,
	MAX_WAIT_SECONDS,
	validateSeconds,
	WAIT_TOOL,
	WaitCoordinator,
	type WaitTimers,
	WaitError,
} from "../src/wait.ts";

interface FakeTimer {
	callback: () => void;
	ms: number;
	cleared: boolean;
	fired: boolean;
}

interface FakeClock extends WaitTimers {
	timersList: FakeTimer[];
	count(): number;
	pending(): FakeTimer[];
	advance(ms: number): void;
	fire(entry: FakeTimer): void;
}

function fakeClock(): FakeClock {
	const timersList: FakeTimer[] = [];
	let now = 100;
	return {
		timersList,
		setTimeout(callback, ms) {
			const entry: FakeTimer = { callback, ms, cleared: false, fired: false };
			timersList.push(entry);
			return entry;
		},
		clearTimeout(handle) {
			(handle as FakeTimer).cleared = true;
		},
		now: () => now,
		count: () => timersList.length,
		pending: () => timersList.filter((entry) => !entry.cleared && !entry.fired),
		advance(ms: number) {
			now += ms;
		},
		fire(entry: FakeTimer) {
			entry.fired = true;
			entry.callback();
		},
	};
}

describe("validateSeconds", () => {
	it("accepts finite numbers in range, including zero and fractional seconds", () => {
		assert.equal(validateSeconds(0), 0);
		assert.equal(validateSeconds(0.25), 0.25);
		assert.equal(validateSeconds(30), 30);
		assert.equal(validateSeconds(MAX_WAIT_SECONDS), MAX_WAIT_SECONDS);
	});

	it("rejects missing, non-numeric, non-finite, negative and oversized values with actionable errors", () => {
		for (const [value, pattern] of [
			[undefined, /seconds must be a number between 0 and 3600/],
			[null, /seconds must be a number/],
			["5", /seconds must be a number/],
			[Number.NaN, /seconds must be a finite number/],
			[Number.POSITIVE_INFINITY, /seconds must be a finite number/],
			[-1, /seconds must be at least 0 \(got -1\)/],
			[3601, /seconds must be at most 3600 \(got 3601\); call wait again/],
		] as const) {
			assert.throws(
				() => validateSeconds(value),
				(error: unknown) => {
					assert.ok(error instanceof WaitError);
					assert.match(error.message, pattern);
					return true;
				},
			);
		}
	});
});

describe("input interrupts", () => {
	it("recognizes the same first-line agent marker grammar as the client", () => {
		assert.equal(isAgentMessageText("[pixip-agent=logical-1]\nplease review"), true);
		assert.equal(isAgentMessageText("[pixip-agent=local-shell]"), true);
		assert.equal(isAgentMessageText("[pixip-agent=a_b.c-d]\r\nbody"), true);
		assert.equal(isAgentMessageText("[pixip-agent=]"), false);
		assert.equal(isAgentMessageText("[pixip-agent=bad id]\nbody"), false);
		assert.equal(isAgentMessageText(" [pixip-agent=a]\nbody"), false);
		assert.equal(isAgentMessageText("hello\n[pixip-agent=a]"), false);
		assert.equal(isAgentMessageText(undefined), false);
	});

	it("treats steering and incoming agent messages as interrupts, not ordinary follow-ups", () => {
		assert.equal(interruptReasonForInput({ text: "change direction", streamingBehavior: "steer" }), "steering");
		assert.equal(
			interruptReasonForInput({ text: "[pixip-agent=peer]\nhello", streamingBehavior: "steer" }),
			"agent-message",
		);
		assert.equal(interruptReasonForInput({ text: "[pixip-agent=peer]\nhello" }), "agent-message");
		assert.equal(interruptReasonForInput({ text: "later", streamingBehavior: "followUp" }), null);
		assert.equal(interruptReasonForInput({ text: "plain prompt" }), null);
	});
});

describe("WaitCoordinator", () => {
	it("resolves a normal wait at timeout with exactly one timer and no active waiter left", async () => {
		const clock = fakeClock();
		const coordinator = new WaitCoordinator(clock);
		const pending = coordinator.wait(2);
		assert.equal(coordinator.activeCount, 1);
		assert.equal(clock.count(), 1);
		assert.equal(clock.timersList[0]?.ms, 2000);
		clock.advance(1500);
		clock.fire(clock.timersList[0]);
		const outcome = await pending;
		assert.deepEqual(outcome, { seconds: 2, elapsedMs: 1500, interrupted: null });
		assert.equal(coordinator.activeCount, 0);
		assert.deepEqual(clock.pending(), []);
		assert.equal(clock.timersList[0]?.cleared, true);
	});

	it("wakes early on steering without waiting for the timer and clears it", async () => {
		const clock = fakeClock();
		const coordinator = new WaitCoordinator(clock);
		const pending = coordinator.wait(30);
		clock.advance(200);
		assert.equal(coordinator.interrupt("steering"), 1);
		const outcome = await pending;
		assert.deepEqual(outcome, { seconds: 30, elapsedMs: 200, interrupted: "steering" });
		assert.equal(coordinator.activeCount, 0);
		assert.equal(clock.timersList[0]?.cleared, true);
		assert.equal(coordinator.interrupt("steering"), 0);
	});

	it("wakes early on an incoming agent message and resolves every concurrent waiter", async () => {
		const clock = fakeClock();
		const coordinator = new WaitCoordinator(clock);
		const first = coordinator.wait(10);
		const second = coordinator.wait(20);
		assert.equal(coordinator.activeCount, 2);
		clock.advance(500);
		assert.equal(coordinator.interrupt("agent-message"), 2);
		assert.deepEqual(await first, { seconds: 10, elapsedMs: 500, interrupted: "agent-message" });
		assert.deepEqual(await second, { seconds: 20, elapsedMs: 500, interrupted: "agent-message" });
		assert.equal(coordinator.activeCount, 0);
		for (const timer of clock.timersList) assert.equal(timer.cleared, true);
	});

	it("aborts early, removes the abort listener and clears the timer", async () => {
		const clock = fakeClock();
		const coordinator = new WaitCoordinator(clock);
		const controller = new AbortController();
		const pending = coordinator.wait(60, controller.signal);
		clock.advance(100);
		controller.abort();
		const outcome = await pending;
		assert.deepEqual(outcome, { seconds: 60, elapsedMs: 100, interrupted: "aborted" });
		assert.equal(coordinator.activeCount, 0);
		assert.equal(clock.timersList[0]?.cleared, true);
		controller.abort();
		assert.equal(coordinator.activeCount, 0);
	});

	it("returns immediately for an already-aborted signal or zero seconds without setting a timer", async () => {
		const clock = fakeClock();
		const coordinator = new WaitCoordinator(clock);
		const controller = new AbortController();
		controller.abort();
		assert.deepEqual(await coordinator.wait(5, controller.signal), {
			seconds: 5,
			elapsedMs: 0,
			interrupted: "aborted",
		});
		assert.deepEqual(await coordinator.wait(0), { seconds: 0, elapsedMs: 0, interrupted: null });
		assert.equal(clock.count(), 0);
		assert.equal(coordinator.activeCount, 0);
	});

	it("rejects invalid durations before scheduling any timer", () => {
		const clock = fakeClock();
		const coordinator = new WaitCoordinator(clock);
		assert.throws(() => coordinator.wait(-2), /seconds must be at least 0/);
		assert.equal(clock.count(), 0);
		assert.equal(coordinator.activeCount, 0);
	});
});

interface RegisteredTool {
	name: string;
	label: string;
	description: string;
	promptSnippet?: string;
	promptGuidelines?: string[];
	parameters: unknown;
	execute: (
		id: string,
		params: unknown,
		signal?: AbortSignal,
		onUpdate?: unknown,
		ctx?: unknown,
	) => Promise<{ content: { type: string; text?: string }[]; isError?: boolean; details: Record<string, unknown> }>;
}

function register(): { tool: RegisteredTool; emit: (event: { text?: string; streamingBehavior?: string }) => void } {
	const tools: RegisteredTool[] = [];
	const handlers = new Map<string, (event: unknown) => void>();
	const pi = {
		registerTool(tool: RegisteredTool) {
			tools.push(tool);
		},
		on(event: string, handler: (event: unknown) => void) {
			handlers.set(event, handler);
		},
	};
	pixipWait(pi as unknown as Parameters<typeof pixipWait>[0]);
	assert.equal(tools.length, 1);
	const tool = tools[0]!;
	return {
		tool,
		emit(event) {
			handlers.get("input")?.(event);
		},
	};
}

function textOf(result: { content: { text?: string }[] }): string {
	return result.content[0]?.text ?? "";
}

describe("wait tool", () => {
	it("registers exactly one wait tool with interrupt guidance", () => {
		const { tool } = register();
		assert.equal(tool.name, WAIT_TOOL);
		assert.equal(tool.name, "wait");
		assert.match(tool.description, /Resolves early/);
		assert.match(tool.promptSnippet ?? "", /steering or an incoming agent message/);
		assert.ok((tool.promptGuidelines ?? []).some((line) => line.includes("wait({seconds})")));
	});

	it("times out normally", async () => {
		const { tool } = register();
		const started = Date.now();
		const result = await tool.execute("call-1", { seconds: 0.02 });
		assert.equal(result.isError, undefined);
		assert.match(textOf(result), /^Waited 0\.02 seconds\.$/);
		assert.equal(result.details["seconds"], 0.02);
		assert.equal(result.details["interrupted"], null);
		assert.ok(typeof result.details["elapsedMs"] === "number");
		assert.ok(Date.now() - started >= 10);
	});

	it("resolves immediately for zero seconds", async () => {
		const { tool } = register();
		const result = await tool.execute("call-2", { seconds: 0 });
		assert.equal(result.isError, undefined);
		assert.equal(textOf(result), "Waited 0 seconds.");
		assert.equal(result.details["interrupted"], null);
	});

	it("is interrupted by steering input", async () => {
		const { tool, emit } = register();
		const pending = tool.execute("call-3", { seconds: 30 });
		emit({ text: "change direction", streamingBehavior: "steer" });
		const result = await pending;
		assert.equal(result.isError, undefined);
		assert.match(textOf(result), /^Wait interrupted after .* by steering\.$/);
		assert.equal(result.details["interrupted"], "steering");
		assert.equal(result.details["seconds"], 30);
	});

	it("is interrupted by an incoming agent message and labels it as such", async () => {
		const { tool, emit } = register();
		const pending = tool.execute("call-4", { seconds: 30 });
		emit({ text: "[pixip-agent=peer-1]\nplease look at this", streamingBehavior: "steer" });
		const result = await pending;
		assert.equal(result.isError, undefined);
		assert.match(textOf(result), /^Wait interrupted after .* by an incoming agent message\.$/);
		assert.equal(result.details["interrupted"], "agent-message");
	});

	it("does not wake on a plain follow-up, and still times out", async () => {
		const { tool, emit } = register();
		const pending = tool.execute("call-5", { seconds: 0.03 });
		emit({ text: "not now", streamingBehavior: "followUp" });
		emit({ text: "plain prompt" });
		const result = await pending;
		assert.match(textOf(result), /^Waited 0\.03 seconds\.$/);
		assert.equal(result.details["interrupted"], null);
	});

	it("aborts cleanly and returns an error result", async () => {
		const { tool } = register();
		const controller = new AbortController();
		const pending = tool.execute("call-6", { seconds: 30 }, controller.signal);
		controller.abort();
		const result = await pending;
		assert.equal(result.isError, true);
		assert.match(textOf(result), /^Wait aborted after .*\.$/);
		assert.equal(result.details["interrupted"], "aborted");
	});

	it("turns bad seconds into actionable tool errors without throwing", async () => {
		const { tool } = register();
		for (const [params, pattern] of [
			[{}, /seconds must be a number between 0 and 3600/],
			[{ seconds: "five" }, /seconds must be a number between 0 and 3600/],
			[{ seconds: -1 }, /seconds must be at least 0 \(got -1\)/],
			[{ seconds: 9999 }, /seconds must be at most 3600 \(got 9999\); call wait again/],
		] as const) {
			const result = await tool.execute("call-bad", params);
			assert.equal(result.isError, true, JSON.stringify(params));
			assert.match(textOf(result), pattern);
			assert.equal(result.details["elapsedMs"], 0);
			assert.equal(result.details["interrupted"], null);
		}
	});
});
