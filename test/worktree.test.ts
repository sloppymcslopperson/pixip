import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { after, describe, it } from "node:test";

import {
	createWorktree,
	detectWorktree,
	dirtyWorktree,
	isWorktreeMerged,
	listWorktrees,
	mergeWorktree,
	pruneWorktrees,
	removeWorktree,
	worktreeBranch,
	worktreePath,
	worktreeSlug,
} from "../src/worktree.ts";
import { cleanupRoots, exists, tempRoot } from "./helpers/harness.ts";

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
	const root = await tempRoot("pixip-worktree-");
	const repo = join(root, "repo");
	await mkdir(repo, { recursive: true });
	await git(repo, "init", "-b", "main");
	await writeFile(join(repo, "file.txt"), "one\n");
	await git(repo, "add", "file.txt");
	await git(repo, "commit", "-m", "init");
	return { root, repo };
}

after(async () => {
	await cleanupRoots();
});

describe("worktree helpers", () => {
	it("derives and validates the slug, branch and directory", () => {
		assert.equal(worktreeSlug("fix-reconnect"), "fix-reconnect");
		assert.equal(worktreeSlug("pixip/fix-reconnect"), "fix-reconnect");
		assert.equal(worktreeBranch("fix-reconnect"), "pixip/fix-reconnect");
		assert.equal(worktreePath("/home/me/proj", "fix-reconnect"), "/home/me/pixip_worktrees/proj/fix-reconnect");
		assert.throws(() => worktreeSlug("../escape"), /invalid worktree slug/);
		assert.throws(() => worktreeSlug("has space"), /invalid worktree slug/);
		assert.throws(() => worktreeSlug("branch.lock"), /invalid worktree slug/);
	});

	it("creates, detects, lists and removes a worktree", async () => {
		const { repo } = await initRepo();
		const created = await createWorktree(repo, { branch: "fix-reconnect" });

		assert.equal(created.repo, repo);
		assert.equal(created.path, worktreePath(repo, "fix-reconnect"));
		assert.equal(created.branch, "pixip/fix-reconnect");
		assert.equal(created.pixipActive, true);
		assert.equal(await exists(created.path), true);
		assert.equal(await git(created.path, "rev-parse", "--abbrev-ref", "HEAD"), "pixip/fix-reconnect");
		assert.deepEqual(await detectWorktree(created.path), created);
		assert.equal(await detectWorktree(repo), undefined);

		const entries = await listWorktrees(repo);
		assert.ok(entries.some((entry) => entry.path === repo && entry.branch === "main"));
		const linked = entries.find((entry) => entry.path === created.path);
		assert.equal(linked?.branch, "pixip/fix-reconnect");
		assert.equal(linked?.pixipActive, true);
		assert.equal(linked?.dirty, false);

		await writeFile(join(created.path, "untracked.txt"), "x\n");
		assert.deepEqual(await dirtyWorktree(created.path), { dirty: true, changedFiles: 1 });
		await assert.rejects(removeWorktree(created.path), /modified or untracked|use --force/);
		await removeWorktree(created.path, { force: true });
		assert.equal(await exists(created.path), false);
		assert.equal(
			(await listWorktrees(repo)).some((entry) => entry.path === created.path),
			false,
		);
	});

	it("prunes a worktree whose directory disappeared", async () => {
		const { repo } = await initRepo();
		const created = await createWorktree(repo, { branch: "gone" });
		await rm(created.path, { recursive: true, force: true });
		await pruneWorktrees(repo);
		assert.equal(
			(await listWorktrees(repo)).some((entry) => entry.path === created.path),
			false,
		);
	});

	it("reports whether a worktree branch is merged into the main HEAD", async () => {
		const { repo } = await initRepo();
		const created = await createWorktree(repo, { branch: "merged" });
		assert.equal(await isWorktreeMerged(created.path), true);

		await writeFile(join(created.path, "work.txt"), "new\n");
		await git(created.path, "add", "work.txt");
		await git(created.path, "commit", "-m", "worktree commit");
		assert.equal(await isWorktreeMerged(created.path), false);
	});

	it("refuses to create in a non-repository and leaves no directory", async () => {
		const plain = await tempRoot("pixip-worktree-plain-");
		await assert.rejects(createWorktree(plain, { branch: "nope" }), /not a git repository/);
		const expected = join(dirname(plain), "pixip_worktrees", basename(plain), "nope");
		assert.equal(await exists(expected), false);
	});
});

