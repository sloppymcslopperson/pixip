// Stale-session age policy shared by the dashboard and the hub. Pure and
// dependency-free so both the browser and Node tests import the same rules.

export const DAY_MS = 24 * 60 * 60 * 1000;

/** The dashboard's archive-stale ranges, in menu order. `all` is the old bulk action. */
export const STALE_RANGES = [
	{ key: "1d", label: "1 day", olderThanMs: DAY_MS },
	{ key: "5d", label: "5 days", olderThanMs: 5 * DAY_MS },
	{ key: "14d", label: "14 days", olderThanMs: 14 * DAY_MS },
	{ key: "1mo", label: "1 month", olderThanMs: 30 * DAY_MS },
	{ key: "all", label: "all", olderThanMs: null },
];

export function staleRange(key) {
	return STALE_RANGES.find((range) => range.key === key);
}

/**
 * Whether a session's last activity is old enough for the threshold.
 * - The clock is the request/render `now` in epoch milliseconds, compared with
 *   `lastActivity` (also epoch ms).
 * - The boundary is inclusive: age >= threshold, so exactly 1 day old matches
 *   the 1 day range.
 * - Missing, zero, non-finite or negative `lastActivity` values count as stale
 *   for every finite range; an absent/`null` threshold means `all`. A valid
 *   future timestamp has a negative age and is treated as fresh.
 */
export function isStaleSession(session, olderThanMs, now = Date.now()) {
	if (olderThanMs === undefined || olderThanMs === null) return true;
	const timestamp = Number(session?.lastActivity);
	if (!Number.isFinite(timestamp) || timestamp <= 0) return true;
	return now - timestamp >= olderThanMs;
}
