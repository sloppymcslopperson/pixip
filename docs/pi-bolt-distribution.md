# Pi-Bolt parity distribution decision

**Decision:** pixip does not build, sign, or ship its own Pi distribution. It
uses user-provided system Pi binaries — stock Pi, stock Pi-Bolt, or any other
RPC v1 distribution — and always respawns children from JSONL on `/reload`. The
embedded `pixip-pi-host` backend is retired, so a user-provided system
distribution is the normal and only backend.

This closes ticket `30-pi-bolt-parity-distribution` (Route B in the
`stock-pi-bolt-blockers` report). Upstreaming `hello` or in-place `reload` to Pi
or Pi-Bolt is out of scope; ticket `40-retire-pi-host` removed pixip's optional
`hello` and declared-reload handling too, leaving the baseline RPC v1 contract
and respawn reload for every child.

## What stock Pi and Pi-Bolt provide

Both stock Pi 1.11.0 and Pi-Bolt 1.6.0 speak Pi RPC v1 and support the full
command/event surface pixip uses, one-shot `--print` titles, extension loading
and v3 sessions. Neither currently sends a startup `hello` record or accepts a
`{"type":"reload"}` RPC command (Pi has an internal `/reload` extension-context
path, but no RPC command for it).

The baseline contract already handles this without a special build:

- every child gets baseline `rpc-v1` + `print-titles`, with the cached
  `--version` probe supplying the Pi version asynchronously;
- daemon `/reload` respawns idle children from their JSONL through the normal
  spawn path;
- `models.json` compatibility is decided from the effective Pi version, not the
  distribution binary.

The observable differences are therefore limited to extension in-memory state
being lost on respawn and process churn. A startup handshake construct would add
diagnostics, not a feature stock children cannot use, so pixip does not consume
one.

## Build-a-distribution path (rejected)

The report's Route B would use Pi-Bolt's toolchain to compile a patched Pi tree
with optional `hello` and `reload` methods.

### Patch cost

Source inspection shows the patch can stay small and does not require forking
or rebuilding the JS engine:

- Pi's RPC command types (`packages/coding-agent/src/modes/rpc/rpc-types.ts`)
  need one optional `{ type: "reload" }` command entry.
- Pi's RPC loop (`packages/coding-agent/src/modes/rpc/rpc-mode.ts`) needs the
  `reload` case calling the existing `session.reload()`, plus an optional
  startup `hello` record carrying protocol/version/capabilities and tests.
- Pi-Bolt builds from a built Pi tree via `scripts/build-pi.sh` (using the
  downloaded Bun/JSC runtime) or `scripts/prepare-pi.sh` for its own Pi fork.
  A pixip build would carry the patch on top of a pinned Pi-Bolt checkout and
  keep that patch rebased as Pi/Pi-Bolt move.

That is a maintainable patch in isolation, but it creates a permanently
carried fork of Pi's RPC surface, a build recipe per pinned Pi version, and a
release whenever Pi or Pi-Bolt releases or pixip needs a fix. It also cuts
against using arbitrary user-provided distributions: the parity features would
only exist in the binary pixip itself produces.

### Build and artifact cost

Pi-Bolt's build documentation says the Pi-binary stage takes about a minute
using a released runtime (`scripts/fetch-runtime.sh`, `scripts/prepare-pi.sh`,
`scripts/build-pi.sh`), and does not require the 32 GB-RAM / ~40 GB-disk
JS-engine runtime build unless a custom runtime is needed. Even with that
shortcut, pixip would own:

- CI jobs and pinned toolchains (Node >= 22.19, Python 3, rsync, platform
  compilers/runtimes) for every supported target in Pi-Bolt's matrix: Linux x64
  glibc and musl (standard/baseline/JIT variants as applicable), Linux arm64,
  macOS arm64 and Windows x64;
- signing keys, checksums, provenance and release notes for each artifact;
- executable-plus-folder packaging (the 1.6.0 `linux-x64-baseline` archive is
  ~80.9 MB compressed and unpacks a ~234.5 MB executable plus themes/assets/
  native helpers);
- pin updates, rollback to a previous build, security response when Pi-Bolt or
  Pi ships a fix, and a deliberate daemon restart/rollout procedure;
- support for the resulting build on hardware without AVX2 (baseline build) and
  the AOT virtual-address fallback behavior.

### License and relinking cost

Pi-Bolt is MIT, Pi is MIT, Bun is MIT, and JavaScriptCore is LGPL-2.0 plus
BSD-2-Clause; ICU and the glibc/libstdc++ build sysroot add their own notices.
The release executables link a modified JavaScriptCore, so redistributing a
built binary means publishing the corresponding source (upstream WebKit commit
plus patches) and preserving LGPL relinking/notice obligations. Pi-Bolt already
does this for its releases; a pixip-owned binary would move that compliance and
supply-chain responsibility onto pixip. Invoking a user-installed binary avoids
redistribution entirely.

### Operational gain versus cost

Against stock Pi-Bolt, in-place reload saves extension memory and process churn
on `/reload`; measured spawn-to-`get_state` for stock Pi-Bolt is 125–136 ms, so
respawn is already fast and correctness is unchanged. `hello` is a diagnostic
handshake already replaced by the non-blocking version probe for stock
children. Neither benefit justifies owning patch drift, multi-platform
binaries, signing keys, rollback and LGPL compliance for pixip's stated
user-provided-binary model.

## Recommendation

Stay on stock/user-provided Pi distributions and respawn semantics:

- Do not add a production build pipeline or ship custom Pi binaries.
- Use baseline RPC v1 + `print-titles` for every child; do not require a
  startup handshake.
- Always respawn from JSONL on `/reload` and document its state-loss tradeoff
  (already in `docs/pi-bolt.md`).
- Revisit only if upstream Pi/Pi-Bolt ships an in-place reload method, or if the
  owner explicitly chooses to own a distribution; in that case the small patch
  sketch above is the starting point, not an existing commitment.

## Migration: retiring `pixip-pi-host` (completed)

The migration was tracked in ticket `40-retire-pi-host` and is complete:

1. A user-provided system Pi/Pi-Bolt binary is the only backend resolution path
   (`--pi`, `PIXIP_PI`, or `[pi].bin`), with a clear startup error and install
   hint when none is configured. There is no silent fallback to `pi`.
2. Only the baseline capability contract (`rpc-v1` + `print-titles`) and
   respawn-from-JSONL reload remain; the optional `hello`/declared-reload path
   was removed.
3. The `pi-host/` workspace package, its embedded
   `@earendil-works/pi-coding-agent` dependency, fixtures, tests and docs are
   gone.
4. README, ARCHITECTURE, `docs/pi-bolt.md`, the feature inventory and the live
   Pi-Bolt acceptance script describe system Pi/Pi-Bolt as the default and no
   longer depend on the embedded host.
