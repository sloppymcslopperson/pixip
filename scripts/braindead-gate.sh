#!/usr/bin/env bash
# Soft browser test gate for the bug report page.
#
# Starts no daemon. Run the dev server with --dev-tests first, for example:
#   go run ./cmd/pixip --driver dummy --dev-tests
# Then run:
#   ./scripts/braindead-gate.sh
#
# The script verifies the braindead.js hash, opens the test page with
# agent-browser, waits for tests to settle, and prints started/passed/failed/empty.
# Environment overrides:
#   BRAINDEAD_TEST_URL      default http://127.0.0.1:8137/tests/
#   BRAINDEAD_GATE_TIMEOUT  seconds to wait for tests to finish (default 30)
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

./scripts/check-braindead-hash.sh

url="${BRAINDEAD_TEST_URL:-http://127.0.0.1:8137/tests/}"
timeout="${BRAINDEAD_GATE_TIMEOUT:-30}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url)
      if [[ $# -lt 2 ]]; then
        echo "error: --url needs a value" >&2
        exit 2
      fi
      url="$2"
      shift 2
      ;;
    --timeout)
      if [[ $# -lt 2 ]]; then
        echo "error: --timeout needs a value" >&2
        exit 2
      fi
      timeout="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,17p' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *)
      echo "error: unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if ! [[ "$timeout" =~ ^[0-9]+$ ]]; then
  echo "error: timeout must be a non-negative integer" >&2
  exit 2
fi
if ! command -v agent-browser >/dev/null 2>&1; then
  echo "error: agent-browser not found on PATH" >&2
  exit 1
fi

cleanup() {
  agent-browser close >/dev/null 2>&1 || true
}
trap cleanup EXIT

agent-browser open "$url" >/dev/null

deadline=$((SECONDS + timeout))
started=""
passed=""
failed=""
empty=""

while true; do
  raw="$(agent-browser eval '(() => { const c = globalThis.global_test_counts; if (!c) return ""; return [c.started, c.success, c.fail, c.empty, c.in_flight].join(" "); })()' 2>/dev/null || true)"
  raw="${raw#\"}"
  raw="${raw%\"}"
  if [[ "$raw" =~ ^([0-9]+)\ ([0-9]+)\ ([0-9]+)\ ([0-9]+)\ ([0-9]+)$ ]]; then
    started="${BASH_REMATCH[1]}"
    passed="${BASH_REMATCH[2]}"
    failed="${BASH_REMATCH[3]}"
    empty="${BASH_REMATCH[4]}"
    in_flight="${BASH_REMATCH[5]}"
    if [[ "$in_flight" -eq 0 ]]; then
      break
    fi
  fi
  if (( SECONDS >= deadline )); then
    echo "error: timed out waiting for braindead tests at $url" >&2
    if [[ -n "$started" ]]; then
      echo "  started=$started passed=$passed failed=$failed empty=$empty in_flight=${in_flight:-?}" >&2
    fi
    exit 1
  fi
  sleep 0.2
done

printf 'started=%s passed=%s failed=%s empty=%s\n' "$started" "$passed" "$failed" "$empty"

if [[ "$failed" -ne 0 ]]; then
  exit 1
fi
if [[ "$started" -eq 0 ]]; then
  echo "error: no braindead tests started" >&2
  exit 1
fi
