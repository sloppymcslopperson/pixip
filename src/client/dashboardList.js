// Dashboard projects list and project pages. Pure display predicates are
// exported for Node tests; the DOM builders stay event-driven and thin.
import { initialDirectory } from "./directoryPicker.js";
import { installDeps } from "./configure.js";
import { listSessions } from "./dashboardApi.js";
import { openDirectorySheet } from "./dashboardPicker.js";
import { openNewWorktreeSheet, openWorktreeSheet } from "./dashboardWorktree.js";
import {
	inactiveSessions,
	draftInputValue,
	findProject,
	groupDisplay,
	projectSummary,
	staleArchiveOptions,
} from "./dashboardModel.js";
import { beginNewSession } from "./navigation.js";
import { escapeHtml, relativeTime } from "./render.js";
import { displayState } from "./sessionInfo.js";
import {
	COLLAPSED_STORAGE_KEY,
	countLabel,
	groupActions,
	groupBranch,
	groupLabel,
	groupSessionCount,
	groupSessionTree,
	serializeCollapsed,
	worktreeBranchLabel,
} from "./sessionGroups.js";
import { state } from "./kernel/state.js";
import { ui } from "./kernel/ui.js";

let deps;

export function configureDashboardList(next) {
	deps = installDeps("dashboardList", "configureDashboardList", next, ["archiveInactive", "openSessionActions"]);
}

export async function refreshDashboard() {
	const sessions = await listSessions();
	renderList(sessions, state.defaultCwd, state.home);
}

export function renderList(sessions, defaultCwd = state.defaultCwd, home = state.home) {
	const draft = ui.list.querySelector("#new-row input")?.value;
	closeGroupMenu();
	closeStaleMenu();
	state.sessions = Array.isArray(sessions) ? sessions : [];
	if (typeof defaultCwd === "string") state.defaultCwd = defaultCwd;
	if (typeof home === "string") state.home = home;
	ui.list.textContent = "";

	if (state.projectKey) {
		const group = findProject(state.sessions, state.projectKey);
		if (!group) {
			const empty = document.createElement("div");
			empty.className = "row row-state";
			empty.textContent = "project not found";
			ui.list.append(empty);
			return;
		}
		ui.list.append(renderProjectPage(group));
		return;
	}

	const form = document.createElement("form");
	form.id = "new-row";
	const value = draftInputValue(draft, state.defaultCwd);
	form.innerHTML = `<input name="cwd" value="${escapeHtml(value)}" placeholder="/path/to/project" autocapitalize="off" autocorrect="off" spellcheck="false" /><button type="button" class="browse">browse</button><button type="submit" class="new-plain">new</button><button type="submit" class="new-worktree">new with worktree</button>`;
	form.addEventListener("submit", (event) => {
		event.preventDefault();
		const cwd = form.querySelector("input")?.value?.trim();
		if (!cwd) return;
		if (event.submitter?.classList.contains("new-worktree")) void openNewWorktreeSheet(cwd);
		else beginNewSession(cwd);
	});
	form.querySelector(".browse")?.addEventListener("click", () => {
		void openDirectorySheet(initialDirectory(state.defaultCwd, state.home));
	});
	ui.list.append(form);

	if (inactiveSessions(state.sessions).length > 0) {
		ui.list.append(renderStaleArchiveControl(staleArchiveOptions(state.sessions)));
	}

	const groups = groupSessionTree(state.sessions);
	if (groups.length === 0) {
		const empty = document.createElement("div");
		empty.className = "row row-state";
		empty.textContent = "no projects yet";
		ui.list.append(empty);
		return;
	}
	for (const group of groups) ui.list.append(renderProjectCard(group));
}

export function renderProjectCard(group) {
	const summary = projectSummary(group, state.home);
	const section = document.createElement("section");
	section.className = "project-card";
	section.dataset.projectKey = group.key;
	section.dataset.cwd = group.cwd || "";
	const open = document.createElement("button");
	open.type = "button";
	open.className = "project-open";
	const chip = summary.branch ? `<span class="project-branch">${escapeHtml(summary.branch)}</span>` : "";
	const dots = summary.statuses.map((status) => `<span class="dot ${escapeHtml(status)}"></span>`).join("");
	open.innerHTML = `<div class="row-top"><span class="project-dots">${dots}</span><span class="row-name">${escapeHtml(summary.label)}</span>${chip}</div><div class="project-meta">${escapeHtml(summary.meta)}</div>`;
	open.addEventListener("click", () => {
		location.hash = `p=${encodeURIComponent(group.key)}`;
	});
	section.append(open);
	return section;
}

