Every Pi child spawn calls `runtimeDir()` in `src/spawnEnv.ts`, which falls back to creating `~/.run` with mode 0700 whenever `XDG_RUNTIME_DIR` is unset or not owned by the current user. That writes outside `--data-dir`, chmods a pre-existing `~/.run`, and hard-fails under a sandbox with a read-only `$HOME`, so pixip cannot be sandboxed without a pre-set writable runtime dir. Drop the `~/.run` fallback and use `<data-dir>/run` instead.

### Decisions (owner, 2026-12-04)

- If `XDG_RUNTIME_DIR` is set and owned by the current uid, keep using it.
- Otherwise create `<data-dir>/run` with mode 0700 and use that.
- `~/.run` is removed entirely: nothing on the spawn path writes outside `--data-dir`.
- No new CLI flag; the data dir is the boundary.

### Acceptance

- `spawnEnv()` never touches `$HOME` and never creates or chmods `~/.run`.
- A run with `HOME` pointing at a read-only directory still spawns Pi children.
- The runtime dir is `0700`, created under `--data-dir`, and reused on later spawns.
- `XDG_RUNTIME_DIR` set and owned still wins.
- Existing spawn tests still pass; add coverage for the read-only-`HOME` case.

### Files

- `src/spawnEnv.ts`: replace the `~/.run` fallback with a data-dir path; thread the data dir in from the caller.
- `test/`: runtime-dir unit coverage (owned XDG, data-dir fallback, unwritable HOME).

### Result

- `spawnEnv(extra, base, dataDir?)` now resolves `XDG_RUNTIME_DIR` as: an owned `XDG_RUNTIME_DIR`, else `<data-dir>/run` (0700), else a temp dir for a caller with no data dir. `~/.run`, `homedir()` and `HOME` are gone from the spawn path.
- Threaded `dataDir` through all three spawn seams: `RpcChildOptions.dataDir` (set from the hub at `hubLive.ts`), the hub title spawner, and the detached `daemon` spawn in `daemon.ts`.
- `test/spawn-env.test.ts` replaced the `~/.run` cases with data-dir cases plus a read-only-`$HOME` case and a no-data-dir temp case.

### Verification

- `npm run check` green: 651 tests, scripted browser pass at 390 and 1280, all five workspaces.
- `node --test test/spawn-env.test.ts`: 8 pass, including "spawns with a read-only $HOME" and "falls back to <data-dir>/run without touching $HOME".
