#!/usr/bin/env node
/**
 * Deterministic scripted browser checks for the main client flows.
 *
 * Boots an in-process fixture Hub/server on an ephemeral port with the real
 * `src/client` assets and the fake Pi fixture, then drives the dashboard,
 * composer, inline select surface, A2UI fixture panel and transcript windows at
 * 390x844 and 1280x900. Any page error, console error or horizontal overflow
 * fails the run.
 *
 *   PIXIP_CHROME=/path/to/chrome npm run check:browser
 *
 * Without PIXIP_CHROME the check prints a skip and exits 0, so `npm run check`
 * stays green on a box without Chromium. No production protocol or hub code is
 * involved: the fixture Hub is the same one `test/` uses.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import puppeteer from "puppeteer-core";

import { startServer } from "../src/server.ts";
import { formatRefTag } from "../src/client/reftags.js";
import { DAY_MS } from "../src/client/staleArchive.js";
import { cleanupRoots, fixtureRoot, hubFor, infoEntry, sessionFile, spawns, waitFor } from "../test/helpers/harness.ts";
import { fileURLToPath } from "node:url";

const executablePath = process.env["PIXIP_CHROME"];
if (!executablePath) {
	console.log("browser-check: PIXIP_CHROME is not set, skipping scripted browser checks");
	process.exit(0);
}

const CLIENT_DIR = fileURLToPath(new URL("../src/client", import.meta.url));
const run = promisify(execFile);
const VIEWPORTS = [
	{ width: 390, height: 844 },
	{ width: 1280, height: 900 },
];
const HISTORY_ENTRIES = 320;
const FLOW_TIMEOUT = 15_000;

function message(index, text = `history entry ${index}`) {
	return {
		type: "message",
		id: `h${index}`,
		parentId: index === 0 ? null : `h${index - 1}`,
		timestamp: "2026-11-21T00:00:01.000Z",
		message: { role: index % 2 === 0 ? "user" : "assistant", content: [{ type: "text", text }] },
	};
}

const entries = Array.from({ length: HISTORY_ENTRIES }, (_, index) => message(index));
// A persisted user message carrying two ref tags. The tokens are filled once
// the hub knows the logical session id and the inbox id, so a reload exercises
// the snapshot path instead of the live one.
entries.push({
	type: "message",
	id: "h320",
	parentId: "h319",
	timestamp: "2026-11-21T00:00:02.000Z",
	message: {
		role: "user",
		content: [
			{
				type: "text",
				text: "persisted refs [pixip-ref=history/__LOGICAL__/h319] and [pixip-ref=history/__LOGICAL__/h318]",
			},
		],
	},
});
// Inbound agent messages: one with a body and one empty marker. The peer
// logical id is filled in after the fixture sessions exist.
entries.push({
	type: "message",
	id: "h321",
	parentId: "h320",
	timestamp: "2026-11-21T00:00:03.000Z",
	message: {
		role: "user",
		content: [{ type: "text", text: "[pixip-agent=__PEER_LOGICAL__]\nPlease review the login fix." }],
	},
});
entries.push({
	type: "message",
	id: "h322",
	parentId: "h321",
	timestamp: "2026-11-21T00:00:04.000Z",
	message: {
		role: "user",
		content: [{ type: "text", text: "[pixip-agent=__PEER_LOGICAL__]" }],
	},
});

// Activity fixture: one thinking item, one non-visible tool call/result and one
// bash card that stay elided from main chat and live behind activity rows.
entries.push({
	type: "message",
	id: "h323",
	parentId: "h322",
	timestamp: "2026-11-21T00:00:05.000Z",
	message: {
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "fixture-needle thought about login" },
			{ type: "text", text: "Visible answer with fixture thinking elided." },
		],
	},
});
entries.push({
	type: "message",
	id: "h324",
	parentId: "h323",
	timestamp: "2026-11-21T00:00:06.000Z",
	message: {
		role: "assistant",
		content: [{ type: "toolCall", id: "fixture-call-1", name: "read", arguments: { path: "fixture-noise.js" } }],
	},
});
entries.push({
	type: "message",
	id: "h325",
	parentId: "h324",
	timestamp: "2026-11-21T00:00:07.000Z",
	message: {
		role: "toolResult",
		toolCallId: "fixture-call-1",
		toolName: "read",
		content: [{ type: "text", text: "fixture-tool-needle output" }],
	},
});
entries.push({
	type: "message",
	id: "h326",
	parentId: "h325",
	timestamp: "2026-11-21T00:00:08.000Z",
	message: { role: "assistant", content: [{ type: "text", text: "Answer after fixture tool." }] },
});
entries.push({
	type: "message",
	id: "h327",
	parentId: "h326",
	timestamp: "2026-11-21T00:00:09.000Z",
	message: {
		role: "bashExecution",
		command: "echo fixture-bash-needle",
		output: "fixture-bash-needle",
		exitCode: 0,
		cancelled: false,
		truncated: false,
		fullOutputPath: null,
	},
});
entries.push({
	type: "message",
	id: "h328",
	parentId: "h327",
	timestamp: "2026-11-21T00:00:10.000Z",
	message: { role: "assistant", content: [{ type: "text", text: "Answer after fixture bash." }] },
});
entries.push({
	type: "message",
	id: "h329",
	parentId: "h328",
	timestamp: "2026-11-21T00:00:11.000Z",
	message: {
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: "fixture-img-call",
				name: "show_image_to_user",
				arguments: { path: "/tmp/fixture.png", caption: "fixture image" },
			},
		],
	},
});
entries.push({
	type: "message",
	id: "h330",
	parentId: "h329",
	timestamp: "2026-11-21T00:00:12.000Z",
	message: {
		role: "toolResult",
		toolCallId: "fixture-img-call",
		toolName: "show_image_to_user",
		content: [
			{ type: "text", text: "fixture image caption" },
			{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
		],
		details: {
			path: "/tmp/fixture.png",
			caption: "fixture image",
			bytes: 5,
			thumbnail: false,
			overSourceLimit: false,
			tooLarge: false,
		},
	},
});

async function bootFixture() {
	const paths = await fixtureRoot("pixip-browser-", { flat: true });
	const { id, path: sessionPath } = await sessionFile(
		paths,
		entries.map((entry) => JSON.stringify(entry)),
		{ cwd: paths.dir },
	);
	const repo = `${paths.dir}/repo`;
	const gitEnv = {
		...process.env,
		GIT_AUTHOR_NAME: "pixip browser",
		GIT_AUTHOR_EMAIL: "pixip@example.invalid",
		GIT_COMMITTER_NAME: "pixip browser",
		GIT_COMMITTER_EMAIL: "pixip@example.invalid",
	};
	await mkdir(repo, { recursive: true });
	await run("git", ["-C", repo, "init", "-b", "main"], { env: gitEnv });
	await writeFile(`${repo}/file.txt`, "one\n");
	await run("git", ["-C", repo, "add", "file.txt"], { env: gitEnv });
	await run("git", ["-C", repo, "commit", "-m", "init"], { env: gitEnv });

	const hub = hubFor(
		paths,
		{},
		{ FAKE_PI_ENTRIES: JSON.stringify(entries), FAKE_PI_COMPACTION_DURATION_MS: "1200", FAKE_PI_BASH_DELAY_MS: "4000" },
	);
	const server = await startServer({
		host: "127.0.0.1",
		port: 0,
		hub,
		clientDir: CLIENT_DIR,
		log: () => {},
		dev: true,
	});
	const main = await hub.create(repo, "repo main");
	const peer = await hub.create(repo, "repo peer");
	const worktree = await hub.create(repo, "worktree agent", { branch: "ui-check" });
	// Two all-stopped cwd groups for the archive-stale menu: each keeps its
	// newest row, so only the aged row is a target for its matching range.
	const staleNow = Date.now();
	const staleGroups = [
		{ key: "stale-a", oldAgeMs: 40 * DAY_MS },
		{ key: "stale-b", oldAgeMs: 20 * DAY_MS },
	];
	for (const group of staleGroups) {
		const cwd = `${paths.dir}/${group.key}`;
		await mkdir(cwd, { recursive: true });
		await sessionFile(paths, [infoEntry(`${group.key} recent`)], {
			id: `03a1fb3f-${group.key}-7664-b952-f6673a2c7a8c`,
			cwd,
			timestamp: new Date(staleNow - 60 * 60 * 1000).toISOString(),
		});
		await sessionFile(paths, [infoEntry(`${group.key} old`)], {
			id: `03a1fb3f-${group.key}-7664-b952-f6673a2c7a8d`,
			cwd,
			timestamp: new Date(staleNow - group.oldAgeMs).toISOString(),
		});
	}
	await hub.inboxReport({ action: "new", name: "browser-report" });
	await hub.inboxReport({
		action: "write",
		name: "browser-report",
		html: '<!doctype html><html><head><title>Browser report</title></head><body><h1>Browser report</h1><p>served safely</p><form><input placeholder="name"><button type="button">Go</button></form></body></html>',
	});
	// A probe report directory created through the hub: the browser check
	// overwrites its index.html with hostile markup (what a tampered directory
	// or a validator regression would leave on disk) to prove the CSP layer
	// alone still blocks scripts, frames, remote styles and form submission.
	await hub.inboxReport({ action: "new", name: "browser-sandbox-probe" });
	await hub.inboxReport({ action: "write", name: "browser-sandbox-probe", html: "<p>placeholder</p>" });
	const inbox = await hub.inboxSend({
		subject: "browser inbox",
		body: "This message checks the inbox sheet, filters and sender row.",
		purpose: "attention-needed",
		sessionId: main.logicalId,
		reportName: "browser-report",
	});
	// The tag names the Pi session id, which the sessions frame carries, so a
	// deep link resolves it as a name-only chip once that frame arrives.
	await sessionFile(
		paths,
		entries.map((entry) =>
			JSON.stringify(entry)
				.replaceAll("__LOGICAL__", id)
				.replaceAll("__INBOX__", inbox.id)
				.replaceAll("__PEER_LOGICAL__", peer.logicalId),
		),
		{ cwd: paths.dir },
	);
	return {
		paths,
		hub,
		server,
		sessionId: id,
		sessionPath,
		repo,
		mainId: main.id,
		mainLogicalId: main.logicalId,
		peerId: peer.id,
		peerLogicalId: peer.logicalId,
		inboxId: inbox.id,
		worktreeId: worktree.id,
		worktreeBranch: "ui-check",
	};
}

function delay(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function logHas(paths, predicate, label) {
	await waitFor(async () => (await spawns(paths)).some(predicate), FLOW_TIMEOUT).catch(() => {
		throw new Error(`timed out waiting for fake Pi log: ${label}`);
	});
}

async function waitForSession(page) {
	await page.waitForSelector("#session:not([hidden])", { timeout: FLOW_TIMEOUT });
	await page.waitForSelector("#composer:not([hidden])", { timeout: FLOW_TIMEOUT });
	await page.waitForFunction(() => document.querySelectorAll("#log .block").length > 0, { timeout: FLOW_TIMEOUT });
}

async function openProjectForSession(page, id) {
	const cwd = await page.evaluate(async (id) => {
		const list = await (await fetch("/api/sessions")).json();
		const session = (Array.isArray(list) ? list : []).find((item) => item.id === id || item.logicalId === id);
		return session?.repo ?? session?.cwd ?? "";
	}, id);
	await page.waitForSelector("#list .project-card", { timeout: FLOW_TIMEOUT });
	await page.evaluate((cwd) => {
		const cards = [...document.querySelectorAll("#list .project-card")];
		const card = cards.find((item) => item.dataset.cwd === cwd) ?? cards[0];
		card?.querySelector(".project-open")?.click();
	}, cwd);
	await page.waitForSelector(`#list .project-page .row[data-id="${id}"]`, { timeout: FLOW_TIMEOUT });
}

async function clickSurfaceButton(page, label) {
	const clicked = await page.evaluate((label) => {
		for (const button of document.querySelectorAll("#surface .surface-actions button")) {
			if ((button.textContent ?? "").trim() === label) {
				button.click();
				return true;
			}
		}
		return false;
	}, label);
	assert.equal(clicked, true, `surface button ${label} is present`);
}

async function waitSurface(page, visible = true) {
	await page.waitForFunction(
		(visible) => {
			const surface = document.querySelector("#surface");
			return Boolean(surface) && surface.hidden !== visible;
		},
		{ timeout: FLOW_TIMEOUT },
		visible,
	);
}

/** Click a button inside the A2UI Lit tree, which nests shadow roots. */
async function clickA2uiButton(page, label, scope = "body") {
	const clicked = await page.evaluate(
		({ label, scope }) => {
			const walk = (root) => {
				for (const element of root.querySelectorAll("*")) {
					if (element.shadowRoot && walk(element.shadowRoot)) return true;
					if (element.tagName === "BUTTON" && (element.textContent ?? "").trim() === label) {
						element.click();
						return true;
					}
				}
				return false;
			};
			const root = document.querySelector(scope);
			return root ? walk(root) : false;
		},
		{ label, scope },
	);
	assert.equal(clicked, true, `A2UI button ${label} is present`);
}

async function overflow(page) {
	return await page.evaluate(() => ({
		documentWidth: document.documentElement.scrollWidth,
		innerWidth,
	}));
}

async function checkNoOverflow(page, label) {
	const { documentWidth, innerWidth } = await overflow(page);
	assert.ok(documentWidth <= innerWidth, `${label}: horizontal overflow (${documentWidth} > ${innerWidth})`);
}

async function lastCopied(page) {
	return await page.evaluate(() => window.__copied?.at(-1) ?? null);
}

async function clickRefCopy(page, selector) {
	const clicked = await page.evaluate((selector) => {
		const button = document.querySelector(`${selector} [data-reftag-copy]`);
		button?.click();
		return Boolean(button);
	}, selector);
	assert.equal(clicked, true, `reftag copy button exists in ${selector}`);
}

async function blockTags(page, count = 2) {
	const tags = await page.evaluate(() =>
		[...document.querySelectorAll("#log [data-reftag]")].map((node) => node.dataset.reftag).filter(Boolean),
	);
	const unique = [...new Set(tags)];
	assert.ok(unique.length >= count, `at least ${count} addressable blocks: ${JSON.stringify(unique)}`);
	return unique.slice(0, count);
}

async function clickTagAction(page, tag, action) {
	const clicked = await page.evaluate(
		({ tag, action }) => {
			const block = [...document.querySelectorAll("#log [data-reftag]")].find((node) => node.dataset.reftag === tag);
			const button = block?.querySelector(`[data-reftag-${action}]`);
			button?.click();
			return Boolean(button);
		},
		{ tag, action },
	);
	assert.equal(clicked, true, `reftag ${action} exists for ${tag}`);
}

async function openBlockMenu(page, tag) {
	const clicked = await page.evaluate((tag) => {
		const block = [...document.querySelectorAll("#log [data-reftag]")].find((node) => node.dataset.reftag === tag);
		const button = block?.querySelector("[data-reftag-more]");
		button?.click();
		return Boolean(button);
	}, tag);
	assert.equal(clicked, true, `reftag menu exists for ${tag}`);
}

async function clickBlockMenu(page, label) {
	const clicked = await page.evaluate((label) => {
		const button = [...document.querySelectorAll("body > .reftag-menu button")].find(
			(node) => (node.textContent ?? "").trim() === label,
		);
		button?.click();
		return Boolean(button);
	}, label);
	assert.equal(clicked, true, `reftag menu item ${label} exists`);
}