export function renderProjectPage(group) {
	const section = document.createElement("section");
	section.className = "project-page";
	section.dataset.projectKey = group.key;
	section.dataset.cwd = group.cwd || "";
	const head = document.createElement("div");
	head.className = "group-head";
	head.append(makeGroupControl(group, false, false, 0), makeGroupAdd(group, head));
	section.append(head);
	if (group.sessions.length > 0) {
		const rows = document.createElement("div");
		rows.className = "group-rows";
		for (const session of group.sessions) rows.append(sessionRow(session));
		section.append(rows);
	}
	for (const child of group.worktrees) section.append(renderGroup(child, { defaultExpanded: true }));
	if (group.sessions.length === 0 && group.worktrees.length === 0) {
		const empty = document.createElement("div");
		empty.className = "row row-state";
		empty.textContent = "no sessions yet";
		section.append(empty);
	}
	return section;
}

export function renderGroup(group, options = {}) {
	const section = document.createElement("section");
	section.className = group.kind === "worktree" ? "group worktree-group" : "group";
	section.dataset.cwd = group.cwd;
	// Worktree children on a project page start open; a stored toggle wins.
	const collapsed =
		options.defaultExpanded === true ? state.collapsed[group.key] === true : state.collapsed[group.key] !== false;
	const display = groupDisplay({ sessions: group.sessions }, collapsed, state.keepActive);
	const view = display.view;
	const hidden = groupSessionCount(group) - view.rows.length;
	const canToggle = group.kind === "repo" ? hidden > 0 : display.canToggle;
	const head = document.createElement("div");
	head.className = "group-head";
	const control = makeGroupControl(group, collapsed, canToggle, hidden);
	head.append(control, makeGroupAdd(group, head));
	section.append(head);
	if (view.rows.length > 0) {
		const rows = document.createElement("div");
		rows.className = "group-rows";
		for (const session of view.rows) rows.append(sessionRow(session));
		section.append(rows);
	}
	if (!collapsed && group.kind === "repo") {
		for (const child of group.worktrees) section.append(renderGroup(child, options));
	}
	return section;
}

function makeGroupAdd(group, head) {
	const add = document.createElement("button");
	add.type = "button";
	add.className = "group-new";
	add.textContent = "+";
	if (group.kind === "plain") {
		add.title = "new session here";
		add.setAttribute("aria-label", `New session in ${groupLabel(group, state.home)}`);
		add.addEventListener("click", () => beginNewSession(group.cwd));
	} else {
		add.title = "session actions";
		add.setAttribute("aria-label", `Actions for ${groupLabel(group, state.home)}`);
		add.setAttribute("aria-haspopup", "menu");
		add.addEventListener("click", (event) => {
			event.stopPropagation();
			openGroupMenu(head, group);
		});
	}
	return add;
}

let staleMenu = null;

function closeStaleMenu() {
	if (!staleMenu) return;
	const current = staleMenu;
	staleMenu = null;
	current.menu.hidden = true;
	current.trigger.setAttribute("aria-expanded", "false");
	document.removeEventListener("click", onStaleDocumentClick, true);
	document.removeEventListener("keydown", onStaleDocumentKey, true);
}

function onStaleDocumentClick(event) {
	if (staleMenu?.wrap.contains(event.target)) return;
	closeStaleMenu();
}

function onStaleDocumentKey(event) {
	if (event.key !== "Escape" || !staleMenu) return;
	event.preventDefault();
	event.stopPropagation();
	const trigger = staleMenu.trigger;
	closeStaleMenu();
	trigger.focus();
}

function openStaleMenu(wrap, trigger, menu) {
	closeStaleMenu();
	menu.hidden = false;
	trigger.setAttribute("aria-expanded", "true");
	staleMenu = { wrap, trigger, menu };
	// Capture so a tap anywhere outside dismisses before its target handles it.
	document.addEventListener("click", onStaleDocumentClick, true);
	document.addEventListener("keydown", onStaleDocumentKey, true);
}

function renderStaleArchiveControl(options) {
	const wrap = document.createElement("div");
	wrap.className = "bulk-archive-wrap";
	const trigger = document.createElement("button");
	trigger.type = "button";
	trigger.className = "bulk-archive stale-trigger";
	trigger.textContent = "archive stale";
	trigger.title = "Archive stopped sessions by age, keeping the newest in a group with no active sessions";
	trigger.setAttribute("aria-haspopup", "menu");
	trigger.setAttribute("aria-expanded", "false");
	trigger.setAttribute("aria-label", "Archive stale sessions");
	const menu = document.createElement("div");
	menu.className = "stale-menu";
	menu.setAttribute("role", "menu");
	menu.setAttribute("aria-label", "Archive stale by age");
	menu.hidden = true;
	for (const option of options) {
		const item = document.createElement("button");
		item.type = "button";
		item.className = "stale-option";
		item.dataset.range = option.key;
		item.setAttribute("role", "menuitem");
		item.disabled = option.count === 0;
		item.setAttribute("aria-disabled", String(option.count === 0));
		const label = document.createElement("span");
		label.className = "stale-option-label";
		label.textContent = option.label;
		const count = document.createElement("span");
		count.className = "stale-option-count";
		count.textContent = String(option.count);
		count.setAttribute("aria-label", `${option.count} target${option.count === 1 ? "" : "s"}`);
		item.append(label, count);
		if (option.count > 0) {
			item.addEventListener("click", (event) => {
				event.stopPropagation();
				closeStaleMenu();
				deps.archiveInactive(option);
			});
		}
		menu.append(item);
	}
	trigger.addEventListener("click", (event) => {
		event.stopPropagation();
		if (staleMenu?.wrap === wrap) closeStaleMenu();
		else openStaleMenu(wrap, trigger, menu);
	});
	wrap.append(trigger, menu);
	return wrap;
}

