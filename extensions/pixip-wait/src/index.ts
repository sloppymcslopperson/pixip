/**
 * `wait`: sleep for n seconds, waking early on steering or an incoming agent
 * message.
 *
 * Opt-in by design. The hub spawns the real `pi` binary, so loading this
 * extension (project extension set, package install or `-e`) is the only way it
 * becomes available; the tool uses only Pi's public extension API.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import {
	interruptReasonForInput,
	MAX_WAIT_SECONDS,
	MIN_WAIT_SECONDS,
	validateSeconds,
	WAIT_TOOL,
	WaitCoordinator,
	waitError,
	waitResult,
} from "./wait.ts";

const WaitParams = Type.Object({
	seconds: Type.Number({
		minimum: MIN_WAIT_SECONDS,
		maximum: MAX_WAIT_SECONDS,
		description:
			"Seconds to wait: a finite number from 0 to 3600. Resolves early when a steering message or an incoming agent message arrives.",
	}),
});

export default function pixipWait(pi: ExtensionAPI) {
	const coordinator = new WaitCoordinator();

	pi.on("input", (event) => {
		const reason = interruptReasonForInput(event);
		if (reason) coordinator.interrupt(reason);
	});

	pi.registerTool<typeof WaitParams>({
		name: WAIT_TOOL,
		label: "Wait",
		description:
			"Wait up to n seconds without ending the turn, then return. Resolves early when the user steers the session " +
			"or another agent sends this session a message. Use it to sleep between checks instead of a busy shell loop; " +
			`seconds must be a finite number from ${MIN_WAIT_SECONDS} to ${MAX_WAIT_SECONDS}. The result reports whether it ` +
			"timed out, was interrupted by steering, was interrupted by an agent message, or was aborted.",
		promptSnippet: "Wait n seconds, waking early on steering or an incoming agent message",
		promptGuidelines: [
			"Use wait({seconds}) to pause without ending the turn; it returns early on steering or an incoming agent message.",
			`seconds is a finite number from ${MIN_WAIT_SECONDS} to ${MAX_WAIT_SECONDS}; call wait again for a longer delay.`,
			"A timeout returns 'Waited N seconds.'; an interrupt names steering or an incoming agent message and the elapsed time.",
		],
		parameters: WaitParams,
		async execute(_toolCallId, params, signal) {
			const raw: Record<string, unknown> = params && typeof params === "object" ? params : {};
			try {
				const seconds = validateSeconds(raw["seconds"]);
				const outcome = await coordinator.wait(seconds, signal);
				return waitResult(outcome);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return waitError(message, raw["seconds"]);
			}
		},
	});
}
