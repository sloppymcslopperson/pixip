import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { markdownToHtml } from "../src/client/markdown.js";
import {
	ansiToHtml,
	assistantErrorHtml,
	bashCardHtml,
	bashStartCard,
	compactionBoundaryLabel,
	compactionCancelLabel,
	compactionCancelNeedsConfirm,
	compactionStatusText,
	escapeHtml,
	formatDuration,
	formatMessageTime,
	pendingErrorHtml,
	pendingSessionHtml,
	renderAssistant,
	renderEntry,
	renderMessage,
	renderUserBody,
	renderUserText,
	LIVE_THINKING_ATTR,
	LIVE_THINKING_SELECTOR,
	summarizeArgs,
	textOf,
	toolCallText,
	thinkingBoxHtml,
	thinkingStatus,
	toolBlock,
} from "../src/client/render.js";

describe("ansi", () => {
	it("maps SGR colors to spans and leaves text alone", () => {
		assert.equal(ansiToHtml("\u001b[31mred\u001b[0m plain"), '<span style="color:#f7768e">red</span> plain');
	});

	it("keeps nested attributes on one span", () => {
		assert.equal(ansiToHtml("\u001b[1;32mgreen\u001b[0m"), '<span style="color:#9ece6a;font-weight:700">green</span>');
	});

	it("drops OSC titles and non-SGR CSI", () => {
		assert.equal(ansiToHtml("\u001b]0;window\u0007text\u001b[2K ok"), "text ok");
	});

	it("collapses carriage-return progress to its final segment", () => {
		assert.equal(ansiToHtml("10%\r55%\r100%\n"), "100%\n");
	});

	it("does not treat U+2028 as a line boundary", () => {
		assert.equal(ansiToHtml("a\u2028b"), "a\u2028b");
	});

	it("escapes html in tool output", () => {
		assert.equal(ansiToHtml("<script>&"), "&lt;script&gt;&amp;");
	});
});

