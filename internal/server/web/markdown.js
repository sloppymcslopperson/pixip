// Markdown -> sanitized HTML for assistant text, using the vendored marked
// build. Raw HTML is escaped and links are limited to safe targets so harness
// text can never inject markup or navigate the shell away.

import { Renderer, marked } from "/vendor/marked.js";

const SAFE_HREF = /^(?:https?:|mailto:|#)/i;

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const renderer = new Renderer();

renderer.html = ({ text }) => escapeHtml(text ?? "");

renderer.link = function link(token) {
  const label = token.tokens ? this.parser.parseInline(token.tokens) : escapeHtml(token.text ?? "");
  const href = String(token.href ?? "");
  if (!SAFE_HREF.test(href)) return label;
  const title = token.title ? ` title="${escapeHtml(token.title)}"` : "";
  return `<a href="${escapeHtml(href)}"${title} target="_blank" rel="noopener noreferrer">${label}</a>`;
};

renderer.image = function image(token) {
  const alt = escapeHtml(token.text ?? "image");
  const href = String(token.href ?? "");
  if (!SAFE_HREF.test(href)) return alt;
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">[image: ${alt}]</a>`;
};

marked.use({
  gfm: true,
  renderer: {
    html: renderer.html,
    link: renderer.link,
    image: renderer.image,
  },
});

export function markdownToHtml(source) {
  const text = String(source ?? "");
  if (!text.trim()) return "";
  try {
    return marked.parse(text);
  } catch {
    return `<p>${escapeHtml(text)}</p>`;
  }
}

// Wrap already-sanitized markdown HTML as a lit-html template result. This is
// the only place the shell lets an HTML string become DOM; callers must pass
// markdownToHtml output only.
export function markdownTemplate(source) {
  const html = markdownToHtml(source);
  const strings = [html];
  strings.raw = strings;
  return { _$litType$: 1, strings, values: [] };
}
