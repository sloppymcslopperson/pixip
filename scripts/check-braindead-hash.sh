#!/usr/bin/env bash
# Verify that vendored braindead.js matches the recorded SHA-256.
# Updating the recorded hash is explicit and requires --update.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

vendor_file="web/tests/vendor/braindead.js"
hash_file="web/tests/vendor/braindead.sha256"

mode="verify"
case "${1:-}" in
  "")
    ;;
  --update)
    mode="update"
    ;;
  -h|--help)
    sed -n '2,4p' "${BASH_SOURCE[0]}"
    exit 0
    ;;
  *)
    echo "usage: $0 [--update]" >&2
    exit 2
    ;;
esac

if [[ ! -f "$vendor_file" ]]; then
  echo "error: missing vendored file: $vendor_file" >&2
  exit 1
fi

actual="$(sha256sum "$vendor_file" | awk '{print $1}')"

if [[ "$mode" == "update" ]]; then
  printf '%s  %s\n' "$actual" "$vendor_file" > "$hash_file"
  echo "recorded braindead.js sha256: $actual"
  exit 0
fi

if [[ ! -f "$hash_file" ]]; then
  echo "error: missing recorded hash: $hash_file" >&2
  echo "run: $0 --update" >&2
  exit 1
fi

expected="$(awk 'NR == 1 {print $1}' "$hash_file")"
if [[ ! "$expected" =~ ^[0-9a-f]{64}$ ]]; then
  echo "error: invalid recorded hash in $hash_file" >&2
  exit 1
fi

if [[ "$actual" != "$expected" ]]; then
  echo "error: braindead.js hash mismatch" >&2
  echo "  recorded: $expected" >&2
  echo "  actual:   $actual" >&2
  echo "braindead.js is vendored unmodified; restore it or explicitly run: $0 --update" >&2
  exit 1
fi

echo "braindead.js hash ok: $actual"
