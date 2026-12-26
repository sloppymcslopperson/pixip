import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

const baseCss = await readFile(new URL("../src/client/base.css", import.meta.url), "utf8");

describe("waiting dot color", () => {
	it("uses the palette blue for waiting instead of pink", () => {
		assert.match(baseCss, /--user:\s*#7aa2f7;/);
		assert.match(baseCss, /--waiting:\s*var\(--user\);/);
		assert.doesNotMatch(baseCss, /--waiting:\s*#ff9ecb/i);
	});

	it("keeps the waiting dot animation and reduced-motion opt-out", () => {
		assert.match(
			baseCss,
			/\.dot\.waiting\s*\{\s*background:\s*var\(--waiting\);\s*animation:\s*waiting-breathe 2s ease-in-out infinite;\s*\}/,
		);
		assert.match(
			baseCss,
			/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.dot\.waiting\s*\{\s*animation:\s*none;\s*\}\s*\}/,
		);
	});
});