describe("rendering", () => {
	it("formats message time as local HH:mm today and YYYY-MM-DD HH:mm on other days", () => {
		const now = new Date(2026, 10, 21, 18, 0, 0).getTime();
		assert.equal(formatMessageTime(new Date(2026, 10, 21, 14, 3).getTime(), now), "14:03");
		assert.equal(formatMessageTime(new Date(2026, 10, 20, 9, 7).getTime(), now), "2026-11-20 09:07");
		assert.equal(formatMessageTime(new Date(2025, 0, 2, 3, 4).getTime(), now), "2025-01-02 03:04");
		for (const bad of [undefined, null, "", "   ", "not-a-date", 0, -1, Number.NaN])
			assert.equal(formatMessageTime(bad, now), "", String(bad));
	});

	it("shows user and assistant byline timestamps without changing untimed markup", () => {
		const now = new Date(2026, 10, 21, 18, 0, 0).getTime();
		const today = new Date(2026, 10, 21, 14, 3).getTime();
		const older = new Date(2026, 10, 20, 9, 7).getTime();
		const user = renderMessage({ role: "user", timestamp: today, content: [{ type: "text", text: "hi" }] }, "u1", {
			now,
		});
		assert.match(user, /<div class="who has-time"><span class="who-text">you<\/span><time class="msg-time"/);
		assert.match(user, />14:03<\/time>/);
		const assistant = renderMessage(
			{ role: "assistant", timestamp: older, content: [{ type: "text", text: "hello" }] },
			"a1",
			{ now },
		);
		assert.match(assistant, /<span class="who-text">pi<\/span><time class="msg-time"/);
		assert.match(assistant, />2026-11-20 09:07<\/time>/);
		const untimed = renderMessage({ role: "user", content: [{ type: "text", text: "hi" }] }, "u2", { now });
		assert.match(untimed, /<div class="who">you<\/div>/);
		assert.equal(untimed.includes("msg-time"), false);
	});

	it("falls back to the snapshot entry timestamp when the message has none", () => {
		const now = new Date(2026, 10, 21, 18, 0, 0).getTime();
		const html = renderEntry(
			{
				id: "e1",
				type: "message",
				timestamp: new Date(2026, 10, 20, 9, 7).getTime(),
				message: { role: "user", content: [{ type: "text", text: "old" }] },
			},
			{ now },
		);
		assert.match(html, /<time class="msg-time"/);
		assert.match(html, />2026-11-20 09:07<\/time>/);
	});

	it("summarizes a tool call to one line", () => {
		assert.equal(summarizeArgs("bash", { command: "ls   -la\n  /tmp" }), "ls -la /tmp");
		assert.equal(summarizeArgs("read", { path: "/a/b" }), "/a/b");
		assert.equal(summarizeArgs("x", {}), "");
	});

	it("renders complete call arguments for drawer tool cards", () => {
		const command = `echo "${"x".repeat(140)}"\necho <done>`;
		const bash = toolBlock("bash", summarizeArgs("bash", { command }), "ok", "", 12, "c1", {
			args: { command, timeout: 5000 },
			sections: true,
		});
		assert.match(bash, /class="tool-section"/);
		assert.match(bash, /class="tool-section-label">call</);
		assert.match(bash, /class="tool-section-label">output</);
		assert.match(bash, /class="tool-in">echo &quot;/);
		assert.ok(bash.includes("x".repeat(140)));
		assert.ok(bash.includes("\necho &lt;done&gt;"));
		assert.ok(bash.indexOf("tool-in") < bash.indexOf("tool-out"));
		// Unknown arguments do not invent a call section.
		const unknown = toolBlock("read", "", "x", "", null, "c2", { args: null, sections: true });
		assert.equal(unknown.includes('<div class="tool-section-label">call</div>'), false);
	});

	it("formats bash commands raw and other arguments as YAML", () => {
		assert.equal(toolCallText("bash", { command: "a\n  b", timeout: 1 }), "a\n  b");
		assert.equal(toolCallText("Bash", { command: "ls" }), "ls");
		assert.equal(toolCallText("bash", { timeout: 1 }), "timeout: 1");
		assert.equal(toolCallText("read", { path: "/a b", offset: 2 }), "path: /a b\noffset: 2");
		assert.equal(toolCallText("read", null), "");
	});

	it("escapes YAML values that would change meaning and nests containers", () => {
		assert.equal(
			toolCallText("edit", {
				path: "/tmp/a.js",
				edits: [{ oldText: "a: b", newText: "line1\nline2" }],
				force: true,
				count: null,
			}),
			'path: /tmp/a.js\nedits:\n  - oldText: "a: b"\n    newText: "line1\\nline2"\nforce: true\ncount: null',
		);
		assert.equal(toolCallText("x", { flags: ["true", "-n", "plain"] }), 'flags:\n  - "true"\n  - "-n"\n  - plain');
		assert.equal(toolCallText("x", { empty: {}, list: [] }), "empty: {}\nlist: []");
	});

	it("joins text content blocks", () => {
		assert.equal(
			textOf([
				{ type: "text", text: "a" },
				{ type: "thinking", thinking: "b" },
			]),
			"ab",
		);
	});

	it("renders recorded user images as thumbnails without losing text", () => {
		const html = renderMessage(
			{
				role: "user",
				content: [
					{ type: "text", text: "look at this" },
					{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
				],
			},
			"entry-1",
		);
		assert.match(html, /look at this/);
		assert.match(html, /class="msg-images"/);
		assert.match(html, /src="data:image\/png;base64,aGVsbG8="/);
		// Fork and reftag actions are attached by reftagActions.js, not this HTML.
		assert.equal(html.includes("data-fork"), false);
	});

	it("renders an image-only user message and falls back to [image] when empty", () => {
		const imageOnly = renderMessage({
			role: "user",
			content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" }],
		});
		assert.match(imageOnly, /class="msg-images"/);
		assert.doesNotMatch(imageOnly, /\[image\]/);
		assert.match(renderMessage({ role: "user", content: [] }), /\[image\]/);
	});

	it("marks error tool blocks without losing the call id", () => {
		const html = toolBlock("bash", "false", "boom", " error", 12, "call_1");
		assert.match(html, /class="tool error"/);
		assert.match(html, /data-call="call_1"/);
		assert.match(html, /12ms/);
	});

	it("shows only show_image_to_user images, visibly above the folded text", () => {
		const html = renderMessage(
			{
				role: "toolResult",
				toolName: "show_image_to_user",
				toolCallId: "call_img",
				content: [
					{ type: "text", text: "ignored in favour of details" },
					{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
					{ type: "image", data: "c2Vjb25k", mimeType: "image/png" },
				],
				details: {
					path: "/tmp/shot.png",
					caption: "Login screen",
					bytes: 1234,
					thumbnail: false,
					overSourceLimit: false,
					tooLarge: false,
				},
			},
			undefined,
			{ sessionId: "s1" },
		);
		assert.match(html, /class="tool image-card"/);
		assert.match(html, /class="msg-images tool-images"/);
		assert.match(html, /src="data:image\/png;base64,aGVsbG8="/);
		assert.doesNotMatch(html, /c2Vjb25k/);
		assert.doesNotMatch(html, /loading="lazy"/);
		assert.match(html, /Login screen/);
		assert.match(html, /href="\/api\/sessions\/s1\/files\?path=%2Ftmp%2Fshot\.png" download/);
		assert.ok(html.indexOf("tool-images") < html.indexOf('<details class="tool-text"'));
	});

	it("leaves images from other tools as text", () => {
		const html = renderMessage({
			role: "toolResult",
			toolName: "read",
			content: [
				{ type: "text", text: "Read image file [image/png]" },
				{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
			],
		});
		assert.doesNotMatch(html, /msg-image/);
		assert.match(html, /Read image file/);
	});

	it("labels an over-limit thumbnail with a download link", () => {
		const html = renderMessage(
			{
				role: "toolResult",
				toolName: "show_image_to_user",
				content: [
					{ type: "text", text: "size note" },
					{ type: "image", data: "dGh1bWI=", mimeType: "image/jpeg" },
				],
				details: {
					path: "/tmp/big.png",
					bytes: 2 * 1024 * 1024,
					thumbnail: true,
					overSourceLimit: true,
					tooLarge: false,
				},
			},
			undefined,
			{ sessionId: "s1" },
		);
		assert.match(html, /over the 1 MB limit/);
		assert.match(html, /download original/);
		assert.match(html, /%2Ftmp%2Fbig\.png/);
	});

	it("escapes tool names and summaries", () => {
		assert.equal(escapeHtml('<a href="x">'), "&lt;a href=&quot;x&quot;&gt;");
	});

	describe("renderUserText ref placeholders", () => {
		it("splices one tag with escaping intact around and inside the prose", () => {
			const html = renderUserText('<b>see</b> "[pixip-ref=history/s/e1]" & more');
			assert.match(html, /^&lt;b&gt;see&lt;\/b&gt; &quot;/);
			assert.match(
				html,
				/<span class="reftag-token" data-reftag="\[pixip-ref=history\/s\/e1\]">\[pixip-ref=history\/s\/e1\]<\/span>/,
			);
			assert.match(html, /&quot; &amp; more$/);
		});

		it("splices several tags in one line, keeping the prose between them", () => {
			const html = renderUserText(
				"a [pixip-ref=history/s/e1] b [pixip-ref=inbox/m1] c [pixip-ref=history/s/msg:user:1735689600000] d",
			);
			assert.equal(html.match(/class="reftag-token"/g)?.length, 3);
			assert.match(html, /<\/span> b <span/);
			assert.match(html, /a <span/);
			assert.match(html, / d$/);
		});

		it("leaves malformed and non-pixip fragments as escaped text", () => {
			for (const text of [
				"[pixip-ref=history/only-two]",
				"[pixip-ref=history/a/b/c]",
				"[ref=history/a/b]",
				"[pixip-ref=inbox/a b]",
			]) {
				const html = renderUserText(text);
				assert.equal(html.includes("reftag-token"), false, text);
				assert.equal(html, escapeHtml(text), text);
			}
		});

		it("keeps the raw tag as the placeholder text so an unresolved ref is literal", () => {
			const tag = "[pixip-ref=inbox/unknown]";
			assert.ok(renderUserText(tag).includes(`>${tag}<`));
		});
	});

	it("renders user ref placeholders through renderUserBody", () => {
		const html = renderUserBody({
			content: [{ type: "text", text: "before [pixip-ref=history/s/e1] after" }],
		});
		assert.match(html, /class="reftag-token"/);
		assert.match(html, /^<div class="text">before /);
	});

	it("renders a bash card with the excluded badge and terminal state", () => {
		const html = bashCardHtml({
			command: "cat secret",
			output: "a\nb",
			exitCode: 0,
			cancelled: false,
			truncated: false,
			excludeFromContext: true,
		});
		assert.match(html, /class="block bash excluded"/);
		assert.match(html, /class="badge excluded">excluded</);
		assert.match(html, /<span class="bash-cmd">cat secret<\/span>/);
		assert.match(html, /<pre class="bash-out">a\nb<\/pre>/);
		assert.match(html, /exit 0/);
	});

	it("keeps the bash card for running, empty, failed and truncated output", () => {
		const running = bashCardHtml({ command: "npm test", output: "", running: true });
		assert.match(running, /class="block bash running empty"/);
		assert.match(running, /running…/);
		assert.match(running, /class="bash-abort"[^>]*>abort</);
		const cancelled = bashCardHtml({ command: "npm test", output: "", cancelled: true, exitCode: null });
		assert.match(cancelled, /cancelled/);
		assert.doesNotMatch(cancelled, /bash-abort/);
		const failed = bashCardHtml({ command: "false", output: "", exitCode: 1 });
		assert.match(failed, /class="block bash error empty"/);
		assert.match(failed, /exit 1/);
		assert.doesNotMatch(failed, /bash-abort/);
		const truncated = bashCardHtml({
			command: "yes",
			output: "x",
			exitCode: 0,
			truncated: true,
			fullOutputPath: "/tmp/full.log",
		});
		assert.match(truncated, /truncated/);
		assert.match(truncated, /\/tmp\/full\.log/);
	});
});

describe("markdown", () => {
	it("renders gfm blocks and inline markup", () => {
		const html = markdownToHtml(
			"# Title\n\n**bold** and *it* and `code`\n\n- one\n- two\n\n> quoted\n\n[link](https://example.com)a\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1;\n```\n",
		);
		assert.match(html, /<h1>Title<\/h1>/);
		assert.match(html, /<strong>bold<\/strong>/);
		assert.match(html, /<em>it<\/em>/);
		assert.match(html, /<code>code<\/code>/);
		assert.match(html, /<ul>[\s\S]*<li>one<\/li>/);
		assert.match(html, /<blockquote>[\s\S]*quoted/);
		assert.match(html, /<table>[\s\S]*<td>1<\/td>/);
		assert.match(html, /<pre><code class="language-js">const x = 1;\n<\/code><\/pre>/);
	});

	it("wraps tables in a scroll container", () => {
		const html = markdownToHtml("| a |\n|---|\n| 1 |\n");
		assert.match(html, /^<div class="md-table"><table>/);
		assert.match(html, /<\/table>\s*<\/div>$/);
	});

	it("opens links in a new tab", () => {
		const html = markdownToHtml("[docs](https://example.com/a?b=1&c=2)");
		assert.match(
			html,
			/<a href="https:\/\/example.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs<\/a>/,
		);
	});

	it("keeps in-page anchors and drops unsafe schemes", () => {
		assert.match(markdownToHtml("[top](#top)"), /<a href="#top"/);
		const unsafe = markdownToHtml("[click](javascript:alert(1))");
		assert.equal(unsafe.includes("javascript:"), false);
		assert.match(unsafe, /click/);
	});

	it("escapes raw html instead of executing it", () => {
		const html = markdownToHtml('<div onclick="x()">hi</div>\n\n<script>alert(1)</script>');
		assert.equal(html.includes("<div"), false);
		assert.equal(html.includes("<script"), false);
		assert.match(html, /&lt;div onclick=&quot;x\(\)&quot;&gt;hi&lt;\/div&gt;/);
		assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
	});

	it("escapes markup inside fenced code and keeps it verbatim", () => {
		const html = markdownToHtml("```\n<b>a</b>\n  indented\n```");
		assert.match(html, /&lt;b&gt;a&lt;\/b&gt;\n {2}indented/);
	});

	it("renders nothing for empty input", () => {
		assert.equal(markdownToHtml(""), "");
		assert.equal(markdownToHtml("   \n"), "");
		assert.equal(markdownToHtml(undefined), "");
	});

	it("leaves user messages literal and renders assistant ones", () => {
		const user = renderMessage({ role: "user", content: [{ type: "text", text: "**not bold** <b>" }] });
		assert.match(user, /\*\*not bold\*\* &lt;b&gt;/);
		assert.equal(user.includes("<strong>"), false);
		const assistant = renderMessage({ role: "assistant", content: [{ type: "text", text: "**bold**" }] });
		assert.match(assistant, /<strong>bold<\/strong>/);
	});

	it("keeps message actions out of rendered HTML", () => {
		const message = { role: "user", content: [{ type: "text", text: "fork me" }] };
		for (const html of [
			renderMessage(message, 'e"1'),
			renderMessage({ role: "assistant", content: [{ type: "text", text: "hi" }] }, "a1"),
		]) {
			assert.equal(html.includes("data-fork"), false);
			assert.equal(html.includes("data-reftag"), false);
			assert.equal(html.includes("fork-action"), false);
		}
	});

	it("renders a failed turn instead of nothing", () => {
		const message = {
			role: "assistant",
			content: [],
			stopReason: "error",
			errorMessage:
				'opencode-go API error (400): {"type":"invalid_request_error","message":"Every provider serving this model trains on request data."}',
		};
		const html = renderMessage(message);
		assert.match(html, /<section class="block assistant error">/);
		assert.match(html, /opencode-go API error \(400\): Every provider serving this model trains on request data\./);
		assert.equal(html.includes("invalid_request_error"), false);
		assert.equal(
			renderMessage({ role: "assistant", content: [], stopReason: "error" }).includes("the request failed"),
			true,
		);
		// A normal stop has no error block.
		assert.equal(
			renderMessage({ role: "assistant", content: [{ type: "text", text: "hi" }], stopReason: "stop" }).includes(
				"assistant error",
			),
			false,
		);
	});

	it("escapes a raw, non-JSON provider error", () => {
		const html = assistantErrorHtml({
			role: "assistant",
			content: [],
			stopReason: "error",
			errorMessage: "boom <script>",
		});
		assert.match(html, /boom &lt;script&gt;/);
	});

	it("keeps thinking blocks as escaped ansi text in the shared box", () => {
		const html = renderAssistant([{ type: "thinking", thinking: "**raw** <i>" }], false);
		assert.match(html, /<details class="block meta thinking-indicator done">/);
		assert.match(html, /<summary>thinking<\/summary>/);
		assert.match(html, /\*\*raw\*\* &lt;i&gt;/);
		assert.equal(html.includes("<strong>"), false);
		// A thought-only message leaves no empty labelled answer block behind.
		assert.equal(html.includes("block assistant"), false);
	});

	it("preserves thought line breaks in the shared think body", () => {
		const html = thinkingBoxHtml("line one\nline two");
		assert.match(html, /<div class="think-live">line one\nline two<\/div>/);
	});

	it("skips thoughts with no visible text", () => {
		assert.equal(thinkingBoxHtml("   \n\t"), "");
		assert.equal(thinkingBoxHtml("\u001b[31m\u001b[0m"), "");
	});

	it("keeps the live and finalized status summaries distinct", () => {
		assert.equal(thinkingStatus(true).summary, "agent is thinking…");
		assert.match(thinkingStatus(true).className, / thinking-indicator active$/);
		assert.equal(thinkingStatus(false).summary, "thinking");
		assert.match(thinkingStatus(false).className, / thinking-indicator done$/);
	});

	it("marks only the transient live indicator, so the painter never adopts a finalized box", () => {
		const live = thinkingBoxHtml("streaming", { active: true, live: true });
		assert.match(live, /<details class="block meta thinking-indicator active" data-live="1">/);
		assert.equal(LIVE_THINKING_SELECTOR, '.thinking-indicator[data-live="1"]');
		const done = thinkingBoxHtml("finished");
		assert.equal(done.includes(LIVE_THINKING_ATTR), false);
		// The selector matches the live box and nothing else.
		assert.match(live, /data-live="1"/);
		assert.doesNotMatch(done, /data-live/);
	});

	it("combines several thinking blocks into one box before the answer and can keep it open", () => {
		const html = renderAssistant(
			[
				{ type: "thinking", thinking: "first" },
				{ type: "thinking", thinking: "second" },
				{ type: "text", text: "answer" },
			],
			false,
			{ openThinking: true },
		);
		assert.equal((html.match(/<details class="block meta thinking-indicator done"/g) ?? []).length, 1);
		assert.match(html, /<details class="block meta thinking-indicator done" open>/);
		assert.ok(html.includes("first\n\nsecond"));
		assert.ok(html.indexOf("</details>") < html.indexOf("block assistant"));
	});
});

describe("pending new session", () => {
	it("renders the starting row before an id exists", () => {
		assert.equal(pendingSessionHtml(), '<div class="block meta starting pending-session">starting session…</div>');
	});

	it("renders and escapes a create failure", () => {
		assert.equal(
			pendingErrorHtml("<boom>"),
			'<div class="block meta error pending-session">could not start session: &lt;boom&gt;</div>',
		);
	});
});

describe("bash start card", () => {
	it("carries the command, exclusion and running state", () => {
		const state = bashStartCard("ls -la", true);
		assert.deepEqual(state, {
			command: "ls -la",
			output: "",
			exitCode: null,
			cancelled: false,
			truncated: false,
			excludeFromContext: true,
			running: true,
		});
		assert.match(bashCardHtml(state), /running…/);
		assert.match(bashCardHtml(state), /excluded/);
	});
});

describe("compaction", () => {
	it("formats elapsed time without sub-second noise", () => {
		assert.equal(formatDuration(0), "0s");
		assert.equal(formatDuration(12_400), "12s");
		assert.equal(formatDuration(125_000), "2m 5s");
	});

	it("describes the running phase, elapsed time and a kept draft", () => {
		assert.equal(compactionStatusText("manual", 3_000), "compacting context (manual)… 3s");
		assert.equal(compactionStatusText("threshold", 61_000, true), "compacting context (threshold)… 1m 1s · draft kept");
	});

	it("names the cancel action by what cancelling actually does", () => {
		assert.equal(compactionCancelLabel("manual"), "cancel");
		assert.equal(compactionCancelLabel("threshold"), "cancel compaction and stop turn");
		assert.equal(compactionCancelLabel("overflow"), "cancel compaction and stop turn");
		assert.equal(compactionCancelNeedsConfirm("manual"), false);
		assert.equal(compactionCancelNeedsConfirm("threshold"), true);
		assert.equal(compactionCancelNeedsConfirm("overflow"), true);
	});

	it("labels the boundary with tokens, duration and clock time", () => {
		const entry = { id: "c1", type: "compaction", tokensBefore: 13_400, timestamp: "2026-11-21T12:34:00.000Z" };
		const label = compactionBoundaryLabel(entry, { durationMs: 12_000, estimatedTokensAfter: 1_200 });
		assert.match(label, /^compacted · 12s · 13k → ~1\.2k · \d{2}:\d{2}$/);
	});

	it("falls back to tokens before when no post-compaction estimate exists", () => {
		const label = compactionBoundaryLabel(
			{ type: "compaction", tokensBefore: 500, timestamp: "2026-11-21T12:34:00.000Z" },
			null,
		);
		assert.match(label, /^compacted · 500 before · \d{2}:\d{2}$/);
	});

	it("renders a collapsed boundary with the summary inside", () => {
		const html = renderEntry(
			{
				id: "c1",
				type: "compaction",
				summary: "kept the API notes",
				tokensBefore: 13_400,
				timestamp: "2026-11-21T12:34:00.000Z",
			},
			{ compaction: { id: "c1", durationMs: 12_000, estimatedTokensAfter: 1_200 } },
		);
		assert.match(html, /^<details class="compact-boundary"><summary>/);
		assert.match(html, /13k → ~1\.2k/);
		assert.match(html, /kept the API notes/);
		assert.doesNotMatch(html, /<details[^>]* open/);
	});

	it("ignores metadata intended for a different boundary", () => {
		const html = renderEntry(
			{ id: "c2", type: "compaction", summary: "old", tokensBefore: 900, timestamp: "2026-11-21T12:00:00.000Z" },
			{ compaction: { id: "c1", durationMs: 12_000, estimatedTokensAfter: 100 } },
		);
		assert.doesNotMatch(html, /12s/);
		assert.match(html, /900 before/);
	});
});
