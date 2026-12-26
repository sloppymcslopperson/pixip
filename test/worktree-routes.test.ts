import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { after, describe, it } from "node:test";

import { startServer, type RunningServer } from "../src/server.ts";
import { cleanupRoots, exists, fixtureRoot, hubFor, tempRoot } from "./helpers/harness.ts";
import { worktreePath } from "../src/worktree.ts";

const run = promisify(execFile);

const GIT_ENV = {
	...process.env,
	GIT_AUTHOR_NAME: "pixip test",
	GIT_AUTHOR_EMAIL: "pixip@example.invalid",
	GIT_COMMITTER_NAME: "pixip test",
	GIT_COMMITTER_EMAIL: "pixip@example.invalid",
};

async function git(cwd: string, ...args: string[]): Promise<string> {
	const { stdout } = await run("git", ["-C", cwd, ...args], { env: GIT_ENV });
	return stdout.trim();
}

async function initRepo(): Promise<{ root: string; repo: string }> {
	const root = await tempRoot("pixip-worktree-routes-");
	const repo = join(root, "repo");
	await mkdir(repo, { recursive: true });
	await git(repo, "init", "-b", "main");
	await writeFile(join(repo, "file.txt"), "one\n");
	await git(repo, "add", "file.txt");
	await git(repo, "commit", "-m", "init");
	return { root, repo };
}

async function boot() {
	const paths = await fixtureRoot("pixip-worktree-routes-");
	const hub = hubFor(paths);
	const server = await startServer({
		host: "127.0.0.1",
		port: 0,
		hub,
		clientDir: paths.clientDir,
		log: () => {},
	});
	return { paths, hub, server };
}

function remove(server: RunningServer, body: Record<string, unknown>) {
	return fetch(new URL("api/worktrees", server.url), {
		method: "DELETE",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

after(async () => {
	await cleanupRoots();
});

describe("worktree REST routes", () => {
	it("lists worktrees and reports repository metadata", async () => {
		const { repo } = await initRepo();
		const { hub, server } = await boot();
		try {
			const session = await hub.create(repo, "route", { branch: "route-list" });
			const response = await fetch(new URL(`api/worktrees?cwd=${encodeURIComponent(repo)}`, server.url));
			assert.equal(response.status, 200);
			const listing = (await response.json()) as {
				repo: string;
				worktrees: Array<{ branch: string; path: string; pixipActive: boolean }>;
			};
			assert.equal(listing.repo, repo);
			assert.equal(listing.worktrees[0]?.path, repo);
			assert.equal(
				listing.worktrees.some((entry) => entry.branch === "pixip/route-list"),
				true,
			);
			assert.equal(session.repo, repo);
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("refuses a referenced delete with its sessions, then removes it clean", async () => {
		const { repo } = await initRepo();
		const { hub, server } = await boot();
		try {
			const session = await hub.create(repo, "route", { branch: "route-delete" });
			const refused = await remove(server, { cwd: repo, worktree: { branch: "route-delete" } });
			assert.equal(refused.status, 409);
			const body = (await refused.json()) as {
				reason: string;
				sessions: Array<{ logicalId: string }>;
			};
			assert.equal(body.reason, "referenced");
			assert.deepEqual(
				body.sessions.map((row) => row.logicalId),
				[session.logicalId],
			);

			await hub.archive(session.id);
			const deleted = await remove(server, { cwd: repo, worktree: { branch: "route-delete" } });
			assert.equal(deleted.status, 200);
			assert.equal(await exists(session.cwd), false);
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});

	it("requires force for dirty trees and never removes external ones", async () => {
		const { root, repo } = await initRepo();
		const { hub, server } = await boot();
		try {
			const session = await hub.create(repo, "dirty", { branch: "route-dirty" });
			await hub.archive(session.id);
			await writeFile(join(session.cwd, "untracked.txt"), "change\n");
			const dirty = await remove(server, { cwd: repo, worktree: { branch: "route-dirty" } });
			assert.equal(dirty.status, 409);
			assert.equal(((await dirty.json()) as { reason: string }).reason, "dirty");
			const forced = await remove(server, { cwd: repo, worktree: { branch: "route-dirty" }, force: true });
			assert.equal(forced.status, 200);

			const external = join(root, "external-tree");
			await git(repo, "worktree", "add", "-b", "external-branch", external, "HEAD");
			const refused = await remove(server, {
				cwd: repo,
				worktree: { branch: "external-branch" },
				force: true,
			});
			assert.equal(refused.status, 409);
			assert.equal(((await refused.json()) as { reason: string }).reason, "external");
			assert.equal(await exists(external), true);
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});
});

describe("worktree merge REST route", () => {
	it("merges a clean tree, reports already-merged, and maps validation and refusals", async () => {
		const { root, repo } = await initRepo();
		const { hub, server } = await boot();
		const postMerge = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
			fetch(new URL("api/worktrees/merge", server.url), {
				method: "POST",
				headers: { "content-type": "application/json", ...headers },
				body: JSON.stringify(body),
			});
		try {
			const session = await hub.create(repo, "merge-route", { branch: "route-merge" });
			const worktree = session.worktree?.path ?? session.cwd;
			await writeFile(join(worktree, "work.txt"), "new\n");
			await git(worktree, "add", "work.txt");
			await git(worktree, "commit", "-m", "worktree commit");
			const sourceHead = await git(worktree, "rev-parse", "HEAD");

			const missing = await postMerge({});
			assert.equal(missing.status, 400);
			assert.match(((await missing.json()) as { error: string }).error, /path is required/);
			const badInto = await postMerge({ path: worktree, into: "" });
			assert.equal(badInto.status, 400);
			const crossSite = await postMerge({ path: worktree }, { origin: "http://evil.invalid" });
			assert.equal(crossSite.status, 403);

			const merged = await postMerge({ path: worktree });
			assert.equal(merged.status, 200);
			const body = (await merged.json()) as {
				merged: boolean;
				status: string;
				target: string;
				commit: string;
				fastForward: boolean;
				worktree: { path: string };
			};
			assert.equal(body.merged, true);
			assert.equal(body.status, "merged");
			assert.equal(body.target, "main");
			assert.equal(body.commit, sourceHead);
			assert.equal(body.fastForward, true);
			assert.equal(body.worktree.path, worktree);
			assert.equal(await git(repo, "show", "HEAD:work.txt"), "new");
			assert.equal(await exists(worktree), true);

			const again = await postMerge({ path: worktree });
			assert.equal(again.status, 200);
			assert.equal(((await again.json()) as { status: string }).status, "already-merged");

			const dirtyPath = worktreePath(repo, "route-dirty");
			await git(repo, "worktree", "add", "-b", "pixip/route-dirty", dirtyPath, "HEAD");
			await writeFile(join(dirtyPath, "untracked.txt"), "x\n");
			const dirty = await postMerge({ path: dirtyPath });
			assert.equal(dirty.status, 409);
			const dirtyBody = (await dirty.json()) as { merged: boolean; reason: string; error: string };
			assert.equal(dirtyBody.merged, false);
			assert.equal(dirtyBody.reason, "dirty");
			assert.match(dirtyBody.error, /uncommitted changes/);

			const external = join(root, "external-route-tree");
			await git(repo, "worktree", "add", "-b", "external-route-branch", external, "HEAD");
			const refused = await postMerge({ path: external });
			assert.equal(refused.status, 409);
			const refusedBody = (await refused.json()) as { reason: string; error: string };
			assert.equal(refusedBody.reason, "external");
			assert.match(refusedBody.error, /external worktree/);
		} finally {
			await server.close();
			await hub.shutdown();
		}
	});
});
