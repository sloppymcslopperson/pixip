// Bash-card lifecycle: optimistic card on submit, then replace with the hub's
// authoritative result. Card HTML stays in render.js; state is in kernel/state.
import { clearInput } from "./composerInput.js";
import { rememberComposerText, resetComposerHistoryCursor } from "./composerHistoryStore.js";
import { scrollToEnd } from "./scroll.js";
import { bashStartCard } from "./render.js";
import { liveBashFinish, liveBashStart } from "./activityView.js";
import { notice, toast } from "./toast.js";
import { send } from "./transport.js";
import { state } from "./kernel/state.js";

export let bashSeq = 0;

export function submitBash(action) {
	// `!`/`!!` with no command is a no-op (the TUI keeps the text for editing).
	if (!action.command) return;
	if (state.policy && state.policy.bash === false) {
		notice("bash is disabled by the command policy");
		clearInput();
		resetComposerHistoryCursor();
		return;
	}
	if (state.bashRunning) {
		// TUI guard: one bash at a time; keep the text so it can be resubmitted.
		toast("a bash command is already running");
		return;
	}
	const id = `b${++bashSeq}-${Date.now().toString(36)}`;
	const start = bashStartCard(action.command, action.excludeFromContext);
	state.bashRunning = true;
	state.bash.set(id, start);
	liveBashStart(id, start);
	send({ t: "bash", id, command: action.command, excludeFromContext: action.excludeFromContext });
	rememberComposerText(action.text || `!${action.command}`);
	clearInput();
	scrollToEnd(true);
}

export function finishBash(frame) {
	state.bashRunning = false;
	const start = state.bash.get(frame.id);
	state.bash.delete(frame.id);
	if (!start && frame.error) {
		toast(frame.error);
		return;
	}
	liveBashFinish(frame);
	scrollToEnd();
}
