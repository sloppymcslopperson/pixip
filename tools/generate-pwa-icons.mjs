#!/usr/bin/env node
/**
 * Generate the static PWA/Home Screen icons under src/client/.
 *
 * Pure Node (zlib + a tiny PNG encoder), no image or canvas dependency. The
 * icons are a dark gradient tile with a lavender pixel "p" and a cyan
 * prompt bar, matching the dark #16141f shell. Re-run after changing the
 * artwork:
 *
 *   node tools/generate-pwa-icons.mjs
 */
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const CLIENT_DIR = fileURLToPath(new URL("../src/client/", import.meta.url));

const BACKGROUND_TOP = [22, 20, 31];
const BACKGROUND_BOTTOM = [31, 26, 48];
const GLYPH = [214, 205, 255];
const ACCENT = [125, 211, 252];

function inRoundRect(x, y, x0, y0, x1, y1, radius) {
	const cx = Math.min(Math.max(x, x0 + radius), x1 - radius);
	const cy = Math.min(Math.max(y, y0 + radius), y1 - radius);
	return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2 && x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

/** Sample the icon at normalized coordinates (0..1). */
function shade(x, y) {
	// Vertical background gradient.
	const t = y;
	let r = BACKGROUND_TOP[0] + (BACKGROUND_BOTTOM[0] - BACKGROUND_TOP[0]) * t;
	let g = BACKGROUND_TOP[1] + (BACKGROUND_BOTTOM[1] - BACKGROUND_TOP[1]) * t;
	let b = BACKGROUND_TOP[2] + (BACKGROUND_BOTTOM[2] - BACKGROUND_TOP[2]) * t;

	const glyph = GLYPH;
	const accent = ACCENT;

	// Lowercase "p": vertical stem (with descender) plus a rounded bowl with a
	// dark counter. Coordinates leave padding for a maskable safe zone.
	const stem = inRoundRect(x, y, 0.33, 0.28, 0.43, 0.77, 0.05);
	const bowlOuter = inRoundRect(x, y, 0.33, 0.28, 0.67, 0.61, 0.13);
	const bowlInner = inRoundRect(x, y, 0.43, 0.37, 0.57, 0.52, 0.06);
	if (stem || (bowlOuter && !bowlInner)) {
		r = glyph[0];
		g = glyph[1];
		b = glyph[2];
	}

	// Small cyan prompt bar under the bowl, a nod to the terminal transcript.
	if (inRoundRect(x, y, 0.52, 0.67, 0.7, 0.73, 0.03)) {
		r = accent[0];
		g = accent[1];
		b = accent[2];
	}

	return [r, g, b];
}

function render(size) {
	const samples = 4;
	const pixels = Buffer.alloc(size * size * 4);
	for (let py = 0; py < size; py += 1) {
		for (let px = 0; px < size; px += 1) {
			let r = 0;
			let g = 0;
			let b = 0;
			for (let sy = 0; sy < samples; sy += 1) {
				for (let sx = 0; sx < samples; sx += 1) {
					const [cr, cg, cb] = shade((px + (sx + 0.5) / samples) / size, (py + (sy + 0.5) / samples) / size);
					r += cr;
					g += cg;
					b += cb;
				}
			}
			const count = samples * samples;
			const index = (py * size + px) * 4;
			pixels[index] = Math.round(r / count);
			pixels[index + 1] = Math.round(g / count);
			pixels[index + 2] = Math.round(b / count);
			pixels[index + 3] = 255;
		}
	}
	return encodePng(size, size, pixels);
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
	let c = n;
	for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	CRC_TABLE[n] = c >>> 0;
}

function crc32(buffer) {
	let c = 0xffffffff;
	for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
	const header = Buffer.alloc(4);
	header.writeUInt32BE(data.length, 0);
	const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body), 0);
	return Buffer.concat([header, body, crc]);
}

function encodePng(width, height, rgba) {
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y += 1) {
		raw[y * (stride + 1)] = 0;
		rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk("IHDR", ihdr),
		chunk("IDAT", deflateSync(raw, { level: 9 })),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

const targets = [
	{ file: "icon-192.png", size: 192 },
	{ file: "icon-512.png", size: 512 },
	{ file: "apple-touch-icon.png", size: 180 },
];

for (const { file, size } of targets) {
	await writeFile(`${CLIENT_DIR}${file}`, render(size));
	console.log(`wrote src/client/${file} (${size}x${size})`);
}
