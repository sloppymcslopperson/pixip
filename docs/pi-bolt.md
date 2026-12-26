# Pi-Bolt system backend

Stock [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt) is a first-class Pi RPC
v1 executable for pixip: pixip spawns it as the configured system Pi backend,
reads its reported Pi version and distribution, and uses the same hub, wire
protocol and browser client as stock Pi. System Pi/Pi-Bolt is the normal backend;
pixip no longer embeds a Pi SDK or ships `pixip-pi-host`, and no custom build or
shim is required.

## Selecting and pinning it

Select it with `--pi` or `PIXIP_PI`:

```bash
pixip daemon --data-dir ./tmp/dev --pi /opt/pi-bolt/pi
PIXIP_PI=/opt/pi-bolt/pi pixip daemon --data-dir ./tmp/dev
```

For a service, pin the binary in `<data-dir>/pixip.toml`. A non-empty `[pi].bin`
selects the executable directly, so the CLI flags are not needed. Relative paths
resolve against the data dir, and the rest of the folder beside the executable
must stay intact.

```toml
[pi]
bin = "/opt/pi-bolt/pi"
version = "1.6.0"       # distribution version, e.g. Pi-Bolt
pi_version = "1.10.0"   # embedded Pi version
sha256 = "<64 hex chars>" # optional executable hash
```

- A missing or non-executable `bin` refuses startup.
- A configured path, `version`, `pi_version` or `sha256` mismatch logs a clear
  `pi pin mismatch: ... continuing` warning and starts. If an explicit `--pi`
  or `PIXIP_PI` overrides a configured `bin`, that path difference warns too.
- Once started, the daemon remembers the executable's mtime/size (and hash when
  pinned). If `pi-bolt update` or `pi-bolt compile` replaces it while the daemon
  runs, the next child spawn logs `pi pin warning: ... changed since daemon
start ... Restart the daemon to adopt it deliberately; continuing`. Updating
  Pi-Bolt is a deliberate daemon restart/rollout, not a hot swap.
- Every Pi child gets `PIBOLT_NO_AUTO_UPDATE=1`, so Pi-Bolt's background
  auto-update cannot replace the executable out from under the daemon even if
  the user enables `piBolt.autoUpdate` in Pi's global settings.

## Verification status

`tools/pi-bolt-acceptance.mjs` is the live acceptance run. It is gated on an
explicit binary path, so `npm run check` skips it cheaply:

```bash
PIXIP_PI_BOLT=/path/to/pi-bolt/pi node tools/pi-bolt-acceptance.mjs
```

It uses a scratch `--data-dir` and the real user Pi agent/extension config,
never `~/.pi/agent/sessions`, and checks:

- daemon startup with a matching `[pi]` pin and no pin warnings;
- new session uses Pi-Bolt, reports the embedded Pi version and distribution,
  and keeps session files under `<data-dir>/sessions` with a v3 header;
- attach over the real WebSocket snapshot path, a minimal real prompt, automatic
  title, manual rename, fork, clone and `/new` re-keying;
- stop, resume/reattach and name persistence;
- loading a synthetic Pi 1.11 v3 session under Pi-Bolt 1.10;
- `pixip reload` respawning the Pi-Bolt child from JSONL;
- automatic crash recovery after killing the child, clean shutdown and child
  cleanup;
- spawn-to-`get_state` and daemon create/reattach timings.

Last run (2026-12-23, Node 22.23.5, Linux x64, Intel Xeon E5-2680 v2 without
AVX2 so the `linux-x64-baseline` build was required):

- Pi-Bolt: `Pi-Bolt 1.6.0, Pi 1.10.0, linux-x64-baseline, JIT off`
  (release archive `pi-bolt-linux-x64-baseline.tar.gz`, SHA-256
  `c0283990844aea8f0ae96d95a8ce0727ad7702ad567b1e5ca8e67fe6ab5317a0`).
- All acceptance checks passed. The configured extension set in
  `~/.pi/agent/settings.json` at the time was `fit`, `freshmaker`, `git`,
  `pixip-agents`, `pixip-questionnaire`, `pixip-show-image`, `pixip-inbox` and
  `npm:pi-agent-browser`; `llama` and `mcp` were not installed in that settings
  file, so those two names from the original report were not exercised.

| metric (median where repeated)         | Pi-Bolt 1.6.0 |
| -------------------------------------- | ------------- |
| spawn to `get_state` (3 runs, medians) | 125-136 ms    |
| daemon cold create / attach            | 205-226 ms    |
| daemon reattach (stop then resume)     | 0.2-0.4 s     |

The exact warm-reattach numbers include the WebSocket attach. The numbers are
consistent with the previous report's ~118 ms blank-home Pi-Bolt probe: command
and event latency use the ordinary Pi RPC path.

## Pi version policy and `models.json` guard

Pi-Bolt 1.6.0 embeds Pi 1.10.0, and stock Pi distributions can differ in their
effective Pi version. Both are allowed as an experimental mixed runtime, but
every child is checked against its effective Pi version before it is trusted
with the shared agent config:

