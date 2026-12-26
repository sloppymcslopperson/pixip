// Dashboard entry point: reset the route state, load /api/info, then hand the
// session list to dashboardList. HTTP, rendering, picker and settings live in
// dashboardApi, dashboardList, dashboardPicker and dashboardSettings.
import { createAddonUi } from "./addonUi.js";
import { createDisplayState } from "./displayState.js";
import { resetDisplaySurface } from "./displaySurface.js";
import { installDeps } from "./configure.js";
import { closeMenu } from "./menuView.js";
import { renderQueue } from "./queueView.js";
import { fetchInfo, listSessions } from "./dashboardApi.js";
import { renderList } from "./dashboardList.js";
import { findProject, projectSummary } from "./dashboardModel.js";
import { connect } from "./transport.js";
import { clearPendingInputs } from "./pendingView.js";
import { state } from "./kernel/state.js";
import { setPageScroll, ui } from "./kernel/ui.js";

let deps;

export function configureDashboard(next) {
	deps = installDeps("dashboard", "configureDashboard", next, [
		"cacheCurrentSession",
		"clearPendingAttachment",
		"parkCurrentSession",
		"renderInboxBar",
		"resetSurface",
	]);
}

export async function showList() {
	return showDashboard(null);
}

export async function showProject(key) {
	return showDashboard(key);
}

async function showDashboard(projectKey) {
	setPageScroll(true);
	deps.cacheCurrentSession();
	deps.parkCurrentSession();
	state.sessionId = null;
	state.projectKey = typeof projectKey === "string" && projectKey ? projectKey : null;
	ui.jump.hidden = true;
	state.info = null;
	state.pendingCreate = null;
	state.tools.clear();
	state.streaming = null;
	state.liveThought = null;
	clearPendingInputs();
	deps.clearPendingAttachment();
	state.restarting = false;
	state.restartWasBusy = false;
	state.restartNoticePending = false;
	state.policy = null;
	state.dynamicCommands = [];
	state.queue = { steering: [], followUp: [] };
	renderQueue();
	closeMenu();
	state.bashRunning = false;
	state.quitting = false;
	state.bash.clear();
	state.entries = [];
	state.more = false;
	state.loadingEarlier = false;
	state.addon = createAddonUi();
	state.display = createDisplayState();
	deps.resetSurface();
	resetDisplaySurface();
	ui.session.hidden = true;
	ui.composer.hidden = true;
	ui.footer.hidden = true;
	ui.dock.hidden = true;
	ui.stop.hidden = true;
	ui.back.hidden = state.projectKey === null;
	ui.back.setAttribute("aria-label", state.projectKey ? "Projects" : "Sessions");
	ui.settings.hidden = false;
	ui.searchToggle.hidden = true;
	ui.list.hidden = false;
	ui.inboxPage.hidden = true;
	// Visibility is content-driven: hidden while empty and no inbox extension.
	deps.renderInboxBar();
	ui.title.textContent = state.projectKey ? "project" : "sessions";
	ui.sub.textContent = "";
	ui.dot.className = "dot idle";
	ui.dot.hidden = true;
	document.title = "pixip";

	connect(null);

	const info = await fetchInfo();
	if (typeof info.defaultCwd === "string") state.defaultCwd = info.defaultCwd;
	if (typeof info.home === "string") state.home = info.home;
	const sessions = await listSessions();
	if (state.projectKey) {
		const group = findProject(sessions, state.projectKey);
		if (group) {
			const summary = projectSummary(group, state.home);
			ui.title.textContent = summary.label;
			ui.sub.textContent = summary.meta;
			document.title = `${summary.label} · pixip`;
		} else {
			ui.sub.textContent = "not found";
			document.title = "project · pixip";
		}
	}
	renderList(sessions, state.defaultCwd, state.home);
}
