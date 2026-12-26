#!/usr/bin/env bash
# Full verification gate. A task is not done until this passes.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Tools installed by scripts/install-tools.sh live in GOBIN or GOPATH/bin.
if command -v go >/dev/null 2>&1; then
  tool_bin="$(go env GOBIN)"
  if [ -z "$tool_bin" ]; then
    tool_bin="$(go env GOPATH)/bin"
  fi
  PATH="$tool_bin:$PATH"
  export PATH
fi

missing=0
for tool in go gofmt golangci-lint gosec govulncheck gitleaks; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "error: required tool '$tool' not found on PATH" >&2
    missing=1
  fi
done
if [[ "$missing" -ne 0 ]]; then
  echo "install pinned tools with: ./scripts/install-tools.sh" >&2
  exit 1
fi

echo "==> gofmt"
unformatted="$(gofmt -l .)"
if [[ -n "$unformatted" ]]; then
  echo "unformatted files:" >&2
  echo "$unformatted" >&2
  exit 1
fi

echo "==> go mod tidy -diff"
go mod tidy -diff

echo "==> go vet"
go vet ./...

echo "==> golangci-lint"
golangci-lint run

echo "==> gosec"
gosec -quiet ./...

echo "==> govulncheck"
govulncheck ./...

echo "==> gitleaks (working tree)"
gitleaks dir --no-banner --redact .

echo "==> go test -race"
go test -race ./...

echo "all checks passed"
