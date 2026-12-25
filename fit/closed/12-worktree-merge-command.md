---
project: pixip
grilled: true
---

Add a safe worktree merge path so a finished branch in a pixip worktree can be merged back to the main checkout without hand-running git, completing the worktree lifecycle used by parallel agents.

### Context
Worktrees can be created, joined, listed, pruned and removed (`src/worktree.ts`, `src/hubWorktree.ts`, `bin/pixip.ts`), and `src/worktree.ts` already exposes `isWorktreeMerged`, but there is no merge command or REST route; the press-release audit flags the missing merge workflow.

### Scope
- Add a git boundary helper in `src/worktree.ts` for merging a worktree branch into a chosen target branch (default: the main repository's checked-out branch; define behavior for detached HEAD and `--into`). Preconditions to grill: clean target worktree, whether the source worktree must be clean, managed-pixip versus external tree, unborn/diverged branches, fast-forward vs merge commit, and commit-message policy.
- On conflicts or failed preconditions, leave no half-merged repository state: abort the merge if one started, return a structured refusal naming the reason/conflicting files, and make the CLI exit non-zero.
- Expose `POST /api/worktrees/merge` through the hub/server consistently with existing worktree REST rules (CSRF/Origin, body validation, 409/400 mapping), and add `pixip worktree merge <path> [--into <branch>] [--json]` using the running daemon when present and offline git otherwise.
- Update `bin/pixip.ts` worktree help, `docs/feature-inventory/70-worktrees.md`, and README's worktree section; add tests for clean merge, already-merged no-op, dirty refusals, conflict rollback, external tree refusal, REST route, and CLI offline/daemon paths.

### Acceptance
- A clean pixip worktree branch merges into the selected main branch with a clear result (merged/already-merged/commit sha), and all refusal paths leave git and both trees untouched or cleanly restored.
- REST and CLI share the same validation and error reasons; `npm run check` green (no browser requirement unless a client surface is added).

### Constraints
Use plain `git` via `execFile` in `src/worktree.ts`; no new dependency. Do not auto-push, auto-remove the worktree, or merge uncommitted changes. This touches `src/server.ts`, `src/hubWorktree.ts` and `bin/pixip.ts`, which should be treated as hot files by the coordinator.

### Decisions

Open gaps were agent-decided under owner-delegated autonomy (not owner-approved; change freely), following the existing worktree safety rules and lifecycle docs.

- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): **Default target and `--into`** — the target is the main repository's currently checked-out branch. The main tree is never switched or checked out by merge. A detached main HEAD is refused with reason `detached`, and `--into <branch>` must equal the branch currently checked out in the main tree; a mismatch is refused with reason `target-not-checked-out`. Rationale: keeps the main checkout untouched on every refusal and matches the read-only stance of the existing worktree routes.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): **Cleanliness preconditions** — both trees must be clean before any merge starts, counting staged, unstaged and untracked changes. Either tree dirty is refused with reason `dirty` (and which tree / changed-file count); there is no force override. Rationale: ticket constraints forbid merging uncommitted changes, and a dirty target would make abort/restore ambiguous.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): **External trees** — source must be a linked worktree with `pixipActive: true`, matching the removal safety rule. The main worktree or a linked tree pixip neither created nor mounted is refused with reason `external`. Rationale: consistency with `remove` and the ticket's explicit external-tree refusal test.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): **Unborn branches** — an unborn source HEAD or target HEAD (no commit to merge into/from) is refused with reason `unborn`. Rationale: avoids a partial merge against a missing HEAD.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): **Merge strategy** — fast-forward when the target is an ancestor of the source; otherwise create a merge commit (diverged branches are allowed to merge, not refused). On conflict, run `git merge --abort` (and verify the target is restored clean), return reason `conflict` naming the conflicting files, and leave the source tree untouched. Rationale: ordinary git semantics with a complete rollback; the ticket requires abort on conflict rather than leaving conflict markers.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): **Commit message** — when a merge commit is needed, use git's default merge message (no custom `-m`). No auto-push or auto-removal of the worktree. Rationale: least surprising and respects the user's git configuration.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): **Already merged** — when source HEAD is an ancestor of the target, return `status: "already-merged"` with exit 0 and no git mutation. A successful merge returns `status: "merged"`, the resulting target commit sha, target branch and whether it fast-forwarded.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): **Result/refusal shape** — hub/REST/CLI share `{merged: true, status: "merged"|"already-merged", worktree, target, commit, fastForward}` on success and `{merged: false, reason, message, worktree?, target?, tree?: "source"|"target", changedFiles?, conflicts?}` on refusal. REST `POST /api/worktrees/merge` takes `{path, into?}`; 400 for missing/malformed fields, 409 for refusals with the shared reason, 200 for success. CLI `pixip worktree merge <path> [--into <branch>] [--json]` uses the daemon route when a daemon owns the data dir and the offline hub otherwise; safe refusals exit `2`, usage/git/daemon errors exit `1`, success prints status, target, commit and fast-forward/merge-commit detail.
- Agent-decided (owner delegated autonomy, 2026-12-25; not owner-approved; change freely): **CLI path argument** — requires the exact worktree root, resolved through `realCwd` like `remove`; the target branch comes from the main repository's checked-out branch (or `--into`).
