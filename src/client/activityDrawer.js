// Shared activity drawer docked between the transcript and the extension
// surfaces. Renders one owner's activity log with collapsible entries, live
// follow and the turn-end "message sent" state.
import {
	closeDrawerState,
	createDrawerState,
	drawerStatusText,
	isDrawerFollowing,
	openDrawerState,
	rekeyDrawerState,
	resetLiveDrawerState,
	scrollDrawerState,
	toggleDrawerItem,
} from "./activityDrawerModel.js";
import { clearActivitySelection, configureActivityDrawerSeam, currentOwner, requestFullEntry } from "./activityView.js";
import { LIVE_OWNER_KEY } from "./activity.js";
import { activityItemHtml } from "./render.js";
import { state } from "./kernel/state.js";
import { ui } from "./kernel/ui.js";

let installed = false;
let els = null;
let keepScrollOnce = false;

function drawer() {
	return state.activity.drawer;
}

function setDrawer(next) {
	state.activity.drawer = next;
	syncDrawer();
}

function syncDrawer() {
	if (!els) return;
	const current = drawer();
	if (!current.open) {
		els.root.hidden = true;
		els.log.innerHTML = "";
		els.status.textContent = "";
		els.log.dataset.owner = "";
		return;
	}
	const owner = currentOwner(current.ownerKey);
	if (!owner) {
		state.activity.drawer = closeDrawerState(current);
		els.root.hidden = true;
		els.log.innerHTML = "";
		els.status.textContent = "";
		els.log.dataset.owner = "";
		return;
	}
	els.root.hidden = false;
	const items = Array.isArray(owner.items) ? owner.items : [];
	const previousOwner = els.log.dataset.owner;
	const ownerChanged = previousOwner !== current.ownerKey;
	const previousTop = els.log.scrollTop;
	const live = current.live === true;
	const html = items.length
		? items.map((item) => activityItemHtml(item, { open: current.expanded?.has(item.id) === true })).join("")
		: `<div class="activity-drawer-empty">${live ? "agent is working…" : "no activity"}</div>`;
	els.log.innerHTML = html;
	els.log.dataset.owner = current.ownerKey;
	els.title.textContent = live ? "current activity" : current.messageSent ? "activity · sent" : "activity";
	els.status.textContent = drawerStatusText(current, items.length);
	els.status.dataset.state = current.messageSent ? "sent" : live ? "live" : "";
	if (isDrawerFollowing(current)) {
		els.log.scrollTop = els.log.scrollHeight;
		if (!current.atBottom) state.activity.drawer = { ...current, atBottom: true };
	} else if (ownerChanged) {
		els.log.scrollTop = keepScrollOnce ? previousTop : 0;
	} else {
		els.log.scrollTop = previousTop;
	}
	keepScrollOnce = false;
}

function handleOpen(key, owner) {
	const live = key === LIVE_OWNER_KEY || owner?.kind === "live";
	keepScrollOnce = false;
	setDrawer(openDrawerState(drawer(), key, { live }));
}

function handleClose() {
	setDrawer(closeDrawerState(drawer()));
}

function handleUpdate(key) {
	if (!drawer().open || drawer().ownerKey !== key) return;
	syncDrawer();
}

function handleRekey(oldKey, newKey) {
	if (!drawer().open || drawer().ownerKey !== oldKey) return;
	keepScrollOnce = true;
	setDrawer(rekeyDrawerState(drawer(), oldKey, newKey));
}

function handleLiveReset(key) {
	if (!drawer().open || drawer().ownerKey !== key || !drawer().live) return;
	keepScrollOnce = false;
	setDrawer(resetLiveDrawerState(drawer()));
}

function handleEntryUpdated(entry, id) {
	if (!drawer().open) return;
	if (!entry && id) {
		for (const button of els.log.querySelectorAll(`.activity-load-full[data-entry="${CSS.escape(id)}"]`)) {
			button.disabled = false;
			button.textContent = "load full";
		}
		return;
	}
	syncDrawer();
}

function closeFromUi() {
	clearActivitySelection({ notify: true });
}

export function installActivityDrawer() {
	if (installed) return;
	installed = true;
	if (!state.activity.drawer) {
		state.activity.drawer = createDrawerState();
	}
	const root = ui.activityDrawer;
	if (!root) return;
	els = {
		root,
		title: root.querySelector(".activity-drawer-title") ?? root,
		status: root.querySelector(".activity-drawer-status") ?? root,
		close: root.querySelector(".activity-drawer-close"),
		log: root.querySelector(".activity-drawer-log") ?? root,
	};
	configureActivityDrawerSeam({
		open: handleOpen,
		close: handleClose,
		update: handleUpdate,
		rekey: handleRekey,
		liveReset: handleLiveReset,
		entryUpdated: handleEntryUpdated,
	});
	els.close?.addEventListener("click", closeFromUi);
	els.root.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") return;
		event.preventDefault();
		closeFromUi();
	});
	els.log.addEventListener("scroll", () => {
		const current = drawer();
		const next = scrollDrawerState(current, {
			scrollTop: els.log.scrollTop,
			scrollHeight: els.log.scrollHeight,
			clientHeight: els.log.clientHeight,
		});
		if (next !== current) state.activity.drawer = next;
	});
	els.log.addEventListener(
		"toggle",
		(event) => {
			const details = event.target;
			if (!(details instanceof HTMLDetailsElement)) return;
			const item = details.closest("[data-activity-item]");
			if (!item) return;
			state.activity.drawer = toggleDrawerItem(drawer(), item.dataset.activityItem, details.open);
		},
		true,
	);
	els.log.addEventListener("click", (event) => {
		const button = event.target.closest(".activity-load-full");
		if (!button) return;
		event.preventDefault();
		button.disabled = true;
		button.textContent = "loading…";
		requestFullEntry(button.dataset.entry);
	});
	syncDrawer();
}
