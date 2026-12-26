// Pure copy for the re-ask card. A record that timed out reads as a timeout; a
// request recovered after a hard restart (`state: "live"`) never timed out, so
// it says it was still waiting instead of inventing a duration.

function formatAge(ms) {
	const hours = Math.round(ms / 3_600_000);
	if (hours >= 1) return `${hours}h`;
	return `${Math.max(1, Math.round(ms / 60_000))}m`;
}

/** The original request's label, used in the card title and hint. */
export function reaskLabel(record) {
	const original = record?.request ?? {};
	return String(original.title ?? original.message ?? original.payload?.title ?? record?.method ?? "request").trim();
}

export function reaskTitle(record) {
	return `Re-ask: ${reaskLabel(record)}`;
}

/** One line above the re-ask/dismiss buttons. */
export function reaskHint(record) {
	const label = reaskLabel(record);
	if (record?.state === "live") {
		return `${label} was still waiting for an answer when pixip restarted. Ask the agent to show it again?`;
	}
	return `${label} timed out after ${formatAge(Number(record?.timeoutMs) || 0)} with no answer. Ask the agent to show it again?`;
}
