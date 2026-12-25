---
project: pixip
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