describe("worktree merge", () => {
	it("fast-forwards a clean worktree branch into the main checkout", async () => {
		const { repo } = await initRepo();
		const created = await createWorktree(repo, { branch: "merge-clean" });
		await writeFile(join(created.path, "work.txt"), "new\n");
		await git(created.path, "add", "work.txt");
		await git(created.path, "commit", "-m", "worktree commit");
		const sourceHead = await git(created.path, "rev-parse", "HEAD");

		const result = await mergeWorktree(created.path);
		assert.equal(result.merged, true);
		if (result.merged) {
			assert.equal(result.status, "merged");
			assert.equal(result.target, "main");
			assert.equal(result.commit, sourceHead);
			assert.equal(result.fastForward, true);
			assert.equal(result.worktree.path, created.path);
		}
		assert.equal(await git(repo, "rev-parse", "HEAD"), sourceHead);
		assert.equal(await git(repo, "show", "HEAD:work.txt"), "new");
		assert.equal(await exists(created.path), true);
	});

	it("reports an already-merged branch as a no-op", async () => {
		const { repo } = await initRepo();
		const created = await createWorktree(repo, { branch: "merge-noop" });
		const before = await git(repo, "rev-parse", "HEAD");
		const result = await mergeWorktree(created.path);
		assert.equal(result.merged, true);
		if (result.merged) {
			assert.equal(result.status, "already-merged");
			assert.equal(result.target, "main");
			assert.equal(result.commit, before);
			assert.equal(result.fastForward, false);
		}
		assert.equal(await git(repo, "rev-parse", "HEAD"), before);
	});

	it("creates a merge commit when the main branch has diverged", async () => {
		const { repo } = await initRepo();
		const created = await createWorktree(repo, { branch: "merge-diverge" });
		await writeFile(join(created.path, "work.txt"), "work\n");
		await git(created.path, "add", "work.txt");
		await git(created.path, "commit", "-m", "worktree commit");
		await writeFile(join(repo, "main.txt"), "main\n");
		await git(repo, "add", "main.txt");
		await git(repo, "commit", "-m", "main commit");

		const result = await mergeWorktree(created.path);
		assert.equal(result.merged, true);
		if (result.merged) {
			assert.equal(result.status, "merged");
			assert.equal(result.fastForward, false);
		}
		assert.equal(await git(repo, "show", "HEAD:work.txt"), "work");
		assert.equal(await git(repo, "show", "HEAD:main.txt"), "main");
		const parents = (await git(repo, "rev-list", "--parents", "-n", "1", "HEAD")).split(" ");
		assert.equal(parents.length, 3);
	});

	it("refuses dirty source and target trees without touching git", async () => {
		const { repo } = await initRepo();
		const created = await createWorktree(repo, { branch: "merge-dirty" });
		await writeFile(join(created.path, "work.txt"), "work\n");
		await git(created.path, "add", "work.txt");
		await git(created.path, "commit", "-m", "worktree commit");
		const before = await git(repo, "rev-parse", "HEAD");

		await writeFile(join(created.path, "untracked.txt"), "x\n");
		const dirtySource = await mergeWorktree(created.path);
		assert.equal(dirtySource.merged, false);
		if (!dirtySource.merged) {
			assert.equal(dirtySource.reason, "dirty");
			assert.equal(dirtySource.tree, "source");
			assert.equal(dirtySource.changedFiles, 1);
		}
		assert.equal(await git(repo, "rev-parse", "HEAD"), before);
		await rm(join(created.path, "untracked.txt"));

		await writeFile(join(repo, "dirty.txt"), "x\n");
		const dirtyTarget = await mergeWorktree(created.path);
		assert.equal(dirtyTarget.merged, false);
		if (!dirtyTarget.merged) {
			assert.equal(dirtyTarget.reason, "dirty");
			assert.equal(dirtyTarget.tree, "target");
			assert.equal(dirtyTarget.changedFiles, 1);
		}
		assert.equal(await git(repo, "rev-parse", "HEAD"), before);
	});

	it("aborts a conflicting merge and restores the target tree clean", async () => {
		const { repo } = await initRepo();
		const created = await createWorktree(repo, { branch: "merge-conflict" });
		await writeFile(join(created.path, "file.txt"), "worktree\n");
		await git(created.path, "add", "file.txt");
		await git(created.path, "commit", "-m", "worktree conflict");
		await writeFile(join(repo, "file.txt"), "main\n");
		await git(repo, "add", "file.txt");
		await git(repo, "commit", "-m", "main conflict");
		const targetHead = await git(repo, "rev-parse", "HEAD");
		const sourceHead = await git(created.path, "rev-parse", "HEAD");

		const result = await mergeWorktree(created.path);
		assert.equal(result.merged, false);
		if (!result.merged) {
			assert.equal(result.reason, "conflict");
			assert.deepEqual(result.conflicts, ["file.txt"]);
			assert.match(result.message, /file\.txt/);
		}
		assert.equal(await git(repo, "rev-parse", "HEAD"), targetHead);
		assert.equal(await git(repo, "status", "--porcelain"), "");
		await assert.rejects(git(repo, "rev-parse", "--verify", "MERGE_HEAD"));
		assert.equal(await git(created.path, "rev-parse", "HEAD"), sourceHead);
		assert.equal(await git(created.path, "status", "--porcelain"), "");
		assert.equal(await exists(created.path), true);
	});

	it("refuses external trees, detached HEAD and a mismatched --into", async () => {
		const { root, repo } = await initRepo();
		const external = join(root, "external-tree");
		await git(repo, "worktree", "add", "-b", "external-branch", external, "HEAD");
		const externalResult = await mergeWorktree(external);
		assert.equal(externalResult.merged, false);
		if (!externalResult.merged) assert.equal(externalResult.reason, "external");
		assert.equal(await exists(external), true);

		const created = await createWorktree(repo, { branch: "merge-targets" });
		const mismatch = await mergeWorktree(created.path, { into: "other" });
		assert.equal(mismatch.merged, false);
		if (!mismatch.merged) assert.equal(mismatch.reason, "target-not-checked-out");

		const before = await git(repo, "rev-parse", "HEAD");
		await git(repo, "checkout", "--detach");
		const detached = await mergeWorktree(created.path);
		assert.equal(detached.merged, false);
		if (!detached.merged) assert.equal(detached.reason, "detached");
		assert.equal(await git(repo, "rev-parse", "HEAD"), before);
		await git(repo, "checkout", "main");
	});
});