function makeGroupControl(group, collapsed, canToggle, hidden) {
	const control = document.createElement(canToggle ? "button" : "div");
	control.className = canToggle ? "group-toggle" : "group-title";
	if (canToggle) {
		control.type = "button";
		control.setAttribute("aria-expanded", String(!collapsed));
		control.addEventListener("click", () => {
			state.collapsed[group.key] = !collapsed;
			saveCollapsedGroups();
			renderList(state.sessions);
		});
		const chevron = document.createElement("span");
		chevron.className = "group-chevron";
		chevron.textContent = collapsed ? "▸" : "▾";
		control.append(chevron);
	}
	const path = document.createElement("span");
	path.className = "group-path";
	path.textContent = groupLabel(group, state.home);
	path.title = group.cwd || "unknown cwd";
	const branch =
		group.kind === "worktree" ? worktreeBranchLabel(group.branch) : group.kind === "repo" ? groupBranch(group) : "";
	const count = document.createElement("span");
	count.className = "group-count";
	count.textContent = countLabel(groupSessionCount(group), hidden);
	control.append(path);
	if (branch) {
		const chip = document.createElement("span");
		chip.className = "group-branch";
		chip.textContent = branch;
		chip.title = `git branch ${group.kind === "worktree" ? group.branch : branch}`;
		control.append(chip);
	}
	control.append(count);
	return control;
}

let groupMenu = null;

function closeGroupMenu() {
	groupMenu?.remove();
	groupMenu = null;
	document.removeEventListener("click", onDocumentClick, true);
}

function onDocumentClick(event) {
	if (groupMenu?.contains(event.target)) return;
	closeGroupMenu();
}

function openGroupMenu(head, group) {
	closeGroupMenu();
	const menu = document.createElement("div");
	menu.className = "group-menu";
	menu.setAttribute("role", "menu");
	for (const action of groupActions(group)) {
		const button = document.createElement("button");
		button.type = "button";
		button.setAttribute("role", "menuitem");
		if (action === "newWorktree") {
			button.textContent = "new with worktree";
			button.addEventListener("click", () => {
				closeGroupMenu();
				void openNewWorktreeSheet(group.repo ?? group.cwd);
			});
		} else if (action === "delete") {
			button.textContent = "delete worktree";
			button.className = "danger";
			button.addEventListener("click", () => {
				closeGroupMenu();
				void openWorktreeSheet(group);
			});
		} else {
			button.textContent = "new session";
			button.addEventListener("click", () => {
				closeGroupMenu();
				beginNewSession(group.cwd);
			});
		}
		menu.append(button);
	}
	head.append(menu);
	groupMenu = menu;
	// Defer so the opening click does not immediately close the menu.
	setTimeout(() => document.addEventListener("click", onDocumentClick, true), 0);
}

export function sessionRow(session) {
	const row = document.createElement("div");
	row.className = "row";
	row.dataset.id = session.id;
	const open = document.createElement("button");
	open.type = "button";
	open.className = "row-open";
	const stateClass = escapeHtml(displayState(session));
	const protectedMark = session.protected
		? '<span class="row-protected" title="protected from bulk archive" aria-label="protected from bulk archive">●</span>'
		: "";
	open.innerHTML = `<div class="row-top"><span class="dot ${stateClass}"></span>${protectedMark}<span class="row-name">${escapeHtml(session.name ?? session.id.slice(0, 8))}</span><span class="row-state">${stateClass} · ${relativeTime(session.lastActivity)}</span></div>`;
	open.addEventListener("click", () => {
		location.hash = `s=${encodeURIComponent(session.id)}`;
	});
	const actions = document.createElement("button");
	actions.type = "button";
	actions.className = "row-actions";
	actions.textContent = "⋯";
	actions.title = "Session actions";
	actions.setAttribute("aria-label", `Actions for ${session.name ?? session.id.slice(0, 8)}`);
	actions.addEventListener("click", () => deps.openSessionActions(session));
	row.append(open, actions);
	return row;
}

export function saveCollapsedGroups() {
	try {
		localStorage.setItem(COLLAPSED_STORAGE_KEY, serializeCollapsed(state.collapsed));
	} catch {}
}
