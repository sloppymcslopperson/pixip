// Package web embeds the browser test harness assets.
package web

import "embed"

// Tests holds the dev-only browser test page and its assets. The braindead.js
// file is vendored unmodified and guarded by web/tests/vendor/braindead.sha256.
//
//go:embed tests/index.html tests/tests.js tests/style.css tests/vendor/braindead.js
var Tests embed.FS
