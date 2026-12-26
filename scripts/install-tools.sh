#!/usr/bin/env bash
# Install the pinned verification tools into GOBIN (default $(go env GOPATH)/bin).
set -euo pipefail

GOBIN_DIR="$(go env GOBIN)"
if [[ -z "$GOBIN_DIR" ]]; then
  GOBIN_DIR="$(go env GOPATH)/bin"
fi

go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.16.0
go install github.com/securego/gosec/v2/cmd/gosec@v2.31.0
go install golang.org/x/vuln/cmd/govulncheck@v1.11.0
go install github.com/zricethezav/gitleaks/v8@v8.30.1

echo "tools installed into $GOBIN_DIR"
echo "ensure it is on PATH: export PATH=\"$GOBIN_DIR:\$PATH\""
