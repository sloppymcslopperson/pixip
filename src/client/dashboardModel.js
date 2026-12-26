// Pure dashboard view model: no DOM, HTTP or kernel state. The DOM modules
// (dashboardList, dashboardPicker, dashboardSettings) call these and paint.
import { filterDirEntries, parentDirectory } from "./directoryPicker.js";
import { relativeTime } from "./render.js";
import { STALE_RANGES, isStaleSession } from "./staleArchive.js";
import { displayState } from "./sessionInfo.js";
import {
	countLabel,
	groupBranch,
	groupLabel,
	groupSessionCount,
	groupSessionTree,
	groupSessions,
	groupView,
	isActiveSession,
} from "./sessionGroups.js";

/** Keep a cwd the user is typing when a list refresh repaints the form. */
export function draftInputValue(draft, fallback) {
	return draft !== undefined ? draft : (fallback ?? "");
}

/** Stopped sessions the bulk-archive action would hide. */
export function inactiveSessions(sessions) {
	return Array.isArray(sessions) ? sessions.filter((session) => session.state === "stopped" && !session.protected) : [];
}

/**
 * Stop the bulk action from emptying a cwd group. A group with an active
 * session can lose every stopped row; a group with only stopped sessions keeps
 * its newest row so the group itself stays visible. Protected sessions are
 * never targets, regardless of the group rule. An optional `olderThanMs`
 * additionally keeps only sessions at least that old; omitted means all.
 */
export function bulkArchiveTargets(sessions, olderThanMs = undefined, now = Date.now()) {
	const targets = [];
	for (const group of groupSessions(sessions)) {
		const inactive = group.sessions.filter((session) => session.state === "stopped" && !session.protected);
		if (inactive.length === 0) continue;
		const keep = inactive.length === group.sessions.length ? inactive[0] : undefined;
		for (const session of inactive) {
			if (session === keep) continue;
			if (!isStaleSession(session, olderThanMs, now)) continue;
			targets.push(session);
		}
	}
	return targets;
}

/** One archive-stale menu entry per range with its matching target set/count. */
export function staleArchiveOptions(sessions, now = Date.now()) {
	return STALE_RANGES.map((range) => {
		const targets = bulkArchiveTargets(sessions, range.olderThanMs, now);
		return { ...range, targets, count: targets.length };
	});
}

/** Collapse state plus whether a toggle would actually hide a row. */
export function groupDisplay(group, collapsed, keepActive) {
	return {
		view: groupView(group, collapsed, keepActive),
		canToggle: groupView(group, true, keepActive).hidden > 0,
	};
}

/** Rendering plan for the directory picker's loaded/loading/error states. */
export function pickerPlan(pickerState, home) {
	if (pickerState.loading) {
		return { loading: true, error: null, parent: null, entries: [], message: "loading…" };
	}
	const listing = pickerState.listing;
	if (!listing) {
		return {
			loading: false,
			error: pickerState.notice || null,
			parent: null,
			entries: [],
			message: "no directory loaded",
		};
	}
	const entries = filterDirEntries(listing.entries, pickerState.filter);
	return {
		loading: false,
		error: pickerState.notice || null,
		parent: parentDirectory(listing.path, listing.home ?? home),
		entries,
		message: entries.length === 0 ? (pickerState.filter ? "no matching directories" : "no subdirectories") : null,
	};
}

/** One top-level repo/plain group as a project card on the main list. */
export function projectSummary(group, home) {
	const sessions = Array.isArray(group?.allSessions)
		? group.allSessions
		: [
				...(group?.sessions ?? []),
				...(Array.isArray(group?.worktrees) ? group.worktrees.flatMap((child) => child.sessions ?? []) : []),
			];
	const states = sessions.map(displayState);
	let statuses;
	if (states.includes("error")) {
		statuses = ["error"];
	} else if (states.includes("waiting")) {
		statuses = ["waiting"];
	} else {
		statuses = [];
		const working = states.some((state) => state === "busy" || state === "starting");
		const finished = states.includes("idle");
		if (working) statuses.push("working");
		if (finished) statuses.push("finished");
		if (statuses.length === 0 && states.length > 0) statuses.push("stopped");
	}
	const total = groupSessionCount(group);
	const worktrees = Array.isArray(group?.worktrees) ? group.worktrees.length : 0;
	const active = sessions.filter(isActiveSession).length;
	const parts = [countLabel(total)];
	if (worktrees > 0) parts.push(`${worktrees} worktree${worktrees === 1 ? "" : "s"}`);
	if (active > 0) parts.push(`${active} active`);
	return {
		key: group.key,
		kind: group.kind,
		cwd: group.cwd,
		label: groupLabel(group, home),
		branch: group.kind === "repo" ? groupBranch(group) : "",
		statuses,
		sessions: total,
		worktrees,
		active,
		meta: parts.join(" · "),
	};
}

/** Find the top-level project group behind a `#p=<key>` route. */
export function findProject(sessions, key) {
	return groupSessionTree(sessions).find((group) => group.key === key) ?? null;
}

/** Title, hint, empty text and row labels for the archived/trash sheet. */
export function storedSheetModel(kind, items, home) {
	const archived = kind === "archive";
	const safe = Array.isArray(items) ? items : [];
	return {
		archived,
		title: `${archived ? "archived" : "trash"} (${safe.length})`,
		hint: archived
			? "Restore a session to the dashboard, or delete its files permanently."
			: "Deleted sessions stay here briefly; undo from the toast or restore below.",
		empty: safe.length === 0 ? (archived ? "nothing archived" : "trash is empty") : null,
		rows: safe.map((item) => ({
			name: item.name ?? String(item.id ?? "").slice(0, 8),
			meta: `${groupLabel({ key: item.cwd, cwd: item.cwd }, home)} · ${relativeTime(item.lastActivity)}`,
		})),
	};
}