- `models.json` entries with `type: "classifier"` or `type: "image"` require
  Pi 1.11.0+. On a Pi 1.10 child such as Pi-Bolt 1.6.0, pixip refuses the spawn
  with an error naming `models.json`, the offending entries and the effective Pi
  version. Pi 1.10 never silently loads those entries as ordinary chat models.
- If the effective Pi version cannot be determined at all (version probe fails
  or returns nothing), a config containing those typed entries also fails
  closed. A version token that is present but not comparable (for example a
  test/fake token) warns and continues.
- Unknown future model entry types warn and continue; missing `models.json` is
  fine and unreadable/malformed JSON warns without blocking.
- The guard reads only the child's effective agent-dir `models.json`
  (`PI_CODING_AGENT_DIR` or `~/.pi/agent/models.json`) and never copies or
  modifies it. Every configured Pi/Pi-Bolt executable answers `--version`, so
  the same cached probe drives the version check; version-sensitive configs wait
  for that probe before spawn, while ordinary configs keep the asynchronous
  probe.
- Session diagnostics report the effective Pi version and the compatibility
  result under `SessionInfo.backend.compatibility` (`status`, `configPath`,
  `issues`).

Upgrade path: when Pi-Bolt ships a release embedding Pi 1.11+, update its pinned
`pi_version` (and `version`/`sha256`) in `[pi]`, then raise pixip's typed-entry
support threshold if appropriate. The version-aware guard stays in place as a
general check for lower or unknown effective versions.

## Behaviour under the pixip contract

| area               | Pi-Bolt 1.6.0 behaviour                                                                           | pixip handling                                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| startup handshake  | plain Pi RPC v1; no capability record                                                             | baseline `rpc-v1` + `print-titles`; asynchronous cached `--version` probe                                                                                                        |
| `/reload`          | no in-place reload RPC command; `pi-bolt` session `/reload` is not pixip's hub reload              | `/reload` respawns the child from its JSONL; correct, but extension memory is lost and process churn remains                                                                     |
| Pi version         | 1.6.0 embeds Pi 1.10.0; stock Pi may embed a newer version                                        | version is reported separately from the distribution; v3 session files load both ways                                                                                            |
| `models.json` skew | Pi 1.10 ignores Pi 1.11 `type: "classifier" \| "image"` entries and can treat them as chat models | version-aware guard refuses such configs on Pi 1.10 with a clear error; unknown future types warn and continue; compatibility is surfaced in `SessionInfo.backend.compatibility` |
| extension runtime  | default JIT-off build interprets runtime TypeScript extensions under Bun/JSC                      | ordinary extensions work; `bun:ffi` needs the JIT build or `pi-bolt compile`; project `.pi/extensions` still load at runtime                                                     |
| update/compile     | replacing the executable changes the next process                                                 | auto-update disabled via env; replacement after startup warns on next spawn and requires a deliberate daemon restart                                                             |

pixip deliberately does not build or ship a custom Pi distribution, and the
embedded `pixip-pi-host` backend is retired. See
[docs/pi-bolt-distribution.md](pi-bolt-distribution.md) for that decision and
the completed migration.

## Platform and build constraints

Pi-Bolt ships compiled executables, not an importable SDK:

- **Linux x64**: glibc 2.17+ or musl builds (musl needs `libstdc++`); standard
  builds target AVX2 CPUs, `linux-x64-baseline` targets any x64 CPU with SSE4.2.
- **Linux arm64**: glibc builds (and Android/Termux arm64); Alpine/musl ARM64 is
  not supported by current releases.
- **macOS**: arm64 (Apple silicon), macOS 13+ only; no Intel Mac build.
- **Windows**: x64, Windows 10 1809+ or Windows 11 (ARM runs under x64
  emulation); compiled code uses AVX2 where available, bytecode fallback on
  older CPUs.
- **CPU floor**: SSE4.2 is required for all x64 builds; a CPU without SSE4.2
  fails with an illegal instruction. Non-AVX2 CPUs need the baseline build.
- **AOT address space**: compiled code reserves about 10 GB of virtual address
  space (reserved, not resident). Under a tight address-space limit it prints a
  stderr notice and falls back to bytecode (still works, slower; usable down to
  about 1.5 GB).
- **Bundle shape**: the original report described a roughly 54 MB executable
  bundle; the 1.6.0 `linux-x64-baseline` release archive is ~80.9 MB compressed
  and unpacks a ~234.5 MB `pi` executable plus its folder (`pi-start`, themes,
  assets, wasm, native helpers). Keep the folder together or link the launcher;
  copying the executable alone loses themes, HTML export and image tools.
- **Licensing if ever bundled**: Pi-Bolt itself is MIT-licensed and ships its
  notices, but its Bun/JavaScriptCore runtime carries LGPL obligations. pixip
  does not bundle or redistribute Pi-Bolt (see
  [docs/pi-bolt-distribution.md](pi-bolt-distribution.md)); if that ever changes,
  review the LGPL notice and relinking obligations and keep the whole folder
  together. This is a constraint to check with counsel, not a legal opinion.
