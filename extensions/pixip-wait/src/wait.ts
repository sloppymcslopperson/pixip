/**
 * Core of the `wait` tool: sleep for a bounded number of seconds, waking early
 * when a steering input or an incoming agent message reaches the session.
 *
 * The extension observes interrupts through Pi's `input` event, which fires for
 * every prompt/steer submission even while a tool is running. A single timer is
 * used per wait: no polling, and interrupt, timeout and abort all settle through
 * one cleanup path so timers and listeners never leak.
 */

export const WAIT_TOOL = "wait";
/** Shortest wait accepted; zero resolves immediately. */
export const MIN_WAIT_SECONDS = 0;
/** Longest single wait; callers can wait again for longer periods. */
export const MAX_WAIT_SECONDS = 3600;

export type WaitInterruptReason = "steering" | "agent-message" | "aborted";

export interface WaitOutcome {
	seconds: number;
	elapsedMs: number;
	interrupted: WaitInterruptReason | null;
}

export interface WaitToolDetails {
	seconds: number;
	elapsedMs: number;
	interrupted: WaitInterruptReason | null;
	error?: string;
}

export interface WaitToolResult {
	content: { type: "text"; text: string }[];
	details: WaitToolDetails;
	isError?: boolean;
}

export interface WaitTimers {
	setTimeout: (callback: () => void, ms: number) => unknown;
	clearTimeout: (handle: unknown) => void;
	now: () => number;
}

const defaultTimers: WaitTimers = {
	setTimeout: (callback, ms) => setTimeout(callback, ms),
	clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
	now: () => performance.now(),
};

export class WaitError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "WaitError";
	}
}

/** Validate a requested duration, returning the original number. */
export function validateSeconds(value: unknown): number {
	if (typeof value !== "number") {
		throw new WaitError(`seconds must be a number between ${MIN_WAIT_SECONDS} and ${MAX_WAIT_SECONDS}`);
	}
	if (!Number.isFinite(value)) {
		throw new WaitError(`seconds must be a finite number between ${MIN_WAIT_SECONDS} and ${MAX_WAIT_SECONDS}`);
	}
	if (value < MIN_WAIT_SECONDS) {
		throw new WaitError(`seconds must be at least ${MIN_WAIT_SECONDS} (got ${value})`);
	}
	if (value > MAX_WAIT_SECONDS) {
		throw new WaitError(
			`seconds must be at most ${MAX_WAIT_SECONDS} (got ${value}); call wait again for a longer delay`,
		);
	}
	return value;
}

/** Same first-line marker grammar the client uses for inbound agent messages. */
const AGENT_MARKER = /^\[pixip-agent=[A-Za-z0-9._-]+\](?:\r?\n|$)/;

export function isAgentMessageText(text: unknown): boolean {
	return typeof text === "string" && AGENT_MARKER.test(text);
}

/**
 * Which input events interrupt a wait: a steering message while the turn is
 * streaming, or an incoming agent message (its first line carries the sender
 * marker) whether steering or queued. Ordinary follow-up prose does not wake it.
 */
export function interruptReasonForInput(event: {
	text?: unknown;
	streamingBehavior?: unknown;
}): Exclude<WaitInterruptReason, "aborted"> | null {
	if (isAgentMessageText(event.text)) return "agent-message";
	if (event.streamingBehavior === "steer") return "steering";
	return null;
}

/** Coordinates active waits in one Pi session so the input handler can wake them. */
export class WaitCoordinator {
	private readonly active = new Set<(reason: WaitInterruptReason) => void>();
	private readonly timers: WaitTimers;

	constructor(timers: WaitTimers = defaultTimers) {
		this.timers = timers;
	}

	/** Number of waits currently holding a timer/listener; zero means clean. */
	get activeCount(): number {
		return this.active.size;
	}

	/** Wake every active wait with a non-abort reason; returns how many woke. */
	interrupt(reason: Exclude<WaitInterruptReason, "aborted">): number {
		if (this.active.size === 0) return 0;
		const waiters = [...this.active];
		this.active.clear();
		for (const wake of waiters) wake(reason);
		return waiters.length;
	}

	wait(seconds: number, signal?: AbortSignal): Promise<WaitOutcome> {
		const valid = validateSeconds(seconds);
		const startedAt = this.timers.now();
		if (signal?.aborted) {
			return Promise.resolve({ seconds: valid, elapsedMs: 0, interrupted: "aborted" });
		}
		if (valid === 0) {
			return Promise.resolve({
				seconds: valid,
				elapsedMs: Math.max(0, this.timers.now() - startedAt),
				interrupted: null,
			});
		}

		return new Promise<WaitOutcome>((resolve) => {
			let settled = false;
			let timer: unknown;
			let hasTimer = false;
			let onAbort: (() => void) | undefined;

			const finish = (interrupted: WaitInterruptReason | null) => {
				if (settled) return;
				settled = true;
				this.active.delete(wake);
				if (hasTimer) {
					this.timers.clearTimeout(timer);
					timer = undefined;
					hasTimer = false;
				}
				if (signal && onAbort) signal.removeEventListener("abort", onAbort);
				resolve({
					seconds: valid,
					elapsedMs: Math.max(0, this.timers.now() - startedAt),
					interrupted,
				});
			};
			const wake = (reason: WaitInterruptReason) => finish(reason);

			this.active.add(wake);
			if (signal) {
				onAbort = () => finish("aborted");
				signal.addEventListener("abort", onAbort, { once: true });
			}
			const handle = this.timers.setTimeout(() => finish(null), valid * 1000);
			if (settled) {
				this.timers.clearTimeout(handle);
			} else {
				timer = handle;
				hasTimer = true;
			}
		});
	}
}

function formatNumber(value: number): string {
	return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)));
}

function formatElapsed(elapsedMs: number): string {
	if (elapsedMs < 1000) return `${Math.round(elapsedMs)}ms`;
	return `${formatNumber(elapsedMs / 1000)}s`;
}

export function waitResult(outcome: WaitOutcome): WaitToolResult {
	const details: WaitToolDetails = {
		seconds: outcome.seconds,
		elapsedMs: Math.max(0, Math.round(outcome.elapsedMs)),
		interrupted: outcome.interrupted,
	};
	let text: string;
	if (outcome.interrupted === "steering") {
		text = `Wait interrupted after ${formatElapsed(outcome.elapsedMs)} by steering.`;
	} else if (outcome.interrupted === "agent-message") {
		text = `Wait interrupted after ${formatElapsed(outcome.elapsedMs)} by an incoming agent message.`;
	} else if (outcome.interrupted === "aborted") {
		text = `Wait aborted after ${formatElapsed(outcome.elapsedMs)}.`;
	} else {
		const unit = outcome.seconds === 1 ? "second" : "seconds";
		text = `Waited ${formatNumber(outcome.seconds)} ${unit}.`;
	}
	const result: WaitToolResult = { content: [{ type: "text", text }], details };
	if (outcome.interrupted === "aborted") result.isError = true;
	return result;
}

export function waitError(message: string, seconds: unknown): WaitToolResult {
	const numeric = typeof seconds === "number" && Number.isFinite(seconds) ? seconds : 0;
	return {
		content: [{ type: "text", text: message }],
		details: {
			seconds: numeric,
			elapsedMs: 0,
			interrupted: null,
			error: message,
		},
		isError: true,
	};
}
