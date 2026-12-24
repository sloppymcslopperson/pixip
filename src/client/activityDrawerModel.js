// Pure drawer state transitions: open/close, live follow pause/resume and the
// turn-end "message sent" state. No DOM: `node --test` imports this module.

export function createDrawerState() {
	return {
		open: false,
		ownerKey: null,
		live: false,
		follow: false,
		atBottom: true,
		messageSent: false,
		expanded: new Set(),
	};
}

export function openDrawerState(state, ownerKey, { live = false } = {}) {
	return {
		...(state ?? createDrawerState()),
		open: true,
		ownerKey,
		live: live === true,
		follow: live === true,
		atBottom: true,
		messageSent: false,
	};
}

export function closeDrawerState(state) {
	return {
		...(state ?? createDrawerState()),
		open: false,
		ownerKey: null,
		live: false,
		follow: false,
		atBottom: true,
		messageSent: false,
	};
}

/** Scroll position controls follow: bottom resumes, scrolling up pauses. */
export function scrollDrawerState(state, metrics, threshold = 4) {
	const scrollTop = Number(metrics?.scrollTop) || 0;
	const scrollHeight = Number(metrics?.scrollHeight) || 0;
	const clientHeight = Number(metrics?.clientHeight) || 0;
	const atBottom = scrollHeight - scrollTop - clientHeight <= threshold;
	const follow = state.live === true ? atBottom : false;
	if (state.atBottom === atBottom && state.follow === follow) return state;
	return { ...state, atBottom, follow };
}

export function isDrawerFollowing(state) {
	return state?.open === true && state.live === true && state.follow === true;
}

export function toggleDrawerItem(state, itemId, open) {
	if (typeof itemId !== "string" || !itemId) return state;
	const expanded = new Set(state.expanded);
	if (open) expanded.add(itemId);
	else expanded.delete(itemId);
	return { ...state, expanded };
}

/** A visible tool boundary resets the live owner while the drawer stays live. */
export function resetLiveDrawerState(state) {
	if (!state?.open || !state.live) return state ?? createDrawerState();
	return { ...state, follow: true, atBottom: true, messageSent: false };
}

/** The live owner became an owned message (or trailing row): stop following. */
export function rekeyDrawerState(state, oldKey, newKey) {
	if (!state?.open || state.ownerKey !== oldKey) return state;
	return { ...state, ownerKey: newKey, live: false, follow: false, messageSent: true };
}

export function drawerStatusText(state, itemCount = 0) {
	if (!state?.open) return "";
	if (state.messageSent) return "message sent";
	if (state.live) return "agent is working";
	const count = Number(itemCount) || 0;
	return count === 1 ? "1 activity" : `${count} activities`;
}