async function runRefCopyFlow(page, base, sessionId, hub, paths) {
	await page.goto(`${base}?flow=reftags#s=${sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	await page.waitForSelector("#log [data-entry] .reftag-actions", { timeout: FLOW_TIMEOUT });
	const [firstTag, secondTag] = await blockTags(page);
	const beforeCopied = await page.evaluate(() => window.__copied.length);
	const beforeRecords = (await spawns(paths)).length;

	// The default action inserts the bare tag, never copies and never sends.
	await setComposer(page, "");
	await clickTagAction(page, firstTag, "insert");
	const emptyInsert = await page.evaluate(() => document.querySelector("#input").value);
	assert.equal(emptyInsert, firstTag, "an empty composer gets exactly the bare tag");
	assert.equal(await page.evaluate(() => window.__copied.length), beforeCopied, "inserting does not copy");
	assert.deepEqual(
		(await chipLabels(page)).map((chip) => chip.tag),
		[firstTag],
		"the inserted tag becomes a chip",
	);
	assert.equal(
		(await spawns(paths)).slice(beforeRecords).filter((record) => record.type === "prompt").length,
		0,
		"inserting never sends a prompt",
	);

	// A second insert appends on a new line; nothing else in the draft changes.
	await clickTagAction(page, secondTag, "insert");
	const twice = await page.evaluate(() => document.querySelector("#input").value);
	assert.equal(twice, `${firstTag}\n${secondTag}`, "the second tag goes on a new line");
	assert.equal((await chipLabels(page)).length, 2, "two distinct tags produce two chips");

	// A half-typed draft keeps its bytes and gains one new line plus the tag.
	await setComposer(page, "half draft");
	await clickTagAction(page, firstTag, "insert");
	assert.equal(
		await page.evaluate(() => document.querySelector("#input").value),
		`half draft\n${firstTag}`,
		"the draft is preserved apart from the appended tag",
	);
	assert.equal(
		(await spawns(paths)).slice(beforeRecords).filter((record) => record.type === "prompt").length,
		0,
		"no insert sends a prompt",
	);

	// The menu keeps both copy paths; `#` only inserts now.
	await openBlockMenu(page, firstTag);
	const labels = await page.evaluate(() =>
		[...document.querySelectorAll("body > .reftag-menu button")].map((button) => (button.textContent ?? "").trim()),
	);
	assert.ok(labels.includes("copy ref"), `menu has copy ref: ${JSON.stringify(labels)}`);
	assert.ok(labels.includes("copy with text"), `menu has copy with text: ${JSON.stringify(labels)}`);
	await clickBlockMenu(page, "copy ref");
	assert.equal(await lastCopied(page), firstTag, "copy ref copies just the tag");

	await openBlockMenu(page, firstTag);
	await clickBlockMenu(page, "copy with text");
	const withText = await lastCopied(page);
	assert.match(withText, /^\[pixip-ref=history\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\]\n\n> /);

	// Live block: insert works as soon as the message is painted. The fake Pi
	// does not echo prompts, so inject the same record a real child would emit.
	const stamp = 1735689600123;
	const text = "live ref insert";
	await inject(hub, sessionId, {
		type: "message_start",
		message: { role: "user", timestamp: stamp, content: [{ type: "text", text }] },
	});
	await page.waitForFunction(
		(text) =>
			[...document.querySelectorAll("#log .block.user[data-reftag]")].some((node) =>
				(node.textContent ?? "").includes(text),
			),
		{ timeout: FLOW_TIMEOUT },
		text,
	);
	const liveTag = await page.evaluate(() => {
		const block = [...document.querySelectorAll("#log .block.user[data-reftag]")].at(-1);
		return block?.dataset.reftag ?? "";
	});
	assert.match(liveTag, new RegExp(`/msg:user:${stamp}\\]$`));
	await setComposer(page, "");
	await clickTagAction(page, liveTag, "insert");
	assert.equal(await page.evaluate(() => document.querySelector("#input").value), liveTag);
	await page.waitForFunction(
		() => (document.querySelector("#input .reftag-chip-label")?.textContent ?? "").includes("live ref insert"),
		{ timeout: FLOW_TIMEOUT },
	);
	const liveChip = await chipLabels(page);
	assert.match(liveChip[0].label, /user/);
	assert.equal(liveChip[0].unresolved, false, "a live block tag resolves through the painted block");

	// Denied clipboard through the copy menu: the sheet opens with the tag
	// selected, exactly as before the default changed.
	await page.evaluate(() => {
		window.__clipboardDenied = true;
	});
	await openBlockMenu(page, firstTag);
	await clickBlockMenu(page, "copy ref");
	await page.waitForSelector("#sheet:not([hidden]) .sheet-text", { timeout: FLOW_TIMEOUT });
	const fallback = await page.evaluate(() => ({
		text: document.querySelector("#sheet .sheet-text")?.textContent ?? "",
		selected: window.getSelection()?.toString() ?? "",
	}));
	assert.match(fallback.text, /^\[pixip-ref=history\//);
	assert.equal(fallback.selected, fallback.text, "denied clipboard selects the tag in the sheet");
	await page.evaluate(() => {
		window.__clipboardDenied = false;
	});
	await page.click("#sheet .sheet-actions button:last-child");
	await page.waitForFunction(() => document.querySelector("#sheet")?.hidden === true, { timeout: FLOW_TIMEOUT });

	// With a blocking surface open the composer is gated: copy instead of insert.
	const beforeGateCopied = await page.evaluate(() => window.__copied.length);
	await inject(hub, sessionId, selectRequest("browser-insert-gated"));
	await waitSurface(page);
	await setComposer(page, "");
	await clickTagAction(page, firstTag, "insert");
	assert.equal(await page.evaluate(() => document.querySelector("#input").value), "", "a gated composer stays empty");
	assert.equal(
		await page.evaluate(() => window.__copied.length),
		beforeGateCopied + 1,
		"the gated action copies the tag",
	);
	assert.equal(await lastCopied(page), firstTag, "the fallback copies the same tag");
	assert.match(await page.evaluate(() => document.querySelector("#toast")?.textContent ?? ""), /composer unavailable/);
	await page.click("#surface .surface-close");
	await waitSurface(page, false);
	await checkNoOverflow(page, "reftag insert default");
}

async function viewportOf(page) {
	return (await page.evaluate(() => innerWidth)) + "px";
}

async function setComposer(page, text) {
	await page.evaluate((text) => {
		const input = document.querySelector("#input");
		input.value = text;
		input.dispatchEvent(new Event("input", { bubbles: true }));
	}, text);
}

async function chipLabels(page) {
	return await page.evaluate(() =>
		[...document.querySelectorAll("#input .reftag-chip")].map((chip) => ({
			label: chip.querySelector(".reftag-chip-label")?.textContent ?? "",
			unresolved: chip.classList.contains("unresolved"),
			tag: chip.dataset.tag ?? "",
		})),
	);
}

async function runRefTagChipsFlow(page, base, sessionId, fixture) {
	// Arrive through the dashboard so the sessions frame (tier 3) is in memory,
	// the same path a phone user takes before opening a session.
	await page.goto(base, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await openProjectForSession(page, sessionId);
	await page.evaluate((id) => document.querySelector(`.row[data-id="${id}"] .row-open`)?.click(), sessionId);
	await waitForSession(page);
	const logical = await page.evaluate(async (id) => {
		const data = await (await fetch("/api/sessions")).json();
		const list = Array.isArray(data) ? data : (data.sessions ?? []);
		return list.find((session) => session.id === id || session.logicalId === id)?.logicalId ?? id;
	}, sessionId);
	const historyTag = `[pixip-ref=history/${logical}/h319]`;

	const beforeHistory = await page.evaluate(() => window.__inboxFetches);
	await setComposer(page, historyTag);
	await page.waitForFunction(
		() => (document.querySelector("#input .reftag-chip-label")?.textContent ?? "").includes("assistant"),
		{ timeout: FLOW_TIMEOUT },
	);
	const history = await chipLabels(page);
	assert.equal(history.length, 1, "one history tag yields one chip");
	assert.match(history[0].label, /assistant/);
	assert.match(history[0].label, /history entry 319/);
	assert.equal(await page.evaluate(() => window.__inboxFetches), beforeHistory, "history chips fetch nothing");

	// Every occurrence renders in place; malformed fragments stay literal text.
	await setComposer(page, `${historyTag} ${historyTag} [pixip-ref=history/only-two]`);
	assert.equal((await chipLabels(page)).length, 2, "duplicate tags each render inline");
	assert.equal(
		await page.evaluate(() => document.querySelector("#input").value.includes("[pixip-ref=history/only-two]")),
		true,
		"a malformed tag stays in the editor text",
	);

	// Inbox tag: one fetch for the connection, no matter how many keystrokes.
	const beforeInbox = await page.evaluate(() => window.__inboxFetches);
	await setComposer(page, "");
	await page.type("#input", `[pixip-ref=inbox/${fixture.inboxId}]`);
	await page.waitForFunction(
		() => (document.querySelector("#input .reftag-chip-label")?.textContent ?? "").includes("browser inbox"),
		{ timeout: FLOW_TIMEOUT },
	);
	const inbox = await chipLabels(page);
	assert.equal(inbox.length, 1);
	assert.match(inbox[0].label, /browser inbox/);
	assert.match(inbox[0].label, /attention needed/);
	const afterInbox = await page.evaluate(() => window.__inboxFetches);
	assert.equal(afterInbox - beforeInbox, 1, "the inbox list is fetched once for the connection");
	assert.equal(await page.evaluate(() => window.__inboxFetches), afterInbox, "keystrokes do not refetch");

	// A never-opened session is a name-only chip; an unknown inbox id is muted.
	const peerTag = `[pixip-ref=history/${fixture.peerLogicalId}/x]`;
	await setComposer(page, `${peerTag} [pixip-ref=inbox/does-not-exist]`);
	await page.waitForFunction(() => document.querySelectorAll("#input .reftag-chip").length === 2, {
		timeout: FLOW_TIMEOUT,
	});
	const mixed = await chipLabels(page);
	assert.equal(mixed[0].label, "repo peer", "a known but unopened session is name-only");
	assert.equal(mixed[0].unresolved, false);
	assert.equal(mixed[1].unresolved, true, "an unknown inbox id is unresolved");

	// Tap reveals ×; × removes only the token.
	await page.evaluate(() => document.querySelector("#input .reftag-chip")?.click());
	await page.waitForFunction(() => document.querySelector("#input .reftag-chip.open .reftag-chip-remove") !== null, {
		timeout: FLOW_TIMEOUT,
	});
	await page.evaluate(() => document.querySelector("#input .reftag-chip-remove")?.click());
	await page
		.waitForFunction((tag) => !document.querySelector("#input").value.includes(tag), { timeout: FLOW_TIMEOUT }, peerTag)
		.catch(() => {});

	// Synthetic paste (typing never fires a paste event).
	await setComposer(page, "");
	await page.evaluate((tag) => {
		const input = document.querySelector("#input");
		const data = new DataTransfer();
		data.setData("text/plain", tag);
		input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
	}, historyTag);
	await page.waitForFunction(() => document.querySelector("#input .reftag-chip") !== null, {
		timeout: FLOW_TIMEOUT,
	});
	assert.equal((await chipLabels(page)).length, 1, "a pasted tag produces a chip");

	// A ref-only send keeps the raw tag in the prompt payload.
	await setComposer(page, historyTag);
	await page.click("#send");
	await page.waitForFunction(
		(tag) =>
			[...document.querySelectorAll("#log .block.user")].some(
				(node) =>
					(node.textContent ?? "").includes(tag) || node.querySelector(`.reftag-inline[data-reftag="${tag}"]`) !== null,
			),
		{ timeout: FLOW_TIMEOUT },
		historyTag,
	);
	assert.equal(
		await page.evaluate(() => document.querySelectorAll("#input .reftag-chip").length),
		0,
		"sending clears chips",
	);
	await logHas(fixture.paths, (record) => record.type === "prompt" && record.text === historyTag, "ref-only prompt");
	assert.equal(afterInbox - beforeInbox, 1, "no fetch at send");
	console.log(
		`browser-check reftag chips ${await viewportOf(page)}: inbox fetches ${afterInbox - beforeInbox}, history fetches 0, sent ${historyTag}`,
	);
	await checkNoOverflow(page, "composer reftag chips");
}

async function inlineChips(page, selector = ".block.user") {
	return await page.evaluate((selector) => {
		return [...document.querySelectorAll(`${selector} .reftag-inline`)].map((chip) => ({
			label: chip.querySelector(".reftag-inline-label")?.textContent ?? "",
			tag: chip.dataset.reftag ?? "",
		}));
	}, selector);
}

async function runTranscriptRefChipsFlow(page, base, sessionId, hub) {
	const historyTag = `[pixip-ref=history/${sessionId}/h319]`;
	const secondHistoryTag = `[pixip-ref=history/${sessionId}/h318]`;
	await page.goto(`${base}?flow=transcript-refs#s=${sessionId}`, {
		waitUntil: "domcontentloaded",
		timeout: FLOW_TIMEOUT,
	});
	await waitForSession(page);
	await page.waitForFunction(
		(tag) => document.querySelector(`#log .block.user .reftag-inline[data-reftag="${tag}"]`) !== null,
		{ timeout: FLOW_TIMEOUT },
		historyTag,
	);

	// Snapshot/reload path: both persisted refs become inline chips in place.
	const persisted = await inlineChips(page);
	assert.equal(persisted.length, 2, "the persisted message renders two inline chips");
	assert.ok(
		persisted.some((chip) => chip.tag === historyTag && /history entry 319/.test(chip.label)),
		`history chip label: ${JSON.stringify(persisted)}`,
	);
	assert.ok(
		persisted.some((chip) => chip.tag === secondHistoryTag && /history entry 318/.test(chip.label)),
		`second history chip label: ${JSON.stringify(persisted)}`,
	);
	const rawGone = await page.evaluate(
		(tags) => {
			const [tag, second] = tags;
			const block = [...document.querySelectorAll("#log .block.user")].find(
				(node) => node.querySelector(`.reftag-inline[data-reftag="${tag}"]`) !== null,
			);
			return {
				hasRawHistory: (block?.textContent ?? "").includes(tag),
				hasRawSecond: (block?.textContent ?? "").includes(second),
			};
		},
		[historyTag, secondHistoryTag],
	);
	assert.deepEqual(rawGone, { hasRawHistory: false, hasRawSecond: false }, "the raw brackets are not prose");

	// The message keeps its own copyable tag through the `copy ref` menu item.
	const blockTag = await page.evaluate((tag) => {
		const block = [...document.querySelectorAll("#log .block.user")].find(
			(node) => node.querySelector(`.reftag-inline[data-reftag="${tag}"]`) !== null,
		);
		return block?.dataset.reftag ?? "";
	}, historyTag);
	assert.ok(blockTag, "the persisted message has its own tag");
	await openBlockMenu(page, blockTag);
	await clickBlockMenu(page, "copy ref");
	assert.match(await lastCopied(page), /^\[pixip-ref=history\/[A-Za-z0-9._-]+\/h320\]$/);

	// An unresolved tag is escaped literal text, never a chip.
	await inject(hub, sessionId, {
		type: "message_start",
		message: {
			role: "user",
			timestamp: 1735689600999,
			content: [{ type: "text", text: "unknown [pixip-ref=inbox/does-not-exist]" }],
		},
	});
	await page.waitForFunction(
		() =>
			[...document.querySelectorAll("#log .block.user")].some((node) => (node.textContent ?? "").includes("unknown ")),
		{ timeout: FLOW_TIMEOUT },
	);
	await page.waitForFunction(
		() => {
			const block = [...document.querySelectorAll("#log .block.user")].at(-1);
			return (block?.querySelectorAll(".reftag-token").length ?? 0) === 0;
		},
		{ timeout: FLOW_TIMEOUT },
	);
	const unresolved = await page.evaluate(() => {
		const block = [...document.querySelectorAll("#log .block.user")].at(-1);
		return {
			text: block?.textContent ?? "",
			chips: block?.querySelectorAll(".reftag-inline").length ?? -1,
		};
	});
	assert.match(unresolved.text, /unknown \[pixip-ref=inbox\/does-not-exist\]/);
	assert.equal(unresolved.chips, 0, "an unresolved tag does not become a chip");

	// Optimistic echo and Pi's own echo render the same chip label.
	await setComposer(page, historyTag);
	await page.click("#send");
	await page.waitForFunction(
		(tag) => {
			const block = [...document.querySelectorAll("#log .block.user")].at(-1);
			return block?.querySelector(`.reftag-inline[data-reftag="${tag}"]`) !== null;
		},
		{ timeout: FLOW_TIMEOUT },
		historyTag,
	);
	const optimistic = await page.evaluate(() => {
		const block = [...document.querySelectorAll("#log .block.user")].at(-1);
		const chip = block?.querySelector(".reftag-inline");
		return chip
			? { label: chip.querySelector(".reftag-inline-label")?.textContent ?? "", tag: chip.dataset.reftag ?? "" }
			: null;
	});
	await inject(hub, sessionId, {
		type: "message_start",
		message: {
			role: "user",
			timestamp: 1735689601777,
			content: [{ type: "text", text: historyTag }],
		},
	});
	await page.waitForFunction(
		(tag) => {
			const block = [...document.querySelectorAll("#log .block.user")].at(-1);
			return block?.dataset?.reftag !== undefined && block.querySelector(`.reftag-inline[data-reftag="${tag}"]`);
		},
		{ timeout: FLOW_TIMEOUT },
		historyTag,
	);
	const echoed = await page.evaluate(() => {
		const block = [...document.querySelectorAll("#log .block.user")].at(-1);
		const chip = block?.querySelector(".reftag-inline");
		return chip
			? { label: chip.querySelector(".reftag-inline-label")?.textContent ?? "", tag: chip.dataset.reftag ?? "" }
			: null;
	});
	assert.deepEqual(echoed, optimistic, "optimistic and Pi echoes render identically");

	// Reload repaints the persisted chips from the snapshot, not from the DOM.
	await page.reload({ waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	await page.waitForFunction(
		(tag) => document.querySelector(`#log .block.user .reftag-inline[data-reftag="${tag}"]`) !== null,
		{ timeout: FLOW_TIMEOUT },
		historyTag,
	);
	assert.equal((await inlineChips(page)).length, 2, "a reload keeps both chips");
	await checkNoOverflow(page, "transcript ref chips");
}

async function runAgentMessageFlow(page, base, sessionId, peerLogicalId) {
	await page.goto(`${base}?flow=agent#s=${sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	await page.waitForFunction(() => document.querySelectorAll("#log .block.user.agent-message").length === 2, {
		timeout: FLOW_TIMEOUT,
	});
	const bubble = await page.evaluate(() => {
		const blocks = [...document.querySelectorAll("#log .block.user.agent-message")];
		const first = blocks[0];
		const second = blocks[1];
		const empty = second?.querySelector(".text.agent-empty");
		return {
			count: blocks.length,
			text: first?.textContent ?? "",
			header: first?.querySelector(".who-text")?.textContent ?? "",
			route: first?.querySelector(".agent-sender")?.dataset.route ?? "",
			senderTag: first?.querySelector(".agent-sender")?.tagName ?? "",
			emptyText: empty?.textContent ?? "missing",
			placeholder: empty ? getComputedStyle(empty, "::after").content : "",
		};
	});
	assert.equal(bubble.count, 2, "both persisted agent messages render as bubbles");
	assert.equal(bubble.senderTag, "BUTTON", "the sender is a button");
	assert.equal(bubble.route, peerLogicalId, "the sender button routes by logical id");
	assert.match(bubble.header, /^Agent repo peer sent a message$/);
	assert.match(bubble.text, /Please review the login fix/);
	assert.doesNotMatch(bubble.text, /pixip-agent/, "the marker is hidden from the body");
	assert.equal(bubble.emptyText, "", "the empty bubble does not invent text in the DOM");
	assert.match(bubble.placeholder, /This message has no content\. This is a bug\./);
	await checkNoOverflow(page, "agent message");

	// The preloaded entry is the same one a reload parses from the snapshot.
	await page.reload({ waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	await page.waitForFunction(() => document.querySelectorAll("#log .block.user.agent-message").length === 2, {
		timeout: FLOW_TIMEOUT,
	});
	assert.doesNotMatch(
		await page.evaluate(() => document.querySelector("#log .block.user.agent-message")?.textContent ?? ""),
		/pixip-agent/,
		"a reload keeps the marker hidden",
	);

	await page.evaluate(() => document.querySelector("#log .block.user.agent-message .agent-sender")?.click());
	await page.waitForFunction(
		(id) => location.hash === `#s=${encodeURIComponent(id)}`,
		{ timeout: FLOW_TIMEOUT },
		peerLogicalId,
	);
	await checkNoOverflow(page, "agent sender route");
}

async function runStaleArchiveFlow(page, base, viewport) {
	await page.goto(base, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await page.waitForSelector("#list .bulk-archive.stale-trigger", { timeout: FLOW_TIMEOUT });
	await checkNoOverflow(page, "stale archive control");
	await page.evaluate(() => document.querySelector("#list .stale-trigger")?.click());
	await page.waitForSelector("#list .stale-menu:not([hidden])", { timeout: FLOW_TIMEOUT });
	const options = await page.evaluate(() =>
		[...document.querySelectorAll("#list .stale-menu .stale-option")].map((button) => ({
			range: button.dataset.range,
			label: button.querySelector(".stale-option-label")?.textContent ?? "",
			count: Number(button.querySelector(".stale-option-count")?.textContent ?? "0"),
			disabled: button.disabled,
		})),
	);
	assert.deepEqual(
		options.map((option) => option.label),
		["1 day", "5 days", "14 days", "1 month", "all"],
		"stale archive menu exposes the five ranges",
	);
	// 390 archives the 40-day row with `1 month`; 1280 then archives the
	// remaining 20-day row with `14 days`, and `1 month` is zero/disabled.
	const key = viewport.width === 390 ? "1mo" : "14d";
	const chosen = options.find((option) => option.range === key);
	assert.ok(chosen, `stale archive option ${key} exists`);
	assert.equal(chosen.disabled, false, `${chosen.label} has a target`);
	assert.equal(chosen.count, 1, `${chosen.label} targets the aged row`);
	if (viewport.width !== 390) {
		const month = options.find((option) => option.range === "1mo");
		assert.equal(month?.count, 0, "1 month has no target after the first pass");
		assert.equal(month?.disabled, true, "zero-target options are disabled");
	}
	await checkNoOverflow(page, "stale archive menu open");
	await page.evaluate((key) => {
		document.querySelector(`#list .stale-menu .stale-option[data-range="${key}"]`)?.click();
	}, key);
	await page.waitForSelector("#sheet:not([hidden]) .sheet-text", { timeout: FLOW_TIMEOUT });
	const confirmation = await page.evaluate(() => ({
		title: document.querySelector("#sheet .sheet-title")?.textContent ?? "",
		text: document.querySelector("#sheet .sheet-text")?.textContent ?? "",
	}));
	assert.match(confirmation.title, /archive stale/);
	assert.match(confirmation.text, new RegExp(`range: ${chosen.label}`));
	assert.match(confirmation.text, new RegExp(`${chosen.count} session`));
	await checkNoOverflow(page, "stale archive confirmation");
	await page.evaluate(() => document.querySelector("#sheet .sheet-actions .danger")?.click());
	await page.waitForFunction(
		(label, count) => {
			const text = document.querySelector("#toast")?.textContent ?? "";
			return text.includes(`archived ${count}`) && text.includes(`range ${label}`);
		},
		{ timeout: FLOW_TIMEOUT },
		chosen.label,
		chosen.count,
	);
	await checkNoOverflow(page, "stale archive result");
}

async function runDashboardFlow(page, base, sessionId) {
	await page.goto(base, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await page.waitForSelector("#list .project-card", { timeout: FLOW_TIMEOUT });
	const homeRows = await page.evaluate(() => document.querySelectorAll("#list .row[data-id]").length);
	assert.equal(homeRows, 0, "dashboard home lists projects, not sessions");
	const homeLayout = await page.evaluate(() => ({
		scrollPage: document.body.classList.contains("scroll-page"),
		display: getComputedStyle(document.body).display,
		listOverflow: getComputedStyle(document.querySelector("#list")).overflowY,
	}));
	assert.deepEqual(
		homeLayout,
		{ scrollPage: true, display: "block", listOverflow: "visible" },
		"dashboard home scrolls the document, not an inner pane",
	);
	await openProjectForSession(page, sessionId);
	const row = await page.waitForSelector(`#list .project-page .row[data-id="${sessionId}"]`, {
		timeout: FLOW_TIMEOUT,
	});
	assert.ok(row, "project page lists the seeded session");
	assert.equal(
		await page.evaluate(() => document.body.classList.contains("scroll-page")),
		true,
		"project page keeps document scrolling",
	);
	// Click in-page: a live `sessions` frame can replace the row between the
	// selector wait and a Puppeteer click, which would detach the handle.
	await page.evaluate((id) => document.querySelector(`.row[data-id="${id}"] .row-open`)?.click(), sessionId);
	await waitForSession(page);
	assert.equal(
		await page.evaluate(() => document.body.classList.contains("scroll-page")),
		false,
		"session route restores its fixed pane layout",
	);
	await checkNoOverflow(page, "session open");
}

async function runComposerFlow(page, base, sessionId, paths, viewport) {
	const text = `browser check ${viewport.width}`;
	await page.goto(`${base}?flow=composer#s=${sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	await page.type("#input", text);
	await page.click("#send");
	await page.waitForFunction(
		(text) => [...document.querySelectorAll("#log .block")].some((node) => (node.textContent ?? "").includes(text)),
		{ timeout: FLOW_TIMEOUT },
		text,
	);
	await logHas(paths, (record) => record.type === "prompt" && record.text === text, `prompt ${text}`);
	await checkNoOverflow(page, "composer submit");
}

async function runBashAbortFlow(page, base, sessionId, paths, viewport) {
	await page.goto(`${base}?flow=bash#s=${sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	await setComposer(page, `!sleep 30 # ${viewport.width}`);
	await page.click("#send");
	await page.waitForSelector('#log .activity-row[data-activity-live="1"] .activity-chip.bash', {
		timeout: FLOW_TIMEOUT,
	});
	await page.click('#log .activity-row[data-activity-live="1"] .activity-chip.bash');
	await page.waitForSelector("#activity-drawer:not([hidden]) .bash-entry .bash-abort", {
		timeout: FLOW_TIMEOUT,
	});
	await page.evaluate(() => {
		const details = document.querySelector("#activity-drawer .bash-entry details");
		details?.setAttribute("open", "");
	});
	await checkNoOverflow(page, "running bash abort card");
	await page.click("#activity-drawer .bash-abort");
	await page.waitForFunction(
		() => {
			const entry = document.querySelector("#activity-drawer .bash-entry");
			return entry?.textContent?.includes("bash · cancelled") === true && !entry.querySelector(".bash-abort");
		},
		{ timeout: FLOW_TIMEOUT },
	);
	await logHas(paths, (record) => record.type === "abort_bash", "abort_bash RPC");
	await checkNoOverflow(page, "aborted bash card");
	await page.click("#activity-drawer .activity-drawer-close");
	await page.waitForFunction(() => document.querySelector("#activity-drawer")?.hidden === true, {
		timeout: FLOW_TIMEOUT,
	});
}

async function setComposerWithCaret(page, text) {
	await page.evaluate((text) => {
		const input = document.querySelector("#input");
		input.focus();
		input.value = text;
		input.dispatchEvent(new Event("input", { bubbles: true }));
		input.setSelectionRange(text.length, text.length);
	}, text);
}

async function inputValue(page) {
	return await page.evaluate(() => document.querySelector("#input")?.value ?? "");
}

async function runComposerHistoryFlow(page, base, sessionId, paths, viewport) {
	const one = `history ${viewport.width} one`;
	const two = `history ${viewport.width} two`;
	const draft = `unsent draft ${viewport.width}`;
	await page.goto(`${base}?flow=history#s=${sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);

	for (const text of [one, two]) {
		await setComposerWithCaret(page, text);
		await page.click("#send");
		await page.waitForFunction(() => document.querySelector("#input")?.value === "", { timeout: FLOW_TIMEOUT });
		await logHas(paths, (record) => record.type === "prompt" && record.text === text, `prompt ${text}`);
	}

	// Walk from the draft to newest and older, then back to the draft.
	await setComposerWithCaret(page, draft);
	await page.keyboard.press("ArrowUp");
	assert.equal(await inputValue(page), two, "ArrowUp recalls the newest prompt");
	await page.keyboard.press("ArrowUp");
	assert.equal(await inputValue(page), one, "repeated ArrowUp walks older");
	await page.keyboard.press("ArrowDown");
	assert.equal(await inputValue(page), two, "ArrowDown walks back toward newest");
	await page.keyboard.press("ArrowDown");
	assert.equal(await inputValue(page), draft, "ArrowDown past newest restores the draft");

	// Leaving the field while browsing restores the saved draft.
	await page.keyboard.press("ArrowUp");
	assert.equal(await inputValue(page), two);
	await page.evaluate(() => document.querySelector("#input")?.blur());
	await page.waitForFunction(
		(draft) => document.querySelector("#input")?.value === draft,
		{ timeout: FLOW_TIMEOUT },
		draft,
	);

	// Typing after recall resets the cursor; the next ArrowUp saves the edit as draft.
	await page.evaluate(() => {
		const input = document.querySelector("#input");
		input?.focus();
		input?.setSelectionRange(input.value.length, input.value.length);
	});
	await page.keyboard.press("ArrowUp");
	assert.equal(await inputValue(page), two);
	await page.keyboard.type(" plus");
	await page.waitForFunction(
		(value) => document.querySelector("#input")?.value === value,
		{ timeout: FLOW_TIMEOUT },
		`${two} plus`,
	);
	await page.keyboard.press("ArrowUp");
	assert.equal(await inputValue(page), two, "typing resets the history cursor");
	await page.keyboard.press("ArrowDown");
	assert.equal(await inputValue(page), `${two} plus`, "the edited draft is restored");

	// The command menu still owns ArrowUp/ArrowDown while open.
	await setComposerWithCaret(page, "/");
	await page.waitForSelector("#menu:not([hidden]) .menu-row", { timeout: FLOW_TIMEOUT });
	await page.keyboard.press("ArrowDown");
	await page.waitForFunction(() => document.querySelector("#menu .menu-row.active")?.dataset.index === "1", {
		timeout: FLOW_TIMEOUT,
	});
	assert.equal(await inputValue(page), "/", "menu navigation does not recall history");
	await page.keyboard.press("Escape");

	// History survives a reload through device-local storage for this session.
	await page.reload({ waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	await page.evaluate(() => document.querySelector("#input")?.focus());
	await page.keyboard.press("ArrowUp");
	assert.equal(await inputValue(page), two, "reload restores the session's newest history entry");
	await checkNoOverflow(page, "composer history");
}

function selectRequest(id) {
	return {
		type: "extension_ui_request",
		id,
		method: "select",
		title: "Pick one",
		options: ["alpha", "beta"],
	};
}

async function inject(hub, sessionId, request) {
	const info = (await hub.list()).find((session) => session.id === sessionId);
	assert.ok(info, "live session is listed for injection");
	const raw = JSON.stringify(request);
	// Harness injection: the same record path a Pi child uses, without a prompt.
	hub.onRecord(info, raw, request);
}

async function chipStates(page) {
	return await page.evaluate(() =>
		[...document.querySelectorAll("#input .reftag-chip")].map((chip) => ({
			open: chip.classList.contains("open"),
			tag: chip.dataset.tag ?? "",
			unresolved: chip.classList.contains("unresolved"),
		})),
	);
}

async function tapChip(page) {
	await page.evaluate(() => document.querySelector("#input .reftag-chip")?.click());
}

async function waitChipTag(page, tag) {
	await page.waitForFunction(
		(tag) => document.querySelector("#input .reftag-chip")?.dataset.tag === tag,
		{ timeout: FLOW_TIMEOUT },
		tag,
	);
}

async function clickSheetLabel(page, label) {
	await page.evaluate((label) => {
		[...document.querySelectorAll("#sheet .sheet-actions button")]
			.find((button) => (button.textContent ?? "").trim() === label)
			?.click();
	}, label);
}

async function waitSheet(page, open = true) {
	await page.waitForFunction(
		(open) => (document.querySelector("#sheet")?.hidden === false) === open,
		{ timeout: FLOW_TIMEOUT },
		open,
	);
}

async function runRefChipNavigationFlow(page, base, sessionId, fixture) {
	await page.goto(`${base}?flow=refjump#s=${sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	const logical = await page.evaluate(async (id) => {
		const data = await (await fetch("/api/sessions")).json();
		const list = Array.isArray(data) ? data : (data.sessions ?? []);
		return list.find((session) => session.id === id || session.logicalId === id)?.logicalId ?? id;
	}, sessionId);
	const historyTag = `[pixip-ref=history/${logical}/h319]`;

	// First tap only exposes × and primes; it never navigates or opens a sheet.
	await setComposer(page, historyTag);
	await waitChipTag(page, historyTag);
	await page.waitForFunction(() => document.querySelector("#input .reftag-chip:not(.unresolved)") !== null, {
		timeout: FLOW_TIMEOUT,
	});
	const startHash = await page.evaluate(() => location.hash);
	await tapChip(page);
	assert.equal(await page.evaluate(() => document.querySelector("#sheet")?.hidden), true, "first tap opens no dialog");
	assert.deepEqual(
		(await chipStates(page)).map((chip) => chip.open),
		[true],
		"first tap exposes the remove button",
	);
	assert.equal(await page.evaluate(() => location.hash), startHash, "first tap does not navigate");

	// A click elsewhere drops the prime.
	await page.evaluate(() => document.querySelector("#bar")?.click());
	assert.equal((await chipStates(page))[0].open, false, "an outside click drops the prime");

	// Second tap on the same chip opens the confirmation sheet.
	await tapChip(page);
	await tapChip(page);
	await waitSheet(page);
	assert.equal(
		await page.evaluate(() => document.querySelector("#sheet .sheet-title")?.textContent),
		"jump to message?",
	);
	await clickSheetLabel(page, "Cancel");
	await waitSheet(page, false);
	assert.equal(await page.evaluate(() => location.hash), startHash, "cancel leaves the route alone");

	// Jump to an entry outside the initial window: it pages earlier, scrolls
	// and flashes without leaving the session.
	const olderTag = `[pixip-ref=history/${logical}/h0]`;
	await setComposer(page, olderTag);
	await waitChipTag(page, olderTag);
	await tapChip(page);
	await tapChip(page);
	await waitSheet(page);
	await clickSheetLabel(page, "Jump");
	await page.waitForFunction(
		() => document.querySelector('[data-entry="h0"]')?.classList.contains("reftag-flash") === true,
		{ timeout: 30_000 },
	);
	assert.equal(await page.evaluate(() => location.hash), startHash, "an in-session jump stays on the route");

	// × remains the only removal path.
	const beforeRemove = await page.evaluate(() => document.querySelector("#input").value);
	await tapChip(page);
	const remove = await page.evaluate(() => {
		const button = document.querySelector("#input .reftag-chip-remove");
		button?.click();
		return Boolean(button);
	});
	assert.equal(remove, true, "the primed chip exposes ×");
	await page.waitForFunction(
		(tag) => !document.querySelector("#input").value.includes(tag),
		{ timeout: FLOW_TIMEOUT },
		olderTag,
	);
	assert.equal(
		await page.evaluate(() => document.querySelector("#input").value),
		beforeRemove.replace(olderTag, ""),
		"× removes only the token",
	);

	// A missing entry pages to the start and reports it.
	const missingTag = `[pixip-ref=history/${logical}/does-not-exist]`;
	await setComposer(page, missingTag);
	await waitChipTag(page, missingTag);
	await tapChip(page);
	await tapChip(page);
	await waitSheet(page);
	await clickSheetLabel(page, "Jump");
	await page.waitForFunction(() => (document.querySelector("#toast")?.textContent ?? "") === "message not found", {
		timeout: 30_000,
	});

	// Inbox chips open the inbox page.
	const inboxTag = `[pixip-ref=inbox/${fixture.inboxId}]`;
	await setComposer(page, inboxTag);
	await waitChipTag(page, inboxTag);
	await page.waitForFunction(
		() => !(document.querySelector("#input .reftag-chip")?.classList.contains("unresolved") ?? true),
		{ timeout: FLOW_TIMEOUT },
	);
	await tapChip(page);
	await tapChip(page);
	await waitSheet(page);
	await clickSheetLabel(page, "Jump");
	await page.waitForSelector("#inbox-page:not([hidden])", { timeout: FLOW_TIMEOUT });

	// Cross-session history opens the owning session and targets the entry.
	// Arrive through the dashboard so the sessions frame is in memory.
	await page.goto(`${base}?flow=refjump-peer`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await openProjectForSession(page, sessionId);
	await page.evaluate((id) => document.querySelector(`.row[data-id="${id}"] .row-open`)?.click(), sessionId);
	await waitForSession(page);
	const peer = await page.evaluate(async () => {
		const data = await (await fetch("/api/sessions")).json();
		const list = Array.isArray(data) ? data : (data.sessions ?? []);
		return list.find((session) => session.name === "repo peer") ?? null;
	});
	assert.ok(peer?.id && peer?.logicalId, "repo peer is listed");
	const peerTag = `[pixip-ref=history/${peer.logicalId}/h319]`;
	await setComposer(page, peerTag);
	await waitChipTag(page, peerTag);
	await page.waitForFunction(
		() => (document.querySelector("#input .reftag-chip-label")?.textContent ?? "").includes("repo peer"),
		{ timeout: FLOW_TIMEOUT },
	);
	await tapChip(page);
	await tapChip(page);
	await waitSheet(page);
	await clickSheetLabel(page, "Jump");
	await page.waitForFunction((id) => location.hash === `#s=${id}`, { timeout: FLOW_TIMEOUT }, peer.id);
	await page.waitForFunction(
		() => document.querySelector('[data-entry="h319"]')?.classList.contains("reftag-flash") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	await checkNoOverflow(page, "reftag chip navigation");
}

async function runSelectFlow(page, base, sessionId, hub, paths) {
	await page.goto(`${base}?flow=select#s=${sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);

	await inject(hub, sessionId, selectRequest("browser-select-answer"));
	await waitSurface(page);
	await clickSurfaceButton(page, "alpha");
	await waitSurface(page, false);
	await logHas(
		paths,
		(record) =>
			record.type === "extension_ui_response" && record.id === "browser-select-answer" && record.value === "alpha",
		"select answer",
	);
	await checkNoOverflow(page, "select answer");

	await inject(hub, sessionId, selectRequest("browser-select-cancel"));
	await waitSurface(page);
	await page.click("#surface .surface-close");
	await waitSurface(page, false);
	await logHas(
		paths,
		(record) =>
			record.type === "extension_ui_response" && record.id === "browser-select-cancel" && record.cancelled === true,
		"select cancel",
	);

	await inject(hub, sessionId, selectRequest("browser-select-collapse"));
	await waitSurface(page);
	await page.click("#surface .surface-collapse");
	const collapsed = await page.evaluate(() => {
		const surface = document.querySelector("#surface");
		const collapse = document.querySelector("#surface .surface-collapse");
		return {
			collapsed: surface?.classList.contains("collapsed") === true,
			expanded: collapse?.getAttribute("aria-expanded") === "false",
		};
	});
	assert.equal(collapsed.collapsed, true, "select surface collapses");
	assert.equal(collapsed.expanded, true, "collapse control reports the collapsed state");
	await page.click("#surface .surface-collapse");
	await page.click("#surface .surface-close");
	await waitSurface(page, false);
	await checkNoOverflow(page, "select collapse");
}

async function tokenForLogical(paths, logicalId) {
	const records = (await spawns(paths)).filter(
		(record) =>
			record.type === "spawn" && record.pixipSessionId === logicalId && typeof record.pixipSessionToken === "string",
	);
	assert.ok(records.length > 0, `no spawn token logged for ${logicalId}`);
	return String(records.at(-1)?.pixipSessionToken ?? "");
}

async function runDirectWithdrawFlow(page, base, fixture) {
	await page.goto(`${base}#s=${fixture.sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	const info = (await fixture.hub.list()).find((session) => session.id === fixture.sessionId);
	assert.ok(info?.logicalId, "session is listed with a logical id for the direct panel token");
	const token = await tokenForLogical(fixture.paths, info.logicalId);
	const controller = new AbortController();
	const request = fetch(new URL("api/extension/ui", base), {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify({ method: "panel", payload: { title: "Direct withdraw", mode: "inline" } }),
		signal: controller.signal,
	}).then(
		async (response) => ({ status: response.status, body: await response.json() }),
		(error) => ({ error }),
	);
	await waitSurface(page);
	assert.equal(
		await page.evaluate(() => document.querySelector("#surface .surface-title")?.textContent ?? ""),
		"Direct withdraw",
	);
	controller.abort();
	const outcome = await request;
	assert.match(String(outcome.error ?? ""), /abort/i);
	await waitSurface(page, false);
	await delay(100);
	const toastText = await page.evaluate(() => document.querySelector("#toast")?.textContent ?? "");
	assert.equal(toastText.includes("timed out"), false, "withdraw is silent, not a timeout re-ask");
	await checkNoOverflow(page, "direct withdraw");
}

async function runDisplayFlow(page, base, fixture) {
	await page.goto(`${base}#s=${fixture.sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	const info = (await fixture.hub.list()).find((session) => session.id === fixture.sessionId);
	assert.ok(info?.logicalId, "display flow session has a logical id");
	const token = await tokenForLogical(fixture.paths, info.logicalId);
	const payload = JSON.parse(
		await readFile(fileURLToPath(new URL("../test/fixtures/a2ui-tool.json", import.meta.url)), "utf8"),
	);
	const post = async (body) => {
		const response = await fetch(new URL("api/extension/ui", base), {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		assert.equal(response.status, 200, `display ${body.method} status`);
	};
	const waitDisplay = async (visible) => {
		await page.waitForFunction(
			(visible) => {
				const root = document.querySelector("#display-surface");
				return Boolean(root) && root.hidden !== visible;
			},
			{ timeout: FLOW_TIMEOUT },
			visible,
		);
	};
	try {
		await post({ method: "surface.show", surfaceId: "a2ui-tool", payload });
		await waitDisplay(true);
		await page.waitForFunction(() => document.querySelector("#display-surface a2ui-surface") !== null, {
			timeout: FLOW_TIMEOUT,
		});
		assert.equal(
			await page.evaluate(() => document.querySelector("#composer").hidden),
			false,
			"a display surface never hides the composer",
		);
		assert.equal(
			await page.evaluate(() => document.querySelector("#display-surface .display-tab.active")?.textContent ?? ""),
			"A2UI tool fixture",
		);

		// A second surface becomes active; the switcher changes back.
		await post({
			method: "surface.show",
			surfaceId: "second",
			payload: { ...payload, title: "Second display" },
		});
		await page.waitForFunction(() => document.querySelectorAll("#display-surface .display-tab").length === 2, {
			timeout: FLOW_TIMEOUT,
		});
		assert.equal(
			await page.evaluate(() => document.querySelector("#display-surface .display-tab.active")?.textContent ?? ""),
			"Second display",
		);
		await page.click('#display-surface .display-tab[data-surface-id="a2ui-tool"]');
		await page.waitForFunction(
			() =>
				document
					.querySelector('#display-surface .display-tab[data-surface-id="a2ui-tool"]')
					?.classList.contains("active") === true,
			{ timeout: FLOW_TIMEOUT },
		);
		await page.waitForFunction(() => document.querySelector("#display-surface a2ui-surface") !== null, {
			timeout: FLOW_TIMEOUT,
		});

		// An action from the display surface is delivered to Pi as a prompt.
		await clickA2uiButton(page, "Approve", "#display-surface");
		await logHas(
			fixture.paths,
			(record) =>
				record.type === "prompt" &&
				String(record.text ?? "").includes('A2UI action "approve" on surface "a2ui-tool"') &&
				String(record.text ?? "").includes("```json"),
			"display action prompt",
		);

		// A blocking request coexists above the composer while the display stays put.
		await inject(fixture.hub, fixture.sessionId, selectRequest("display-coexist"));
		await waitSurface(page);
		assert.equal(
			await page.evaluate(() => document.querySelector("#display-surface").hidden),
			false,
			"blocking request does not hide the display slot",
		);
		assert.equal(
			await page.evaluate(() => document.querySelector("#composer").hidden),
			true,
			"blocking request still gates the composer",
		);
		await page.click("#surface .surface-close");
		await waitSurface(page, false);
		assert.equal(
			await page.evaluate(() => document.querySelector("#display-surface").hidden),
			false,
			"display returns after the blocking request settles",
		);

		// Explicit delete removes each surface and hides the slot when empty.
		await post({ method: "surface.delete", surfaceId: "second" });
		await post({ method: "surface.delete", surfaceId: "a2ui-tool" });
		await waitDisplay(false);
		await checkNoOverflow(page, "display surfaces");
	} finally {
		await post({ method: "surface.delete", surfaceId: "second" }).catch(() => {});
		await post({ method: "surface.delete", surfaceId: "a2ui-tool" }).catch(() => {});
	}
}

async function runPanelFlow(page, base, sessionId) {
	const url = (step) => `${base}?panel=fixture&step=${step}#s=${sessionId}`;
	// The dev panel has no Pi request id, so assert the client half on the wire:
	// the surface sends the real A2UI action JSON (and cancelled for cancel).
	const cdp = await page.createCDPSession();
	await cdp.send("Network.enable");
	const sent = [];
	cdp.on("Network.webSocketFrameSent", ({ response }) => sent.push(String(response.payloadData ?? "")));
	try {
		await page.goto(url("answer"), { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
		await waitSurface(page);
		await page.waitForFunction(() => document.querySelector("a2ui-surface") !== null, { timeout: FLOW_TIMEOUT });
		await clickA2uiButton(page, "Submit");
		await waitSurface(page, false);
		await waitFor(
			() => sent.some((frame) => frame.includes('"t":"ui"') && frame.includes("submit") && frame.includes("fixture")),
			FLOW_TIMEOUT,
		).catch(() => {
			throw new Error("A2UI submit did not send the action JSON");
		});
		await checkNoOverflow(page, "A2UI answer");

		await page.goto(`${base}?panel=tool&step=approve#s=${sessionId}`, {
			waitUntil: "domcontentloaded",
			timeout: FLOW_TIMEOUT,
		});
		await waitSurface(page);
		await page.waitForFunction(() => document.querySelector("a2ui-surface") !== null, { timeout: FLOW_TIMEOUT });
		await clickA2uiButton(page, "Approve");
		await waitSurface(page, false);
		await waitFor(
			() =>
				sent.some(
					(frame) =>
						frame.includes('"t":"ui"') &&
						frame.includes("approve") &&
						frame.includes("Ada") &&
						frame.includes("a2ui-tool"),
				),
			FLOW_TIMEOUT,
		).catch(() => {
			throw new Error("a2ui tool fixture Approve did not send the resolved action context");
		});
		await checkNoOverflow(page, "A2UI tool fixture");

		await page.goto(url("cancel"), { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
		await waitSurface(page);
		await page.waitForFunction(() => document.querySelector("a2ui-surface") !== null, { timeout: FLOW_TIMEOUT });
		await clickA2uiButton(page, "Cancel");
		await waitSurface(page, false);
		await waitFor(
			() => sent.some((frame) => frame.includes('"t":"ui"') && frame.includes("cancel")),
			FLOW_TIMEOUT,
		).catch(() => {
			throw new Error("A2UI cancel did not send its action");
		});
		await checkNoOverflow(page, "A2UI cancel");

		await page.goto(url("collapse"), { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
		await waitSurface(page);
		await page.waitForFunction(() => document.querySelector("a2ui-surface") !== null, { timeout: FLOW_TIMEOUT });
		await page.click("#surface .surface-collapse");
		const collapsed = await page.evaluate(
			() => document.querySelector("#surface")?.classList.contains("collapsed") === true,
		);
		assert.equal(collapsed, true, "A2UI panel collapses");
		await page.click("#surface .surface-collapse");
		await page.click("#surface .surface-close");
		await waitSurface(page, false);
		await checkNoOverflow(page, "A2UI collapse");
	} finally {
		await cdp.detach();
	}
}

async function transcriptDistance(page) {
	return await page.evaluate(() => {
		const log = document.querySelector("#log");
		return { distance: log.scrollHeight - log.scrollTop, bottom: log.scrollHeight - log.scrollTop - log.clientHeight };
	});
}

async function clickCompactionControl(page, selector) {
	// A toast can sit over the row; a DOM click still exercises the delegated
	// handler without depending on hit-testing the overlay.
	await page.evaluate((target) => document.querySelector(`#log ${target}`)?.click(), selector);
}

async function runCompactionFlow(page, base, sessionId, hub) {
	await page.goto(`${base}?flow=compaction#s=${sessionId}`, {
		waitUntil: "domcontentloaded",
		timeout: FLOW_TIMEOUT,
	});
	await waitForSession(page);
	await page.type("#input", "/compact keep the API notes");
	await page.click("#send");
	await page.waitForFunction(() => Boolean(document.querySelector("#log .compaction-indicator")), {
		timeout: FLOW_TIMEOUT,
	});
	assert.equal(await page.$eval("#input", (element) => element.disabled), true, "composer locks while compacting");
	assert.equal(
		await page.$eval("#log .compaction-cancel", (element) => element.textContent),
		"cancel",
		"manual compaction offers a plain cancel",
	);
	await page.waitForFunction(() => Boolean(document.querySelector("#log details.compact-boundary")), {
		timeout: FLOW_TIMEOUT,
	});
	await page.waitForFunction(() => !document.querySelector("#log .compaction-indicator"), {
		timeout: FLOW_TIMEOUT,
	});
	assert.equal(await page.$eval("#input", (element) => !element.disabled), true, "composer unlocks after compaction");
	const label = await page.evaluate(
		() => [...document.querySelectorAll("#log details.compact-boundary > summary")].at(-1)?.textContent ?? "",
	);
	assert.match(label, /compacted/);
	assert.match(label, /100 → ~10/);
	await page.evaluate(() => [...document.querySelectorAll("#log details.compact-boundary > summary")].at(-1)?.click());
	const body = await page.evaluate(
		() => [...document.querySelectorAll("#log details.compact-boundary .meta-body")].at(-1)?.textContent ?? "",
	);
	assert.equal(body, "compacted");

	// Cancelling a manual compaction: one tap sends abort, nothing is written.
	const boundaries = await page.$$eval("#log details.compact-boundary", (nodes) => nodes.length);
	await page.type("#input", "/compact keep the API notes");
	await page.click("#send");
	await page.waitForSelector("#log .compaction-cancel", { timeout: FLOW_TIMEOUT });
	await clickCompactionControl(page, ".compaction-cancel");
	await page.waitForFunction(() => !document.querySelector("#log .compaction-indicator"), {
		timeout: FLOW_TIMEOUT,
	});
	assert.equal(await page.$eval("#input", (element) => !element.disabled), true, "cancel restores the composer");
	assert.equal(
		await page.$$eval("#log details.compact-boundary", (nodes) => nodes.length),
		boundaries,
		"a cancelled compaction writes no boundary",
	);

	// An automatic compaction also ends the turn, so its control confirms first.
	await inject(hub, sessionId, { type: "compaction_start", reason: "threshold" });
	await page.waitForSelector("#log .compaction-cancel", { timeout: FLOW_TIMEOUT });
	assert.equal(
		await page.$eval("#log .compaction-cancel", (element) => element.textContent),
		"cancel compaction and stop turn",
		"automatic compaction spells out the turn abort",
	);
	await clickCompactionControl(page, ".compaction-cancel");
	await page.waitForSelector("#log .compaction-cancel-confirm", { timeout: FLOW_TIMEOUT });
	assert.equal(await page.$("#log .compaction-cancel"), null, "the first tap only asks");
	await clickCompactionControl(page, ".compaction-cancel-dismiss");
	await page.waitForSelector("#log .compaction-cancel", { timeout: FLOW_TIMEOUT });
	assert.equal(await page.$("#log .compaction-cancel-confirm"), null, "keep compacting backs out of the confirm");
	await clickCompactionControl(page, ".compaction-cancel");
	await page.waitForSelector("#log .compaction-cancel-confirm", { timeout: FLOW_TIMEOUT });
	await clickCompactionControl(page, ".compaction-cancel-confirm");
	await inject(hub, sessionId, { type: "compaction_end", reason: "threshold", aborted: true });
	await page.waitForFunction(() => !document.querySelector("#log .compaction-indicator"), {
		timeout: FLOW_TIMEOUT,
	});
	assert.equal(await page.$eval("#input", (element) => !element.disabled), true, "auto cancel restores the composer");
	assert.equal(
		await page.$$eval("#log details.compact-boundary", (nodes) => nodes.length),
		boundaries,
		"a cancelled auto compaction writes no boundary",
	);
	await checkNoOverflow(page, "compaction");
}

async function runHistoryFlow(page, base, sessionId) {
	await page.goto(`${base}?flow=history#s=${sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	const stamps = await page.evaluate(() => ({
		user: [...document.querySelectorAll("#log .block.user .msg-time")].map((node) => node.textContent ?? ""),
		assistant: [...document.querySelectorAll("#log .block.assistant .msg-time")].map((node) => node.textContent ?? ""),
	}));
	assert.ok(stamps.user.length > 0, "snapshot user messages show a timestamp");
	assert.ok(stamps.assistant.length > 0, "snapshot assistant messages show a timestamp");
	for (const stamp of [...stamps.user, ...stamps.assistant])
		assert.match(stamp, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, "older snapshot message uses the dated clock");
	const earlier = await page.waitForSelector("#log button.earlier", { timeout: FLOW_TIMEOUT });
	assert.ok(earlier, "load earlier is offered for a 320-entry session");

	// Click through the DOM: a Puppeteer click scrolls the button into view,
	// which would move the reading position before the prepend.
	await page.evaluate(() => {
		const log = document.querySelector("#log");
		log.scrollTop = log.scrollHeight;
	});
	const before = await transcriptDistance(page);
	const blocks = await page.evaluate(() => document.querySelectorAll("#log .block").length);
	await page.evaluate(() => document.querySelector("#log button.earlier").click());
	await page.waitForFunction(
		(blocks) => {
			const button = document.querySelector("#log button.earlier");
			return document.querySelectorAll("#log .block").length > blocks && (!button || button.disabled === false);
		},
		{ timeout: FLOW_TIMEOUT },
		blocks,
	);
	const after = await transcriptDistance(page);
	assert.equal(
		after.distance,
		before.distance,
		`load earlier preserves reading distance (${after.distance} != ${before.distance})`,
	);

	await page.evaluate(() => {
		document.querySelector("#log").scrollTop = 0;
	});
	await page.waitForSelector("#jump:not([hidden])", { timeout: FLOW_TIMEOUT });
	await page.evaluate(() => document.querySelector("#jump").click());
	// The jump control smooth-scrolls, so wait for the animation to settle.
	await page
		.waitForFunction(
			() => {
				const log = document.querySelector("#log");
				return log.scrollHeight - log.scrollTop - log.clientHeight <= 1;
			},
			{ timeout: FLOW_TIMEOUT },
		)
		.catch(() => {});
	await page.waitForFunction(() => document.querySelector("#jump")?.hidden === true, { timeout: FLOW_TIMEOUT });
	const jumped = await transcriptDistance(page);
	// Chrome's smooth scroll settles one pixel short of the clamp; anything
	// larger is a real regression in the jump control.
	assert.ok(jumped.bottom >= 0 && jumped.bottom <= 1, `jump to newest reaches the bottom (${jumped.bottom} px away)`);
	await checkNoOverflow(page, "history windows");
}

async function runParkFlow(page, base, sessionId) {
	// Count WebSocket constructions: returning to a parked session must not add one.
	await page.evaluateOnNewDocument(() => {
		const Native = window.WebSocket;
		window.__pixipSockets = 0;
		window.WebSocket = new Proxy(Native, {
			construct(target, args) {
				window.__pixipSockets += 1;
				return new target(...args);
			},
		});
	});
	await page.goto(`${base}#s=${sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	const beforeBack = await page.evaluate(() => window.__pixipSockets);
	await page.evaluate(() => document.querySelector("#back").click());
	await page.waitForSelector("#list .project-card", { timeout: FLOW_TIMEOUT });
	await page.waitForFunction(() => !document.querySelector("#list").hidden, { timeout: FLOW_TIMEOUT });
	const onList = await page.evaluate(() => window.__pixipSockets);
	assert.ok(onList > beforeBack, "leaving the session opens the dashboard socket");

	await openProjectForSession(page, sessionId);
	await page.evaluate((id) => document.querySelector(`.row[data-id="${id}"] .row-open`)?.click(), sessionId);
	await waitForSession(page);
	const backInSession = await page.evaluate(() => window.__pixipSockets);
	assert.equal(backInSession, onList, "returning to a parked session opens no new WebSocket");
	await checkNoOverflow(page, "parked session return");
}

async function runToolAttachFlow(page, base, sessionId, hub) {
	const start = {
		type: "tool_execution_start",
		toolCallId: "call-attach",
		toolName: "bash",
		args: { command: "npm run check" },
	};
	const end = {
		type: "tool_execution_end",
		toolCallId: "call-attach",
		toolName: "bash",
		isError: false,
		durationMs: 1200,
		result: { content: [{ type: "text", text: "all green" }] },
	};
	const liveRow = '#log .activity-row[data-activity-live="1"]';
	const drawerCard = '#activity-drawer .tool[data-call="call-attach"]';
	const cards = () => page.evaluate((selector) => document.querySelectorAll(selector).length, drawerCard);

	// Start a tool while this page is on the dashboard, then attach: the running
	// call has no JSONL entry and its original start predates the socket.
	await page.goto(base, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await page.waitForSelector("#list .project-card", { timeout: FLOW_TIMEOUT });
	await inject(hub, sessionId, start);
	await openProjectForSession(page, sessionId);
	await page.evaluate((id) => document.querySelector(`.row[data-id="${id}"] .row-open`)?.click(), sessionId);
	await waitForSession(page);
	await page.waitForSelector(liveRow, { timeout: FLOW_TIMEOUT });
	assert.equal(
		await page.evaluate(() => document.querySelectorAll("#log .tool[data-call='call-attach']").length),
		0,
		"a non-visible running tool stays out of main chat",
	);
	await page.click(`${liveRow} .activity-chip`);
	await page.waitForFunction(() => document.querySelector("#activity-drawer")?.hidden === false);
	await page.waitForSelector(drawerCard, { timeout: FLOW_TIMEOUT });
	assert.equal(await cards(), 1, "the running tool appears once in the activity drawer");
	const name = await page.evaluate(
		(selector) => document.querySelector(`${selector} .tool-name`)?.textContent,
		drawerCard,
	);
	const arg = await page.evaluate(
		(selector) => document.querySelector(`${selector} .tool-arg`)?.textContent,
		drawerCard,
	);
	assert.equal(name, "bash", "the replayed activity carries the tool name");
	assert.match(arg ?? "", /npm run check/, "the replayed activity carries the summarized args");

	// A start that also sat in the attach buffer, or a repeated same-id start,
	// refreshes the existing activity item instead of adding a second one.
	await inject(hub, sessionId, start);
	await delay(150);
	assert.equal(await cards(), 1, "a duplicate start adds no second drawer card");

	// The end lands on the same activity item instead of being dropped.
	await inject(hub, sessionId, end);
	await page.waitForFunction(
		(selector) => document.querySelector(`${selector} .tool-out`)?.textContent === "all green",
		{ timeout: FLOW_TIMEOUT },
		drawerCard,
	);
	assert.equal(await cards(), 1, "the end updates the same drawer card, no second card");
	assert.equal(
		await page.evaluate(() => document.querySelectorAll("#log .tool[data-call='call-attach']").length),
		0,
		"the finished non-visible tool still stays out of main chat",
	);
	await page.click("#activity-drawer .activity-drawer-close");
	await page.waitForFunction(() => document.querySelector("#activity-drawer")?.hidden === true, {
		timeout: FLOW_TIMEOUT,
	});
	await checkNoOverflow(page, "running tool activity drawer");
}

async function runNoiseReductionFlow(page, base, sessionId, hub) {
	const gotoSession = async () => {
		await page.goto(`${base}?flow=noise#s=${sessionId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
		await waitForSession(page);
	};
	const clickRow = async (owner) => {
		const clicked = await page.evaluate((owner) => {
			const button = document.querySelector(`#log .activity-wrench[data-activity-owner="${owner}"]`);
			button?.click();
			return Boolean(button);
		}, owner);
		assert.equal(clicked, true, `activity wrench ${owner} is clickable`);
	};
	const openMenu = async () => {
		await page.evaluate(() => document.querySelector("#more")?.click());
		await page.waitForSelector("#bar-menu:not([hidden])", { timeout: FLOW_TIMEOUT });
	};

	await gotoSession();
	const inline = await page.evaluate(() => {
		const log = document.querySelector("#log");
		return {
			thinking: log.querySelectorAll("details.thinking-indicator").length,
			tool: log.querySelectorAll(".tool[data-call]:not(.image-card), .tool-host").length,
			bash: log.querySelectorAll(".block.bash").length,
			rows: log.querySelectorAll('.activity-row:not([data-activity-live="1"])').length,
			wrenches: log.querySelectorAll(".activity-wrench").length,
			text: log.textContent ?? "",
		};
	});
	assert.equal(inline.thinking, 0, "main chat paints no inline thinking box");
	assert.equal(inline.tool, 0, "main chat paints no non-visible tool card");
	assert.equal(inline.bash, 0, "main chat paints no inline bash card");
	assert.equal(inline.rows, 0, "main chat paints no historical activity rows");
	assert.ok(inline.wrenches >= 3, `fixture owners have activity wrenches (${inline.wrenches})`);
	assert.equal(
		await page.evaluate(() =>
			Boolean(
				document
					.querySelector(
						'#log .entry[data-entry="h326"] .block-head .activity-wrench[data-activity-owner="entry:h326"]',
					)
					?.closest(".block-head")
					?.querySelector(":scope > .who"),
			),
		),
		true,
		"activity wrench sits inline with the message byline",
	);
	assert.deepEqual(
		await page.evaluate(() =>
			[...document.querySelectorAll('#log .entry[data-entry="h326"] .block-head .reftag-actions > button')].map(
				(node) => node.className,
			),
		),
		["reftag-copy", "activity-wrench", "reftag-more"],
		"activity wrench sits between the # and … buttons",
	);
	assert.equal(inline.text.includes("fixture-needle thought"), false, "thinking text is absent from main chat");
	assert.equal(inline.text.includes("fixture-tool-needle output"), false, "tool output is absent from main chat");
	assert.equal(inline.text.includes("fixture-bash-needle"), false, "bash output is absent from main chat");
	assert.equal(
		await page.evaluate(() => document.querySelectorAll('#log .tool.image-card[data-call="fixture-img-call"]').length),
		1,
		"visible show_image_to_user card stays in main chat",
	);
	assert.equal(
		await page.evaluate(
			() =>
				document
					.querySelector('#log .tool.image-card[data-call="fixture-img-call"] img')
					?.getAttribute("src")
					?.startsWith("data:image/png;base64,") === true,
		),
		true,
		"visible image card renders the image thumbnail",
	);

	// Historical drawer: opened from a row, switches owners, expands entries and closes.
	await clickRow("entry:h326");
	await page.waitForSelector("#activity-drawer:not([hidden]) .tool[data-call='fixture-call-1']", {
		timeout: FLOW_TIMEOUT,
	});
	const drawerLayout = await page.evaluate(() => {
		const drawer = document.querySelector("#activity-drawer");
		const log = document.querySelector("#activity-drawer .activity-drawer-log");
		return {
			rows: document.querySelectorAll("#activity-drawer .activity-entry").length,
			overflow: getComputedStyle(log).overflowY,
			transcriptHeight: document.querySelector("#log").clientHeight,
			drawerMaxHeight: getComputedStyle(drawer).maxHeight,
			drawerHeight: drawer.getBoundingClientRect().height,
			composerVisible: document.querySelector("#composer").hidden === false,
		};
	});
	assert.equal(drawerLayout.rows, 1, "tool owner drawer shows its elided tool entry");
	assert.equal(drawerLayout.overflow, "auto", "drawer log scrolls internally");
	assert.ok(drawerLayout.transcriptHeight > 0, "capped drawer leaves transcript sliver visible");
	const drawerSliver = /^calc\(100% - ([0-9.]+)px\)$/.exec(drawerLayout.drawerMaxHeight);
	assert.ok(
		drawerSliver && Number.parseFloat(drawerSliver[1]) <= 64,
		`drawer cap uses almost the full session height with a small transcript sliver (${drawerLayout.drawerMaxHeight})`,
	);
	assert.ok(drawerLayout.composerVisible, "composer stays visible with drawer open");
	await page.evaluate(() =>
		document.querySelector("#activity-drawer .tool[data-call='fixture-call-1'] > summary")?.click(),
	);
	await page.waitForFunction(
		() =>
			document
				.querySelector("#activity-drawer .tool[data-call='fixture-call-1'] .tool-out")
				?.textContent?.includes("fixture-tool-needle output") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	assert.equal(
		await page.evaluate(() =>
			document.querySelector('#log .activity-wrench[data-activity-owner="entry:h326"]')?.classList.contains("selected"),
		),
		true,
		"selected wrench button shows active state",
	);
	// Switch to the thinking owner in the same drawer.
	await clickRow("entry:h323");
	await page.waitForFunction(
		() =>
			document
				.querySelector("#activity-drawer .activity-entry.thinking-entry")
				?.textContent?.includes("fixture-needle thought about login") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	await page.evaluate(() => document.querySelector("#activity-drawer .thinking-indicator > summary")?.click());
	await page.waitForFunction(
		() => document.querySelector("#activity-drawer .thinking-indicator")?.hasAttribute("open") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	await page.click("#activity-drawer .activity-drawer-close");
	await page.waitForFunction(() => document.querySelector("#activity-drawer")?.hidden === true, {
		timeout: FLOW_TIMEOUT,
	});
	assert.equal(
		await page.evaluate(() => document.querySelectorAll("#log .activity-wrench.selected").length),
		0,
		"closing the drawer clears selected state",
	);

	// Overflow-menu live-row mode preference still toggles and persists.
	await openMenu();
	assert.match(
		await page.$eval("#activity-mode", (node) => node.textContent ?? ""),
		/activity: icons → summary/,
		"menu shows the current icons mode and next summary mode",
	);
	await checkNoOverflow(page, "activity mode menu");
	await page.click("#activity-mode");
	assert.equal(
		await page.evaluate(() => localStorage.getItem("pixip.activityAffordance")),
		"summary",
		"mode preference is stored locally",
	);
	await page.evaluate(() => document.body.click());
	await page.reload({ waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	assert.equal(
		await page.evaluate(() => localStorage.getItem("pixip.activityAffordance")),
		"summary",
		"summary mode persists across reload",
	);
	await openMenu();
	assert.match(await page.$eval("#activity-mode", (node) => node.textContent ?? ""), /activity: summary → icons/);
	await page.click("#activity-mode");
	await page.evaluate(() => document.body.click());

	// Composer stays usable while the drawer is open.
	await clickRow("entry:h328");
	await page.waitForSelector("#activity-drawer:not([hidden]) .activity-entry.bash-entry", { timeout: FLOW_TIMEOUT });
	await setComposer(page, "draft while watching activity");
	assert.equal(await page.$eval("#input", (node) => node.value), "draft while watching activity");
	assert.deepEqual(
		await page.evaluate(() => ({
			composer: document.querySelector("#composer").hidden === false,
			drawer: document.querySelector("#activity-drawer").hidden === false,
			sendDisabled: document.querySelector("#send").disabled,
		})),
		{ composer: true, drawer: true, sendDisabled: false },
	);
	await setComposer(page, "");

	// Live turn: temp row opens drawer on live, streams, then shows message sent.
	await inject(hub, sessionId, { type: "agent_start" });
	await page.waitForSelector('#log .activity-row[data-activity-live="1"]', { timeout: FLOW_TIMEOUT });
	await inject(hub, sessionId, {
		type: "message_start",
		message: { role: "assistant", timestamp: 1735689601000, content: [] },
	});
	await inject(hub, sessionId, {
		type: "message_update",
		assistantMessageEvent: { type: "thinking_delta", delta: "live needle thought" },
	});
	await page.waitForFunction(
		() =>
			document
				.querySelector('#log .activity-row[data-activity-live="1"] .activity-chip')
				?.textContent?.includes("thinking") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	await page.click('#log .activity-row[data-activity-live="1"] .activity-chip');
	await page.waitForSelector("#activity-drawer:not([hidden]) .activity-entry.thinking-entry", {
		timeout: FLOW_TIMEOUT,
	});
	await page.waitForFunction(
		() =>
			document.querySelector("#activity-drawer .thinking-entry")?.textContent?.includes("live needle thought") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	await inject(hub, sessionId, {
		type: "message_update",
		assistantMessageEvent: { type: "thinking_delta", delta: " continues" },
	});
	await page.waitForFunction(
		() =>
			document
				.querySelector("#activity-drawer .thinking-entry")
				?.textContent?.includes("live needle thought continues") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	await inject(hub, sessionId, {
		type: "tool_execution_start",
		toolCallId: "live-call-1",
		toolName: "read",
		args: { path: "live.js" },
	});
	await page.waitForSelector('#activity-drawer .tool[data-call="live-call-1"]', { timeout: FLOW_TIMEOUT });
	assert.equal(
		await page.evaluate(() => document.querySelectorAll('#log .tool[data-call="live-call-1"]').length),
		0,
		"live non-visible tool stays out of main chat",
	);
	await inject(hub, sessionId, {
		type: "tool_execution_update",
		toolCallId: "live-call-1",
		partialResult: { content: [{ type: "text", text: "partial live output" }] },
	});
	await page.waitForFunction(
		() =>
			document
				.querySelector('#activity-drawer .tool[data-call="live-call-1"] .tool-out')
				?.textContent?.includes("partial live output") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	await inject(hub, sessionId, {
		type: "tool_execution_end",
		toolCallId: "live-call-1",
		toolName: "read",
		isError: false,
		durationMs: 42,
		result: { content: [{ type: "text", text: "final live tool output" }] },
	});
	await page.waitForFunction(
		() =>
			document
				.querySelector('#activity-drawer .tool[data-call="live-call-1"] .tool-out')
				?.textContent?.includes("final live tool output") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	await inject(hub, sessionId, {
		type: "message_end",
		message: {
			role: "assistant",
			timestamp: 1735689601000,
			content: [{ type: "text", text: "live final answer" }],
		},
	});
	await page.waitForFunction(
		() => document.querySelector("#activity-drawer .activity-drawer-status")?.textContent === "message sent",
		{ timeout: FLOW_TIMEOUT },
	);
	assert.equal(
		await page.evaluate(() => document.querySelector("#activity-drawer")?.hidden === false),
		true,
		"turn end keeps the drawer open",
	);
	assert.equal(
		await page.evaluate(() => document.querySelectorAll('#log .activity-row[data-activity-live="1"]').length),
		0,
		"turn end removes the temporary live row",
	);
	assert.equal(
		await page.evaluate(() =>
			[...document.querySelectorAll("#log .activity-wrench")].some((button) =>
				(button.dataset.activityOwner ?? "").startsWith("live-answer:"),
			),
		),
		true,
		"finished live activity is represented by its message wrench",
	);
	assert.equal(
		await page.evaluate(() =>
			[...document.querySelectorAll("#log .activity-wrench")].some(
				(button) =>
					(button.dataset.activityOwner ?? "").startsWith("live-answer:") &&
					button.closest(".block-head")?.querySelector(":scope > .who"),
			),
		),
		true,
		"finished live activity wrench sits inline with the assistant byline",
	);
	await inject(hub, sessionId, { type: "agent_settled" });
	assert.match(await page.$eval("#log", (node) => node.textContent ?? ""), /live final answer/);
	assert.equal(
		await page.$eval("#activity-drawer .activity-drawer-status", (node) => node.textContent),
		"message sent",
	);
	await page.click("#activity-drawer .activity-drawer-close");
	await page.waitForFunction(() => document.querySelector("#activity-drawer")?.hidden === true, {
		timeout: FLOW_TIMEOUT,
	});

	// A steering message closes the live activity span before it: that activity
	// becomes a trailing owner ahead of the user block, not wiped by the next
	// continuation's agent_start.
	await inject(hub, sessionId, { type: "agent_start" });
	await page.waitForSelector('#log .activity-row[data-activity-live="1"]', { timeout: FLOW_TIMEOUT });
	await inject(hub, sessionId, {
		type: "tool_execution_start",
		toolCallId: "steer-call-1",
		toolName: "read",
		args: { path: "before-steer.js" },
	});
	await page.waitForFunction(
		() =>
			document
				.querySelector('#log .activity-row[data-activity-live="1"] .activity-chip.tool')
				?.getAttribute("title")
				?.includes("before-steer.js") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	await inject(hub, sessionId, { type: "agent_start" });
	await inject(hub, sessionId, {
		type: "message_start",
		message: {
			role: "user",
			timestamp: 1735689602000,
			content: [{ type: "text", text: "steer mid-turn" }],
		},
	});
	await page.waitForFunction(
		() => {
			const nodes = [...document.querySelector("#log").children];
			const trailing = nodes.findIndex((node) => node.classList.contains("activity-trailing"));
			const steer = nodes.findIndex(
				(node) =>
					node.classList.contains("block") &&
					node.textContent?.includes("steer mid-turn") &&
					node.classList.contains("user"),
			);
			const live = nodes.findIndex((node) => node.matches?.('.activity-row[data-activity-live="1"]'));
			return trailing >= 0 && steer > trailing && live > steer;
		},
		{ timeout: FLOW_TIMEOUT },
	);
	assert.equal(
		await page.evaluate(
			() =>
				document.querySelector("#log .activity-trailing .activity-wrench")?.dataset.activityOwner ===
				"trailing-before:1735689602000",
		),
		true,
		"activity before a steering message stays as its trailing owner keyed by the steer timestamp",
	);
	await inject(hub, sessionId, {
		type: "tool_execution_start",
		toolCallId: "steer-call-2",
		toolName: "read",
		args: { path: "after-steer.js" },
	});
	await inject(hub, sessionId, {
		type: "message_end",
		message: {
			role: "assistant",
			timestamp: 1735689603000,
			content: [{ type: "text", text: "steered live answer" }],
		},
	});
	await page.waitForFunction(
		() => document.querySelector("#log")?.textContent?.includes("steered live answer") === true,
		{ timeout: FLOW_TIMEOUT },
	);
	await inject(hub, sessionId, { type: "agent_settled" });

	// Search hits for elided thinking/tool/bash open the owning drawer entry.
	const searchHit = async (query, entryId, enableTools, expectedSelector, expectedText) => {
		await page.keyboard.down("Control");
		await page.keyboard.press("f");
		await page.keyboard.up("Control");
		await page.waitForSelector("#search-panel:not([hidden])", { timeout: FLOW_TIMEOUT });
		await page.evaluate(
			({ enableTools }) => {
				const thinking = document.querySelector("#search-thinking");
				if (!thinking.checked) thinking.click();
				const tools = document.querySelector("#search-tools");
				if (tools.checked !== enableTools) tools.click();
				const input = document.querySelector("#search-input");
				input.value = "";
			},
			{ enableTools },
		);
		await page.type("#search-input", query);
		await page.waitForSelector(`#search-results .search-result[data-entry="${entryId}"]`, { timeout: FLOW_TIMEOUT });
		await page.evaluate(
			(entryId) => document.querySelector(`#search-results .search-result[data-entry="${entryId}"]`)?.click(),
			entryId,
		);
		await page.waitForSelector(`#activity-drawer:not([hidden]) ${expectedSelector}`, { timeout: FLOW_TIMEOUT });
		await page.waitForFunction(
			({ selector, expectedText }) =>
				document.querySelector(`#activity-drawer ${selector}`)?.textContent?.includes(expectedText) === true,
			{ timeout: FLOW_TIMEOUT },
			{ selector: expectedSelector, expectedText },
		);
		await page.waitForFunction(() => document.querySelector("#activity-drawer .search-hit") !== null, {
			timeout: FLOW_TIMEOUT,
		});
		assert.equal(
			await page.evaluate(() => document.querySelector("#search-panel").hidden === true),
			true,
			"search panel closes after jumping to the activity hit",
		);
		await page.click("#activity-drawer .activity-drawer-close");
		await page.waitForFunction(() => document.querySelector("#activity-drawer")?.hidden === true, {
			timeout: FLOW_TIMEOUT,
		});
	};
	await searchHit(
		"fixture-needle thought",
		"h323",
		false,
		".activity-entry.thinking-entry",
		"fixture-needle thought about login",
	);
	await searchHit(
		"fixture-tool-needle output",
		"h325",
		true,
		'.tool[data-call="fixture-call-1"]',
		"fixture-tool-needle output",
	);
	await searchHit("fixture-bash-needle", "h327", true, ".activity-entry.bash-entry", "fixture-bash-needle");
	await checkNoOverflow(page, "noise reduction drawer and search");
}

async function runReloadLiveActivityFlow(page, base, fixture, viewport) {
	const sessionId = fixture.sessionId;
	const original = await readFile(fixture.sessionPath, "utf8");
	const persisted = [
		{
			type: "message",
			id: "reload-user-1",
			parentId: "h330",
			timestamp: "2026-11-21T00:00:20.000Z",
			message: { role: "user", content: [{ type: "text", text: `reload live turn ${viewport.width}` }] },
		},
		{
			type: "message",
			id: "reload-assistant-1",
			parentId: "reload-user-1",
			timestamp: "2026-11-21T00:00:21.000Z",
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: `reload persisted thought ${viewport.width}` },
					{ type: "toolCall", id: "reload-call-1", name: "read", arguments: { path: "reload-before.js" } },
				],
			},
		},
	];
	const liveRow = '#log .activity-row[data-activity-live="1"]';
	try {
		await page.goto(`${base}?flow=reload-live#s=${sessionId}`, {
			waitUntil: "domcontentloaded",
			timeout: FLOW_TIMEOUT,
		});
		await waitForSession(page);
		// Persist current-turn activity and make the live child busy with the same
		// unresolved tool call the attach replay will send.
		await appendFile(fixture.sessionPath, `${persisted.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
		await inject(fixture.hub, sessionId, { type: "agent_start" });
		await inject(fixture.hub, sessionId, {
			type: "tool_execution_start",
			toolCallId: "reload-call-1",
			toolName: "read",
			args: { path: "reload-before.js" },
		});
		await page.reload({ waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
		await waitForSession(page);
		await page.waitForSelector(liveRow, { timeout: FLOW_TIMEOUT });

		// Persisted trailing activity survived the reload in the live row, and the
		// replayed unresolved start updated that item instead of adding a second.
		const live = await page.evaluate((selector) => {
			const row = document.querySelector(selector);
			return {
				thinking: [...row.querySelectorAll(".activity-chip.thinking")].map((node) => node.title),
				tools: [...row.querySelectorAll(".activity-chip.tool")].map((node) => node.title),
				trailing: document.querySelectorAll("#log .activity-trailing").length,
			};
		}, liveRow);
		assert.equal(live.thinking.length, 1, "pre-reload thinking seeds the live row");
		assert.match(live.thinking[0] ?? "", new RegExp(`reload persisted thought ${viewport.width}`));
		assert.equal(live.tools.length, 1, "the replayed tool start does not duplicate the seeded tool");
		assert.match(live.tools[0] ?? "", /read · reload-before\.js · running/);
		assert.equal(live.trailing, 0, "the seeded final trailing owner is not also painted in the transcript");

		await page.evaluate(() =>
			document.querySelector('#log .activity-row[data-activity-live="1"] .activity-chip')?.click(),
		);
		await page.waitForSelector("#activity-drawer:not([hidden])", { timeout: FLOW_TIMEOUT });
		await page.waitForSelector('#activity-drawer .tool[data-call="reload-call-1"]', { timeout: FLOW_TIMEOUT });
		assert.equal(
			await page.evaluate(() => document.querySelectorAll('#activity-drawer .tool[data-call="reload-call-1"]').length),
			1,
			"one seeded tool card in the live drawer",
		);
		assert.match(
			await page.$eval("#activity-drawer", (node) => node.textContent ?? ""),
			new RegExp(`reload persisted thought ${viewport.width}`),
			"the seeded thought is available in the live drawer",
		);

		// The tool end lands on the seeded item rather than creating another.
		await inject(fixture.hub, sessionId, {
			type: "tool_execution_end",
			toolCallId: "reload-call-1",
			toolName: "read",
			isError: false,
			result: { content: [{ type: "text", text: "reload tool finished" }] },
		});
		await page.waitForFunction(
			() =>
				document
					.querySelector('#activity-drawer .tool[data-call="reload-call-1"] .tool-out')
					?.textContent?.includes("reload tool finished") === true,
			{ timeout: FLOW_TIMEOUT },
		);
		assert.equal(
			await page.evaluate(() => document.querySelectorAll('#activity-drawer .tool[data-call="reload-call-1"]').length),
			1,
			"the end updates the single seeded tool",
		);
		await checkNoOverflow(page, "reload live activity");
	} finally {
		await inject(fixture.hub, sessionId, { type: "agent_settled" }).catch(() => {});
		await writeFile(fixture.sessionPath, original);
	}
}

async function runReloadSteerActivityFlow(page, base, fixture, viewport) {
	const sessionId = fixture.sessionId;
	const original = await readFile(fixture.sessionPath, "utf8");
	const width = viewport.width;
	const userTs = 1735689610000;
	const steerTs = 1735689611000;
	const beforeCall = `steer-before-${width}`;
	const afterCall = `steer-after-${width}`;
	const persisted = [
		{
			type: "message",
			id: `steer-user-1-${width}`,
			parentId: "h330",
			timestamp: new Date(userTs).toISOString(),
			message: {
				role: "user",
				timestamp: userTs,
				content: [{ type: "text", text: `steer reload prompt ${width}` }],
			},
		},
		{
			type: "message",
			id: `steer-assistant-1-${width}`,
			parentId: `steer-user-1-${width}`,
			timestamp: new Date(userTs + 1).toISOString(),
			message: {
				role: "assistant",
				timestamp: userTs + 1,
				content: [
					{ type: "thinking", thinking: `pre-steer thought ${width}` },
					{ type: "toolCall", id: beforeCall, name: "read", arguments: { path: "steer-before.js" } },
				],
			},
		},
		{
			type: "message",
			id: `steer-user-2-${width}`,
			parentId: `steer-assistant-1-${width}`,
			timestamp: new Date(steerTs).toISOString(),
			message: {
				role: "user",
				timestamp: steerTs,
				content: [{ type: "text", text: `steer reload steer ${width}` }],
			},
		},
		{
			type: "message",
			id: `steer-assistant-2-${width}`,
			parentId: `steer-user-2-${width}`,
			timestamp: new Date(steerTs + 1).toISOString(),
			message: {
				role: "assistant",
				timestamp: steerTs + 1,
				content: [
					{ type: "thinking", thinking: `post-steer thought ${width}` },
					{ type: "toolCall", id: afterCall, name: "read", arguments: { path: "steer-after.js" } },
				],
			},
		},
	];
	const liveRow = '#log .activity-row[data-activity-live="1"]';
	const ownerKey = `trailing-before:${steerTs}`;
	try {
		await page.goto(`${base}?flow=reload-steer#s=${sessionId}`, {
			waitUntil: "domcontentloaded",
			timeout: FLOW_TIMEOUT,
		});
		await waitForSession(page);
		await appendFile(fixture.sessionPath, `${persisted.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
		await inject(fixture.hub, sessionId, { type: "agent_start" });
		await inject(fixture.hub, sessionId, {
			type: "tool_execution_start",
			toolCallId: afterCall,
			toolName: "read",
			args: { path: "steer-after.js" },
		});
		await page.reload({ waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
		await waitForSession(page);
		await page.waitForSelector(liveRow, { timeout: FLOW_TIMEOUT });

		const seeded = await page.evaluate((selector) => {
			const row = document.querySelector(selector);
			return {
				thinking: [...row.querySelectorAll(".activity-chip.thinking")].map((node) => node.title),
				tools: [...row.querySelectorAll(".activity-chip.tool")].map((node) => node.title),
				trailing: document.querySelectorAll("#log .activity-trailing").length,
			};
		}, liveRow);
		assert.equal(seeded.thinking.length, 1, "post-steer thinking seeds the live row");
		assert.match(seeded.thinking[0] ?? "", new RegExp(`post-steer thought ${width}`));
		assert.deepEqual(
			seeded.tools,
			["read · steer-after.js · running"],
			"the replayed post-steer tool start updates the seeded item",
		);
		assert.equal(seeded.trailing, 0, "pre-steer activity attaches to its preceding visible prompt");

		await page.waitForSelector(`#log .activity-wrench[data-activity-owner="${ownerKey}"]`, {
			timeout: FLOW_TIMEOUT,
		});
		assert.equal(
			await page.evaluate((ownerKey) => {
				const button = document.querySelector(`#log .activity-wrench[data-activity-owner="${ownerKey}"]`);
				return button?.closest(".block.user")?.textContent?.includes(`steer reload prompt`) === true;
			}, ownerKey),
			true,
			"the trailing owner wrench sits on the preceding visible message byline",
		);

		await page.evaluate((ownerKey) => {
			document.querySelector(`#log .activity-wrench[data-activity-owner="${ownerKey}"]`)?.click();
		}, ownerKey);
		await page.waitForSelector(`#activity-drawer:not([hidden]) .tool[data-call="${beforeCall}"]`, {
			timeout: FLOW_TIMEOUT,
		});
		assert.match(
			await page.$eval("#activity-drawer", (node) => node.textContent ?? ""),
			new RegExp(`pre-steer thought ${width}`),
			"the reloaded trailing owner opens its pre-steer activity in the drawer",
		);
		assert.equal(
			await page.evaluate(
				(ownerKey) =>
					document
						.querySelector(`#log .activity-wrench[data-activity-owner="${ownerKey}"]`)
						?.classList.contains("selected") === true,
				ownerKey,
			),
			true,
			"the reloaded trailing owner selection is stable",
		);
		await page.click("#activity-drawer .activity-drawer-close");
		await page.waitForFunction(() => document.querySelector("#activity-drawer")?.hidden === true, {
			timeout: FLOW_TIMEOUT,
		});
		await checkNoOverflow(page, "reload steer activity");
	} finally {
		await inject(fixture.hub, sessionId, { type: "agent_settled" }).catch(() => {});
		await writeFile(fixture.sessionPath, original);
	}
}

async function waitProject(page, repo) {
	await page.waitForFunction(
		(repo) =>
			[...document.querySelectorAll("#list section.project-card")].some((section) => section.dataset.cwd === repo),
		{ timeout: FLOW_TIMEOUT },
		repo,
	);
}

async function openProject(page, repo) {
	await page.evaluate((repo) => {
		const card = [...document.querySelectorAll("#list section.project-card")].find(
			(section) => section.dataset.cwd === repo,
		);
		card?.querySelector(".project-open")?.click();
	}, repo);
	await page.waitForSelector(`#list section.project-page[data-cwd="${repo}"]`, { timeout: FLOW_TIMEOUT });
}

async function openGroupMenu(page, selector) {
	await page.evaluate((selector) => document.querySelector(`${selector} .group-new`)?.click(), selector);
	await page.waitForSelector(`${selector} .group-menu`, { timeout: FLOW_TIMEOUT });
}

async function runWorktreeFlow(page, base, fixture) {
	await page.goto(base, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitProject(page, fixture.repo);

	const buttons = await page.evaluate(() => ({
		plain: Boolean(document.querySelector("#new-row .new-plain")),
		worktree: Boolean(document.querySelector("#new-row .new-worktree")),
	}));
	assert.deepEqual(buttons, { plain: true, worktree: true }, "top form has both new buttons");

	// Top form: "new with worktree" fetches the repo and opens the confirm step.
	await page.$eval(
		"#new-row input",
		(input, repo) => {
			input.value = repo;
		},
		fixture.repo,
	);
	await page.click("#new-row .new-worktree");
	await page.waitForSelector("#sheet .worktree-new", { timeout: FLOW_TIMEOUT });
	const form = await page.evaluate(() => ({
		slug: document.querySelector("#sheet .worktree-new input")?.value ?? "",
		preview: document.querySelector("#sheet .worktree-preview")?.textContent ?? "",
	}));
	assert.ok(form.slug.length > 0, "worktree slug is prefilled");
	assert.match(form.preview, /pixip_worktrees/, "confirm step names the resulting directory");
	assert.match(form.preview, /pixip\//, "confirm step names the resulting branch");
	await page.click("#sheet .sheet-actions button:last-child");
	await page.waitForFunction(() => document.querySelector("#sheet")?.hidden === true, { timeout: FLOW_TIMEOUT });

	await openProject(page, fixture.repo);
	const repoSelector = `#list section.project-page[data-cwd="${fixture.repo}"]`;
	await page.waitForSelector(`${repoSelector} section.worktree-group`, { timeout: FLOW_TIMEOUT });
	await openGroupMenu(page, repoSelector);
	const parentMenu = await page.evaluate(() =>
		[...document.querySelectorAll("#list .group-menu button")].map((button) => (button.textContent ?? "").trim()),
	);
	assert.deepEqual(parentMenu, ["new session", "new with worktree"], "parent group menu has both create actions");
	await page.keyboard.press("Escape");
	await page.evaluate(() => document.body.click());

	const worktreeSelector = "#list section.worktree-group";
	await openGroupMenu(page, worktreeSelector);
	const worktreeMenu = await page.evaluate(() =>
		[...document.querySelectorAll("#list .group-menu button")].map((button) => (button.textContent ?? "").trim()),
	);
	assert.deepEqual(worktreeMenu, ["new session", "delete worktree"], "worktree group menu has new and delete");
	await page.evaluate(() =>
		[...document.querySelectorAll("#list .group-menu button")]
			.find((button) => (button.textContent ?? "").includes("delete"))
			?.click(),
	);
	await page.waitForSelector("#sheet .worktree-list", { timeout: FLOW_TIMEOUT });
	const branchRows = await page.evaluate(() =>
		[...document.querySelectorAll("#sheet .worktree-branch")].map((node) => (node.textContent ?? "").trim()),
	);
	assert.ok(branchRows.includes(fixture.worktreeBranch), "manage sheet lists the target worktree");
	await page.evaluate(() =>
		[...document.querySelectorAll("#sheet .worktree-row button")]
			.find((button) => (button.textContent ?? "").trim() === "delete")
			?.click(),
	);
	await page.waitForSelector("#sheet .sheet-actions .danger", { timeout: FLOW_TIMEOUT });
	await page.click("#sheet .sheet-actions .danger");
	await page.waitForFunction(
		() => (document.querySelector("#sheet .sheet-title")?.textContent ?? "").includes("in use"),
		{ timeout: FLOW_TIMEOUT },
	);
	const refusal = await page.evaluate(() => document.querySelector("#sheet .sheet-text")?.textContent ?? "");
	assert.match(refusal, /still has sessions/, "referenced worktree delete is refused with its sessions");
	await page.click("#sheet .sheet-actions button:last-child");

	// Peer notice: two live agents in the same repo directory.
	await page.goto(`${base}#s=${fixture.mainId}`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await waitForSession(page);
	await page.waitForSelector("#log .peer-notice", { timeout: FLOW_TIMEOUT });
	const peerText = await page.evaluate(() => document.querySelector("#log .peer-notice")?.textContent ?? "");
	assert.match(peerText, /repo peer/, "peer notice names the other agent");
	await page.click("#log .peer-notice .peer-dismiss");
	await page.waitForFunction(() => document.querySelector("#log .peer-notice") === null, { timeout: FLOW_TIMEOUT });
	await checkNoOverflow(page, "worktree dashboard");
}

async function clickInboxChip(page, prefix) {
	const clicked = await page.evaluate((prefix) => {
		const chip = [...document.querySelectorAll("#inbox-page .inbox-chip")].find((button) =>
			(button.textContent ?? "").trim().startsWith(prefix),
		);
		chip?.click();
		return Boolean(chip);
	}, prefix);
	assert.equal(clicked, true, `inbox chip ${prefix} exists`);
}

async function runInboxFlow(page, base) {
	await page.goto(base, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await page.waitForSelector("#inbox-bar:not([hidden])", { timeout: FLOW_TIMEOUT });
	await page.waitForFunction(
		() => (document.querySelector("#inbox-bar-subject")?.textContent ?? "") === "browser inbox",
		{ timeout: FLOW_TIMEOUT },
	);
	await page.evaluate(() => document.querySelector("#inbox-bar").click());
	await page.waitForSelector("#inbox-page:not([hidden]) .inbox-card", { timeout: FLOW_TIMEOUT });
	await checkNoOverflow(page, "inbox page");

	// Selecting part of the subject is a drag, not a toggle.
	await page.evaluate(() => {
		const subject = document.querySelector("#inbox-page .inbox-subject");
		const range = document.createRange();
		range.setStart(subject.firstChild, 0);
		range.setEnd(subject.firstChild, 4);
		const selection = window.getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
		subject.click();
	});
	assert.equal(
		await page.evaluate(() => document.querySelector("#inbox-page .inbox-body")?.classList.contains("preview")),
		true,
		"dragging over the subject keeps the message collapsed",
	);
	await page.evaluate(() => window.getSelection()?.removeAllRanges());

	// Reading a message is expanding it; that marks it read without a reload.
	await page.evaluate(() => document.querySelector("#inbox-page .inbox-card-head").click());
	await page.waitForSelector("#inbox-page .inbox-body:not(.preview)", { timeout: FLOW_TIMEOUT });
	// Clicking the body (to select text) must not collapse the message again.
	await page.evaluate(() => document.querySelector("#inbox-page .inbox-body").click());
	assert.equal(
		await page.evaluate(() => document.querySelector("#inbox-page .inbox-body")?.classList.contains("preview")),
		false,
		"clicking the body leaves the message expanded",
	);
	await page.waitForFunction(
		() => (document.querySelector("#inbox-page .inbox-meta")?.textContent ?? "").includes("read"),
		{
			timeout: FLOW_TIMEOUT,
		},
	);
	// Collapsing and expanding re-render the list; the scroll offset must survive.
	const scrollStyle = await page.addStyleTag({
		content: "#inbox-page .inbox-list { max-height: 48px !important; }",
	});
	await page.evaluate(() => document.querySelector("#inbox-page .inbox-card-head").click());
	await page.waitForSelector("#inbox-page .inbox-body.preview", { timeout: FLOW_TIMEOUT });
	const beforeScroll = await page.evaluate(() => {
		const list = document.querySelector("#inbox-page .inbox-list");
		list.scrollTop = 30;
		return list.scrollTop;
	});
	assert.ok(beforeScroll > 0, "the inbox list can scroll with a short test viewport");
	await page.evaluate(() => document.querySelector("#inbox-page .inbox-body.preview").click());
	await page.waitForSelector("#inbox-page .inbox-body:not(.preview)", { timeout: FLOW_TIMEOUT });
	assert.equal(
		await page.evaluate(() => document.querySelector("#inbox-page .inbox-list")?.scrollTop),
		beforeScroll,
		"expanding from the preview keeps the inbox scroll position",
	);
	await scrollStyle.evaluate((node) => node.remove());
	await checkNoOverflow(page, "inbox message expanded");
	assert.equal(
		await page.evaluate(() => document.querySelector("#inbox-page .inbox-actions a.inbox-report")?.textContent ?? ""),
		"view report",
		"report message has a view-report link",
	);
	const reportTarget = page
		.browser()
		.waitForTarget((target) => target.url().includes("/reports/browser-report/"), { timeout: FLOW_TIMEOUT });
	await page.click("#inbox-page .inbox-actions a.inbox-report");
	const opened = await reportTarget;
	const reportPage = await opened.page();
	assert.ok(reportPage, "report opened in a new tab");
	await reportPage.waitForFunction(() => document.querySelector("h1")?.textContent === "Browser report", {
		timeout: FLOW_TIMEOUT,
	});
	await reportPage.close();

	await clickRefCopy(page, "#inbox-page .inbox-card");
	assert.match(await lastCopied(page), /^\[pixip-ref=inbox\/[A-Za-z0-9._-]+\]$/);

	// Archive hides the row; the archived toggle restores visibility.
	await page.evaluate(() =>
		[...document.querySelectorAll("#inbox-page .inbox-actions button")]
			.find((button) => (button.textContent ?? "").trim() === "archive")
			?.click(),
	);
	await page.waitForFunction(() => document.querySelector("#inbox-page .inbox-card") === null, {
		timeout: FLOW_TIMEOUT,
	});
	await clickInboxChip(page, "archived");
	await page.waitForSelector("#inbox-page .inbox-card", { timeout: FLOW_TIMEOUT });
	await page.evaluate(() =>
		[...document.querySelectorAll("#inbox-page .inbox-actions button")]
			.find((button) => (button.textContent ?? "").trim() === "restore")
			?.click(),
	);
	await page.waitForFunction(() => document.querySelector("#inbox-page .inbox-card") === null, {
		timeout: FLOW_TIMEOUT,
	});
	await clickInboxChip(page, "archived");
	await page.waitForSelector("#inbox-page .inbox-card", { timeout: FLOW_TIMEOUT });
	await clickRefCopy(page, "#inbox-page .inbox-card");
	assert.match(await lastCopied(page), /^\[pixip-ref=inbox\/[A-Za-z0-9._-]+\]$/);

	// Delete asks for confirmation; cancel keeps the message.
	await page.evaluate(() =>
		[...document.querySelectorAll("#inbox-page .inbox-actions button")]
			.find((button) => (button.textContent ?? "").trim() === "delete")
			?.click(),
	);
	await page.waitForFunction(
		() => (document.querySelector("#sheet .sheet-title")?.textContent ?? "").includes("delete message"),
		{ timeout: FLOW_TIMEOUT },
	);
	await page.click("#sheet .sheet-actions button:last-child");
	await page.waitForSelector("#inbox-page .inbox-card", { timeout: FLOW_TIMEOUT });
	await checkNoOverflow(page, "inbox archived filter");

	// A live sender opens its session and prefills the reply marker. The expected
	// marker is built by the shared grammar, not spelled out here: a copied
	// format is how the client and this check drift apart.
	const replyTo = await page.evaluate(() => document.querySelector("#inbox-page .inbox-card")?.dataset.id ?? "");
	assert.ok(replyTo, "inbox card exposes the message id the reply must reference");
	await page.evaluate(() => document.querySelector("#inbox-page .inbox-sender")?.click());
	await waitForSession(page);
	const replyDraft = await page.evaluate(() => ({
		value: document.querySelector("#input")?.value ?? "",
		chips: [...document.querySelectorAll("#input .reftag-chip")].map((chip) => chip.dataset.tag),
	}));
	const replyMarker = `${formatRefTag({ kind: "inbox", id: replyTo })} `;
	assert.equal(replyDraft.value, replyMarker, "sender tap prefills the inbox ref marker");
	assert.deepEqual(replyDraft.chips, [replyMarker.trim()], "the prefilled marker renders as one inbox chip");

	// The inbox is a route, not a sheet: a direct load lands on its own page.
	await page.goto(`${base}?direct=inbox#inbox`, { waitUntil: "domcontentloaded", timeout: FLOW_TIMEOUT });
	await page.waitForSelector("#inbox-page:not([hidden]) .inbox-card", { timeout: FLOW_TIMEOUT });
	await page.waitForFunction(() => document.querySelector("#title")?.textContent === "inbox", {
		timeout: FLOW_TIMEOUT,
	});
	await checkNoOverflow(page, "direct inbox route");
}

async function attachPageProblems(page, { allowCspViolations = false } = {}) {
	const problems = [];
	const requests = [];
	await page.setRequestInterception(true);
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	page.on("console", (message) => {
		if (message.type() !== "error") return;
		const text = message.text();
		if (allowCspViolations && /Content Security Policy|Refused to (?:load|execute|frame|apply|submit)/i.test(text))
			return;
		problems.push(`console: ${text}`);
	});
	page.on("request", (request) => {
		const url = new URL(request.url());
		if (url.protocol === "data:") {
			void request.continue().catch(() => {});
			return;
		}
		// Chrome asks for /favicon.ico on its own after a report page settles;
		// answer it locally so a browser-only 404 does not pollute the flow.
		if (url.pathname === "/favicon.ico") {
			void request.respond({ status: 204, body: "" }).catch(() => {});
			return;
		}
		requests.push({ url: request.url(), method: request.method(), resourceType: request.resourceType() });
		void request.continue().catch((error) => problems.push(`request continue failed: ${error.message}`));
	});
	page.on("dialog", async (dialog) => {
		problems.push(`dialog: ${dialog.message()}`);
		await dialog.dismiss();
	});
	return { problems, requests };
}

async function runReportSandboxFlow(browser, base, fixture, viewport) {
	const origin = new URL(base).origin;
	const context = await browser.createBrowserContext();
	try {
		// 1. The validated report: plain HTML plus an inert form. Nothing in it may
		// run, navigate, submit or talk to the app/origin.
		const page = await context.newPage();
		await page.setViewport({
			width: viewport.width,
			height: viewport.height,
			deviceScaleFactor: viewport.width < 600 ? 2 : 1,
			isMobile: viewport.width < 600,
			hasTouch: viewport.width < 600,
		});
		const safe = await attachPageProblems(page);
		await page.goto(new URL("reports/browser-report/", base).href, {
			waitUntil: "load",
			timeout: FLOW_TIMEOUT,
		});
		assert.equal(new URL(page.url()).pathname, "/reports/browser-report/", "report opens at its own URL");
		const rendered = await page.evaluate(() => ({
			h1: document.querySelector("h1")?.textContent ?? "",
			scripts: document.querySelectorAll("script").length,
			frames: document.querySelectorAll("iframe, frame, frameset, object, embed, portal").length,
			remoteResources: [...document.querySelectorAll("[src], [data], link[href], form[action]")].map((node) => ({
				tag: node.tagName,
				attr:
					node.getAttribute("src") ??
					node.getAttribute("data") ??
					node.getAttribute("href") ??
					node.getAttribute("action"),
			})),
			eventHandlers: [...document.querySelectorAll("*")]
				.flatMap((node) => [...node.attributes].map((attr) => attr.name))
				.filter((name) => name.startsWith("on")),
			forms: [...document.querySelectorAll("form")].map((form) => ({
				action: form.getAttribute("action"),
				method: form.getAttribute("method"),
				target: form.getAttribute("target"),
				enctype: form.getAttribute("enctype"),
			})),
			marker: window.__reportScriptRan ?? null,
			scriptRanAttr: document.documentElement.dataset.scriptRan ?? null,
		}));
		assert.equal(rendered.h1, "Browser report");
		assert.equal(rendered.scripts, 0, "validated report has no script elements");
		assert.equal(rendered.frames, 0, "validated report has no frames/objects");
		assert.deepEqual(rendered.remoteResources, [], "validated report has no resource attributes");
		assert.deepEqual(rendered.eventHandlers, [], "validated report has no event handler attributes");
		assert.deepEqual(rendered.forms, [{ action: null, method: null, target: null, enctype: null }]);
		assert.equal(rendered.marker, null, "injected-script marker stays unset");
		assert.equal(rendered.scriptRanAttr, null, "document marker stays unset");

		const beforeUrl = page.url();
		const beforeRequests = safe.requests.length;
		await page.click("form button");
		await page.click("form input");
		await page.keyboard.type("x");
		await delay(150);
		assert.equal(page.url(), beforeUrl, "clicking an inert form control does not navigate");
		assert.equal(safe.requests.length, beforeRequests, "clicking an inert form control sends no request");
		assert.deepEqual(safe.problems, [], `${viewport.width}px report page problems`);
		assert.deepEqual(
			safe.requests.filter((request) => new URL(request.url).origin !== origin),
			[],
			"report page makes no cross-origin request",
		);
		assert.deepEqual(
			safe.requests.filter((request) => new URL(request.url).pathname.startsWith("/api/")),
			[],
			"report page never reaches /api/",
		);
		for (const request of safe.requests) {
			const url = new URL(request.url);
			assert.equal(request.method, "GET", `report request ${request.url} is a GET`);
			assert.equal(url.origin, origin, `report request ${request.url} stays on the daemon origin`);
			assert.ok(
				url.pathname === "/reports/browser-report/" || url.pathname.startsWith("/reports/browser-report/"),
				`unexpected report request ${request.url}`,
			);
		}
		await checkNoOverflow(page, "report page");
		await page.close();

		// 2. A tampered report on disk: even when validation is bypassed, the CSP
		// must keep its script marker unset, block frames and remote styles, and
		// stop a form submission from navigating or reaching /api/. CSP refusals
		// are the expected console errors here; any other error, any request
		// beyond the report document, or any hit on the reachable second origin
		// fails.
		const remoteHits = [];
		const remoteServer = createServer((request, response) => {
			remoteHits.push(request.url ?? "");
			response.writeHead(204);
			response.end();
		});
		await new Promise((resolve) => remoteServer.listen(0, "127.0.0.1", resolve));
		try {
			const remotePort = remoteServer.address().port;
			await writeFile(
				join(fixture.hub.reportStore.rootDir, "browser-sandbox-probe", "index.html"),
				`<!doctype html><html><head><title>Sandbox probe</title><link rel="stylesheet" href="http://127.0.0.1:${remotePort}/remote.css"></head><body><h1>Sandbox probe</h1><script>window.__reportScriptRan = true; document.documentElement.dataset.scriptRan = "1";</script><iframe src="/api/inbox"></iframe><iframe src="http://127.0.0.1:${remotePort}/frame"></iframe><form action="/api/inbox" method="post"><input name="subject" value="x"><button type="submit">send</button></form></body></html>`,
			);
			const probe = await context.newPage();
			await probe.setViewport({ width: viewport.width, height: viewport.height });
			const unsafe = await attachPageProblems(probe, { allowCspViolations: true });
			await probe.goto(new URL("reports/browser-sandbox-probe/", base).href, {
				waitUntil: "load",
				timeout: FLOW_TIMEOUT,
			});
			const probeState = await probe.evaluate(() => ({
				h1: document.querySelector("h1")?.textContent ?? "",
				marker: window.__reportScriptRan ?? null,
				scriptRanAttr: document.documentElement.dataset.scriptRan ?? null,
			}));
			assert.equal(probeState.h1, "Sandbox probe");
			assert.equal(probeState.marker, null, "CSP blocks an injected inline script");
			assert.equal(probeState.scriptRanAttr, null, "injected script never mutates the document");
			const probeUrl = probe.url();
			const probeRequests = unsafe.requests.length;
			await probe.click("form button");
			await delay(250);
			assert.equal(probe.url(), probeUrl, "or a blocked form submission never navigates");
			assert.equal(unsafe.requests.length, probeRequests, "or sends a form request");
			assert.deepEqual(remoteHits, [], "blocked frames/styles never reach another origin");
			assert.deepEqual(unsafe.problems, [], `${viewport.width}px sandbox probe problems`);
			assert.deepEqual(
				unsafe.requests.filter((request) => new URL(request.url).origin !== origin),
				[],
				"sandbox probe makes no cross-origin request",
			);
			assert.deepEqual(
				unsafe.requests.filter((request) => new URL(request.url).pathname.startsWith("/api/")),
				[],
				"sandbox probe never reaches /api/",
			);
			assert.deepEqual(
				unsafe.requests.map((request) => new URL(request.url).pathname),
				["/reports/browser-sandbox-probe/"],
				"sandbox probe loads only its own document",
			);
			await probe.close();
		} finally {
			// Chrome keeps an idle/preconnect socket open to the second origin even
			// when CSP blocks every frame and stylesheet; close it before waiting or
			// server.close() waits tens of seconds for the keep-alive timeout.
			remoteServer.closeAllConnections();
			await new Promise((resolve) => remoteServer.close(resolve));
		}
	} finally {
		await context.close();
	}
}

async function runViewport(browser, base, fixture, viewport) {
	const page = await browser.newPage();
	const problems = [];
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	page.on("console", (message) => {
		if (message.type() !== "error") return;
		// A deliberate 4xx refusal (for example deleting a referenced worktree)
		// is an API result the flow asserts on, not an application error. Chrome
		// still logs every non-2xx fetch as a console error, so filter that exact
		// resource failure rather than hiding other console errors.
		const location = message.location()?.url ?? "";
		if (message.text().includes("Failed to load resource") && location.includes("/api/worktrees")) return;
		problems.push(`console: ${message.text()}`);
	});
	await page.evaluateOnNewDocument(() => {
		window.__copied = [];
		window.__clipboardDenied = false;
		const nativeFetch = window.fetch.bind(window);
		window.__inboxFetches = 0;
		window.fetch = (...args) => {
			const url = typeof args[0] === "string" ? args[0] : args[0]?.url;
			if (String(url).includes("/api/inbox")) window.__inboxFetches += 1;
			return nativeFetch(...args);
		};
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: (text) => {
					if (window.__clipboardDenied) return Promise.reject(new Error("clipboard denied"));
					window.__copied.push(text);
					return Promise.resolve();
				},
			},
		});
	});
	await page.setViewport({
		width: viewport.width,
		height: viewport.height,
		deviceScaleFactor: viewport.width < 600 ? 2 : 1,
		isMobile: viewport.width < 600,
		hasTouch: viewport.width < 600,
	});
	try {
		await runDashboardFlow(page, base, fixture.sessionId);
		await runStaleArchiveFlow(page, base, viewport);
		await runInboxFlow(page, base);
		await runReportSandboxFlow(browser, base, fixture, viewport);
		await runWorktreeFlow(page, base, fixture);
		await runComposerFlow(page, base, fixture.sessionId, fixture.paths, viewport);
		await runBashAbortFlow(page, base, fixture.sessionId, fixture.paths, viewport);
		await runComposerHistoryFlow(page, base, fixture.sessionId, fixture.paths, viewport);
		await runRefTagChipsFlow(page, base, fixture.sessionId, fixture);
		await runRefCopyFlow(page, base, fixture.sessionId, fixture.hub, fixture.paths);
		await runRefChipNavigationFlow(page, base, fixture.sessionId, fixture);
		await runTranscriptRefChipsFlow(page, base, fixture.sessionId, fixture.hub);
		await runAgentMessageFlow(page, base, fixture.sessionId, fixture.peerLogicalId);
		await runSelectFlow(page, base, fixture.sessionId, fixture.hub, fixture.paths);
		await runDisplayFlow(page, base, fixture);
		await runDirectWithdrawFlow(page, base, fixture);
		await runPanelFlow(page, base, fixture.sessionId);
		await runHistoryFlow(page, base, fixture.sessionId);
		await runCompactionFlow(page, base, fixture.sessionId, fixture.hub);
		await runParkFlow(page, base, fixture.sessionId);
		await runToolAttachFlow(page, base, fixture.sessionId, fixture.hub);
		await runNoiseReductionFlow(page, base, fixture.sessionId, fixture.hub);
		await runReloadLiveActivityFlow(page, base, fixture, viewport);
		await runReloadSteerActivityFlow(page, base, fixture, viewport);
		await delay(50);
		assert.deepEqual(problems, [], `${viewport.width}px browser problems`);
	} finally {
		await page.close();
	}
}

async function main() {
	const fixture = await bootFixture();
	const browser = await puppeteer.launch({
		executablePath,
		headless: true,
		args: ["--no-sandbox", "--hide-scrollbars"],
	});
	try {
		for (const viewport of VIEWPORTS) await runViewport(browser, fixture.server.url, fixture, viewport);
	} finally {
		await browser.close();
		await fixture.server.close();
		await fixture.hub.shutdown();
		await cleanupRoots();
	}
	console.log(`browser-check: ${VIEWPORTS.length} viewports passed`);
}

try {
	await main();
} catch (error) {
	await cleanupRoots().catch(() => {});
	console.error(error);
	process.exit(1);
}
