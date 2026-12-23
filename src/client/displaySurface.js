// Non-blocking display surfaces. Renders the active cached surface in the
// dedicated #display-surface slot above the blocking #surface slot, reusing the
// inline panel host/A2UI renderer. Actions go to the hub as display_action;
// data-model edits sync as display_draft.
import { registerA2uiPanel } from "./a2ui.js";
import { closePanel, openPanel, setPanelDraft } from "./panelHost.js";
import { send } from "./transport.js";
import { state } from "./kernel/state.js";
import { ui } from "./kernel/ui.js";
import { activeDisplaySurface, applyDisplayFrame, displaySurfaceLabel } from "./displayState.js";

// Idempotent: surface.js normally claims the A2UI mode at startup too.
registerA2uiPanel();

const DRAFT_SYNC_MS = 300;
const draftTimers = new Map();
let mountedPanelId = null;
let mountedSurfaceId = null;
let mountedRef = null;
let lastShell = null;

function rootElement() {
	return ui.displaySurface ?? null;
}

function clearDraftTimers() {
	for (const timer of draftTimers.values()) clearTimeout(timer);
	draftTimers.clear();
}

function scheduleDraft(surfaceId, draft) {
	const surface = state.display.surfaces.find((item) => item.surfaceId === surfaceId);
	if (surface) surface.state = draft;
	clearTimeout(draftTimers.get(surfaceId));
	const timer = setTimeout(() => {
		draftTimers.delete(surfaceId);
		send({ t: "display_draft", surfaceId, draft });
	}, DRAFT_SYNC_MS);
	draftTimers.set(surfaceId, timer);
}

function ensureShell(root) {
	if (lastShell && lastShell.root === root && root.contains(lastShell.head)) return lastShell;
	root.textContent = "";
	const head = document.createElement("div");
	head.className = "display-head";
	const tabs = document.createElement("div");
	tabs.className = "display-tabs";
	tabs.setAttribute("role", "tablist");
	tabs.setAttribute("aria-label", "Display surfaces");
	head.append(tabs);
	const body = document.createElement("div");
	body.className = "display-body";
	root.append(head, body);
	lastShell = { root, head, tabs, body };
	return lastShell;
}

function renderTabs(shell, surfaces, activeId) {
	shell.tabs.textContent = "";
	for (const surface of surfaces) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "display-tab";
		button.setAttribute("role", "tab");
		button.dataset.surfaceId = surface.surfaceId;
		const selected = surface.surfaceId === activeId;
		button.classList.toggle("active", selected);
		button.setAttribute("aria-selected", String(selected));
		button.textContent = displaySurfaceLabel(surface);
		button.addEventListener("click", () => {
			if (state.display.activeId === surface.surfaceId) return;
			send({ t: "display_select", surfaceId: surface.surfaceId });
		});
		shell.tabs.append(button);
	}
}

/** Repaint the display slot from state.display. Remounts only when needed. */
export function renderDisplaySurface({ force = false } = {}) {
	const root = rootElement();
	if (!root) return;
	const active = activeDisplaySurface(state.display);
	if (!active) {
		if (mountedPanelId) closePanel(mountedPanelId, { discard: true });
		clearDraftTimers();
		mountedPanelId = null;
		mountedSurfaceId = null;
		mountedRef = null;
		root.hidden = true;
		root.textContent = "";
		lastShell = null;
		return;
	}
	const shell = ensureShell(root);
	root.hidden = false;
	renderTabs(shell, state.display.surfaces, state.display.activeId);
	const panelId = `display:${active.surfaceId}`;
	if (!force && mountedPanelId === panelId && mountedSurfaceId === active.surfaceId && mountedRef === active) {
		return;
	}
	if (mountedPanelId) closePanel(mountedPanelId, { discard: true });
	closePanel(panelId, { discard: true });
	if (active.state !== undefined) setPanelDraft(panelId, active.state);
	openPanel({ id: panelId, payload: active.payload }, shell.body, {
		submit: (value) => {
			send({ t: "display_action", surfaceId: active.surfaceId, value });
		},
		draft: (draft) => scheduleDraft(active.surfaceId, draft),
	});
	mountedPanelId = panelId;
	mountedSurfaceId = active.surfaceId;
	mountedRef = active;
}

/** Apply one display frame from the hub. */
export function handleDisplayFrame(frame) {
	const changed = applyDisplayFrame(state.display, frame);
	if (!changed) return false;
	if (frame?.t === "display_state") return true;
	renderDisplaySurface();
	return true;
}

/** Tear down the mounted panel/DOM when leaving a route; state is reset by session.js. */
export function resetDisplaySurface() {
	if (mountedPanelId) closePanel(mountedPanelId, { discard: true });
	clearDraftTimers();
	mountedPanelId = null;
	mountedSurfaceId = null;
	mountedRef = null;
	lastShell = null;
	const root = rootElement();
	if (root) {
		root.hidden = true;
		root.textContent = "";
	}
}

/** Paint a restored session cache synchronously before its socket attaches. */
export function restoreDisplaySurface() {
	renderDisplaySurface({ force: true });
}
