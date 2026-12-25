# Transcript reading

The transcript is where a pixip session is read: one append-only column of typed blocks that grows while the agent works and stays stable while the reader scrolls back. Main chat keeps prose, errors and deliberate image cards; thinking, tool and bash activity is collapsed behind a per-message wrench button that opens one shared drawer north of the composer. A reader can switch the live activity row between a wrapping icon row and one summary button, follow live activity or pause it, search into elided content, enlarge the text without moving the composer, load older history a window at a time, and jump back to the newest message. This area inventories that surface; composing, ref grammar, extension dialogs and session controls have their own areas.

## Contents

- [User stories](#user-stories)
- [The reading surface](#the-reading-surface)
- [Watching a turn arrive](#watching-a-turn-arrive)
- [Thinking, live and finished](#thinking-live-and-finished)
- [Tool cards and bash output](#tool-cards-and-bash-output)
- [Activity affordances and the drawer](#activity-affordances-and-the-drawer)
- [Search results and jumps](#search-results-and-jumps)
- [Images in the transcript](#images-in-the-transcript)
- [References inside messages](#references-inside-messages)
- [Reading a long session](#reading-a-long-session)
- [Transcript readability controls](#transcript-readability-controls)
- [Port-relevant technical notes](#port-relevant-technical-notes)
- [Boundaries](#boundaries)
- [Sources](#sources)

## User stories

- As a reader on a phone, I want answers to reflow without sideways scrolling, so I never pan a paragraph or code block.
- As a reader, I want thinking, tool cards and bash cards out of the main conversation and attached to the message that owns them, so logs do not bury the reply.
- As a reader, I want a per-message wrench button with a tool-call count, and a live choice between compact icon chips and one summary button, so I can scan activity without leaving the conversation.
- As a reader debugging, I want to open the shared drawer on one message's activity, collapse entries, watch the live turn follow, and ask for the full text of a truncated block without loading the whole session.
- As a reader searching old history, I want a hit on elided thinking, tool or bash content to open the owning message's drawer and highlight the exact entry.
- As a reader of a long session, I want to load older history a window at a time and jump back to the newest message without losing my place.
- As a reader who scrolled up, I want new output to arrive without yanking me to the bottom.
- As a reader with tired eyes, I want larger transcript text while composer, header and footer stay the same size.
- As a reader who reconnects mid-turn, I want the streamed text and current thought restored.

## The reading surface

The session screen is a header, the transcript column (`#log`), the shared activity drawer (`#activity-drawer`, hidden until an affordance opens it), the inline extension surfaces, the composer and the footer. `#log` is the transcript's scroll container; the capped activity drawer has its own internal scroll for its log. Both sit in the flex column, with the centered column at most 104 characters and transcript children keeping their natural height so cards cannot collapse to their border. Blocks are typed by producer and history versus transient.

A **user block** has a blue rail and a `you` label. Its text is literal with newlines preserved, so a pasted stack trace reads as sent; recorded image attachments appear as tappable thumbnails.

An **assistant block** has the accent rail and a `pi` label. Its Markdown — headings, lists, tables, fenced code — renders once per message, never per delta. Fenced code scrolls inside its own box, so the page never scrolls sideways. Thinking and non-visible tool calls are not inline: they belong behind the message's wrench button in the byline's action-button row.

A **visible tool card** exists only for `show_image_to_user`; it stays in main chat with its image strip and folded text output. All other tool cards live in the drawer log, folded by default: name in warning colour, a one-line argument summary, and the duration once it ends. Opening one reveals ANSI-coloured output capped at 60 % of the viewport and scrolling internally; errors tint the name and empty calls are inert.

A **bash card** is the `!`/`!!` sibling and lives in the drawer log: green `$` prompt, command, optional `excluded` badge, streamed output, and a meta line with exit code, cancellation, truncation or the full-output path. A running card says `running…`; a non-zero exit tints it red. Each drawer entry is individually collapsible.

**Meta blocks** are the quiet rail: the `compacted` boundary disclosure, branch summaries, custom notes, extension notes, local restart and reload notices, the `starting session…` hint and the empty-transcript placeholder. They stay visible and never create or split an activity owner. Local notices are never written to the session file.

Two things sit in the flow without being history: the **peer notice** banner when another live session shares the directory, and the floating **jump to newest** pill.

<svg viewBox="0 0 360 640" width="100%" style="display:block;width:100%;max-width:360px;height:auto" role="img" aria-label="Wireframe of the session transcript with main-chat prose, a per-message wrench button inline with the byline, an open activity drawer above the composer, and a visible show_image_to_user image card">
  <rect x="8" y="4" width="344" height="632" rx="18" fill="#16141f" stroke="#322b45"/>
  <text x="22" y="26" font-family="ui-monospace, monospace" font-size="10" fill="#9b93b4">‹</text>
  <text x="38" y="26" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">noise reduction</text>
  <text x="300" y="26" font-family="ui-monospace, monospace" font-size="10" fill="#6f6889">● ⋯</text>
  <line x1="8" y1="36" x2="352" y2="36" stroke="#322b45"/>
  <rect x="20" y="46" width="2" height="44" fill="#7aa2f7"/>
  <text x="30" y="52" font-family="ui-monospace, monospace" font-size="8" fill="#7aa2f7">YOU</text>
  <text x="30" y="68" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">check the transcript noise</text>
  <rect x="20" y="102" width="2" height="58" fill="#bb9af7"/>
  <text x="30" y="108" font-family="ui-monospace, monospace" font-size="8" fill="#bb9af7">PI</text>
  <text x="30" y="124" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">Answers and errors stay in</text>
  <text x="30" y="138" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">main chat.</text>
  <rect x="30" y="148" width="176" height="24" rx="12" fill="#1d1a29" stroke="#322b45"/>
  <text x="40" y="164" font-family="ui-monospace, monospace" font-size="8.5" fill="#9b93b4">🔧 2</text>
  <rect x="20" y="190" width="2" height="52" fill="#bb9af7"/>
  <text x="30" y="196" font-family="ui-monospace, monospace" font-size="8" fill="#bb9af7">PI</text>
  <text x="30" y="212" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">Only show_image_to_user</text>
  <text x="30" y="226" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">keeps a visible image card.</text>
  <rect x="30" y="244" width="300" height="28" rx="4" fill="#1d1a29" stroke="#322b45"/>
  <text x="38" y="262" font-family="ui-monospace, monospace" font-size="8.5" fill="#e0af68">show_image_to_user</text>
  <rect x="8" y="310" width="344" height="164" fill="#1d1a29" stroke="#322b45"/>
  <text x="20" y="330" font-family="ui-monospace, monospace" font-size="8.5" fill="#6f6889">ACTIVITY</text>
  <text x="220" y="330" font-family="ui-monospace, monospace" font-size="8.5" fill="#9ece6a">message sent</text>
  <text x="334" y="330" font-family="ui-monospace, monospace" font-size="11" fill="#9b93b4">×</text>
  <rect x="20" y="342" width="320" height="30" rx="5" fill="#241f33" stroke="#322b45"/>
  <text x="28" y="360" font-family="ui-monospace, monospace" font-size="8.5" fill="#9b93b4">▸ thinking · line breaks + ANSI</text>
  <rect x="20" y="378" width="320" height="30" rx="5" fill="#241f33" stroke="#322b45"/>
  <text x="28" y="396" font-family="ui-monospace, monospace" font-size="8.5" fill="#e0af68">▸ read  render.js</text>
  <text x="300" y="396" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">4ms</text>
  <rect x="20" y="414" width="320" height="30" rx="5" fill="#241f33" stroke="#322b45"/>
  <text x="28" y="432" font-family="ui-monospace, monospace" font-size="8.5" fill="#9ece6a">▸ bash · exit 0</text>
  <text x="20" y="462" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">internally capped and scrollable; composer stays visible</text>
  <rect x="20" y="492" width="320" height="50" rx="8" fill="#1d1a29" stroke="#322b45"/>
  <text x="32" y="514" font-family="ui-monospace, monospace" font-size="9" fill="#6f6889">message pi…</text>
  <text x="32" y="530" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">composer remains usable while the drawer is open</text>
  <rect x="212" y="556" width="112" height="24" rx="12" fill="#241f33" stroke="#322b45"/>
  <text x="222" y="572" font-family="ui-monospace, monospace" font-size="9" fill="#e7e3f2">↓ jump to newest</text>
  <text x="22" y="606" font-family="ui-monospace, monospace" font-size="8" fill="#9b93b4">~/dev/pixip (main) • transcript reading</text>
  <text x="22" y="620" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">footer stays fixed under the composer</text>
</svg>

Main chat shows prose and the visible image card; thinking/tool/bash entries live behind the per-message wrench button and open in the shared drawer above the composer. The pill and the composer/footer are not transcript history.

## Watching a turn arrive

A live turn and a replayed session paint the same block language, and the reader should not be able to tell which path produced what is on screen.

When the user sends, an optimistic `you` block appears at once and is replaced by the real message when Pi echoes it. The assistant block is created lazily by the first text delta, so a turn that only thinks or only calls tools leaves no empty labelled block. Streamed text is raw and monospaced while it arrives and becomes Markdown at `message_end`, in place, keeping its position and any open detail; deltas coalesce to one paint per animation frame. Compaction paints a progress row with elapsed time and phase, then adds a boundary and re-requests history; an aborted compaction leaves the transcript alone. Retries and extension failures are toasts, not blocks.

Thinking deltas, non-visible tool starts/updates/ends and bash chunks update the temporary live activity row and the drawer in place instead of inserting cards into main chat; a visible `show_image_to_user` result still paints its card and owns the activity before it as a boundary.

Two statuses shape the screen before any message exists. A new session paints `starting session…` with a disabled composer while the child boots; a stopped session reattaches from its file, so history is readable before the agent is live. On attach the hub's bounded window paints first and the child's delta appends only genuinely new entries.

<svg viewBox="0 0 360 800" width="100%" style="display:block;width:100%;max-width:360px;height:auto" role="img" aria-label="Decision flow: a Pi record arrives, duplicates are ignored, live deltas append while snapshot windows merge, truncated blocks fetch their full entry, running tools stream output, and scrolling decides follow versus jump">
  <rect x="8" y="4" width="344" height="792" rx="14" fill="#16141f" stroke="#322b45"/>
  <rect x="18" y="20" width="196" height="34" rx="8" fill="#241f33" stroke="#322b45"/>
  <text x="28" y="42" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">Pi record arrives</text>
  <line x1="116" y1="54" x2="116" y2="76" stroke="#6f6889"/>
  <polygon points="116,76 218,108 116,140 14,108" fill="#1d1a29" stroke="#bb9af7"/>
  <text x="88" y="112" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">id known?</text>
  <line x1="218" y1="108" x2="252" y2="108" stroke="#6f6889" stroke-dasharray="3 3"/>
  <text x="258" y="104" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">yes</text>
  <text x="258" y="117" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">drop the</text>
  <text x="258" y="129" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">duplicate</text>
  <line x1="116" y1="140" x2="116" y2="162" stroke="#6f6889"/>
  <text x="126" y="156" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">no</text>
  <rect x="18" y="162" width="196" height="34" rx="8" fill="#241f33" stroke="#322b45"/>
  <text x="28" y="184" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">which path is it?</text>
  <line x1="116" y1="196" x2="116" y2="216" stroke="#6f6889"/>
  <rect x="18" y="216" width="196" height="54" rx="8" fill="#1d1a29" stroke="#322b45"/>
  <text x="28" y="234" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">live delta → append now</text>
  <text x="28" y="249" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">snapshot / resume → merge</text>
  <text x="28" y="264" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">by id, fill above in chunks</text>
  <line x1="116" y1="270" x2="116" y2="292" stroke="#6f6889"/>
  <polygon points="116,292 218,324 116,356 14,324" fill="#1d1a29" stroke="#bb9af7"/>
  <text x="80" y="328" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">text capped?</text>
  <line x1="218" y1="324" x2="252" y2="324" stroke="#6f6889" stroke-dasharray="3 3"/>
  <text x="258" y="320" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">yes</text>
  <text x="258" y="333" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">“load full”</text>
  <text x="258" y="345" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">fetches one</text>
  <text x="258" y="357" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">entry, keeps</text>
  <text x="258" y="369" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">open details</text>
  <text x="258" y="381" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">and distance</text>
  <line x1="116" y1="356" x2="116" y2="388" stroke="#6f6889"/>
  <text x="126" y="376" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">no</text>
  <polygon points="116,388 218,420 116,452 14,420" fill="#1d1a29" stroke="#bb9af7"/>
  <text x="76" y="424" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">tool running?</text>
  <line x1="218" y1="420" x2="252" y2="420" stroke="#6f6889" stroke-dasharray="3 3"/>
  <text x="258" y="416" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">yes</text>
  <text x="258" y="429" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">stream the</text>
  <text x="258" y="441" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">partial into</text>
  <text x="258" y="453" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">the card</text>
  <line x1="116" y1="452" x2="116" y2="484" stroke="#6f6889"/>
  <text x="126" y="472" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">no</text>
  <rect x="18" y="484" width="196" height="34" rx="8" fill="#241f33" stroke="#322b45"/>
  <text x="28" y="506" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">block is painted</text>
  <line x1="116" y1="518" x2="116" y2="548" stroke="#6f6889"/>
  <polygon points="116,548 218,580 116,612 14,580" fill="#1d1a29" stroke="#bb9af7"/>
  <text x="72" y="584" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">at the bottom?</text>
  <line x1="218" y1="580" x2="252" y2="580" stroke="#6f6889" stroke-dasharray="3 3"/>
  <text x="258" y="576" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">yes</text>
  <text x="258" y="589" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">follow live</text>
  <text x="258" y="601" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">output</text>
  <line x1="116" y1="612" x2="116" y2="644" stroke="#6f6889"/>
  <text x="126" y="632" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">no</text>
  <rect x="18" y="644" width="196" height="34" rx="8" fill="#241f33" stroke="#322b45"/>
  <text x="28" y="666" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">show jump to newest</text>
  <line x1="116" y1="678" x2="116" y2="708" stroke="#6f6889"/>
  <rect x="18" y="708" width="196" height="46" rx="8" fill="#1d1a29" stroke="#322b45"/>
  <text x="28" y="726" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">tap it → stick = true,</text>
  <text x="28" y="741" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">smooth scroll to the end</text>
  <text x="18" y="780" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">The same decisions apply to a live delta and to a replayed snapshot.</text>
</svg>

## Thinking, live and finished

Pi streams reasoning as its own event type, and pixip keeps it out of main chat while making it available from the owning message's activity affordance and drawer.

While the agent works, the temporary activity row at the bottom of `#log` shows the current thinking chip (or `agent is working` in summary mode); clicking it selects the live owner and opens the drawer, where the thought streams with ANSI styling and line breaks through the same collapsible thinking box as a finished thought. Reloading a busy chat seeds the snapshot's final trailing activity into that live row (with replayed tool starts deduped by call id), and a same-tab reconnect keeps live drawer selection, expansion and follow state. In the drawer, tapping the box opens or closes it. On attach the hub sends the current thought as a derived frame and the client restores it collapsed; a same-tab reconnect keeps the reader's open state. Completed thoughts come from the snapshot, and a thought that was never persisted is gone after a reload — it was never part of the session.

## Tool cards and bash output

Tool and bash cards render inside the shared activity drawer, in the item order of the owning message (never in main chat, except the deliberate `show_image_to_user` image card).

A tool card answers what ran, on what, did it work, how long. The name is warning-coloured, the argument summary is one ellipsized line picked from command, path, pattern, URL, query or file path, and the duration appears at the end. Output is converted from ANSI once, not per chunk, and scrolls inside a 60 % viewport cap so a huge log never takes over.

The bash card is the same idea with terminal semantics: escaped command, streamed output, and a meta line that is the authoritative end state. `!!` adds an `excluded` badge because its output stays in the session but out of the model context. Running and finished cards share one shell, so a reload repaints the same card. Each drawer entry is individually collapsible.

Both cards participate in truncation. The attach window caps text, marks the entry and adds `load full`; opening a folded card on a truncated block also asks for the full entry. One request per entry is in flight, and the replacement keeps the card's open state and the drawer's scroll position. An unflushed entry returns a retryable notice.

## Activity affordances and the drawer

Activity grouping is deterministic and client-only (`src/client/activity.js`, pure and Node-tested). Visible human-readable boundaries are assistant messages with non-empty answer text or an error, and visible `show_image_to_user` results. Each boundary owns the elided activity since the previous boundary: thinking blocks, non-visible tool calls/results (merged by `toolCallId` in call order) and `bashExecution` cards. Tool-only or thinking-only assistant messages paint no empty bubble; their activity attaches to the next boundary. User messages close the previous span and own no activity row. Compaction boundaries, branch summaries and custom notes stay inline and do not create or split owners. Trailing activity with no later human message gets a standalone trailing wrench. A future tool defaults to elided unless added to the one `isVisibleTool(name)` seam.

Every owner with elided activity gets a keyboard-accessible wrench button with its tool-call count in the message's action-button row, inline with the byline; owners with no activity get no wrench. The selected owner's wrench shows active state; clicking it or the live temp row selects the owner and opens the one shared drawer. While a turn is live, the temporary activity row at the bottom of `#log` still offers the overflow-menu mode: a wrapping row of compact chips labelled with thinking/tool name/status/duration, or one summary button (such as `agent is working · made 2 tool calls`). The choice is persisted in `localStorage` under `pixip.activityAffordance` (default `icons`).

The drawer (`#activity-drawer`) sits between `#log` and the extension display/blocking surfaces, north of the composer. It never auto-opens. It is content-sized with a max-height cap leaving a transcript sliver, and its log scrolls internally as a deliberate second scroll container; the composer stays visible and usable and extension panels keep their own slots. Entries reuse the collapsible thinking, folded tool and bash rendering. While following the live owner it scrolls to the newest entry; scrolling up pauses follow, returning to the bottom resumes it, and opening a historical owner never hijacks the live turn. When the final human message lands, the drawer stops following, stays open on the finished activity and shows `message sent` with a close button. Clicking the selected owner again, the close button, or Escape inside the drawer closes it; an owner leaving the loaded window closes it cleanly. A visible tool result boundary owns preceding activity and resets the live temp row to activity after the boundary. A steering user message closes the live span before it into a trailing activity owner ahead of the user block, starts a fresh live row after it, and survives the continuation's `agent_start`.

## Search results and jumps

In-chat search still scans the session JSONL server-side with the thinking and tool call/output toggles. Clicking a hit for a block visible in main chat jumps to its node in `#log` and flashes it as before. A hit on elided thinking, tool or bash content resolves its owning message/activity item through the activity model, opens the drawer on that owner, expands the matching entry (disambiguating multiple items sharing the entry by field kind and snippet), scrolls it into view and applies the same `.search-hit` flash. Search still closes after a jump. If the owning entry is outside the loaded window, the existing full-entry search preview remains the fallback and keeps rendering thinking/tool/bash content for older entries.

<svg viewBox="0 0 360 470" width="100%" style="display:block;width:100%;max-width:360px;height:auto" role="img" aria-label="Wireframe comparing a collapsed transcript card with the same card expanded, showing summary and duration then output and a load full control">
  <rect x="4" y="4" width="172" height="462" rx="12" fill="#16141f" stroke="#322b45"/>
  <rect x="184" y="4" width="172" height="462" rx="12" fill="#16141f" stroke="#322b45"/>
  <text x="16" y="24" font-family="ui-monospace, monospace" font-size="9" fill="#6f6889">COLLAPSED · THE DEFAULT</text>
  <text x="196" y="24" font-family="ui-monospace, monospace" font-size="9" fill="#6f6889">EXPANDED · ON TAP</text>
  <text x="16" y="46" font-family="ui-monospace, monospace" font-size="9" fill="#6f6889">▸ thinking</text>
  <rect x="16" y="56" width="148" height="28" rx="5" fill="#1d1a29" stroke="#322b45"/>
  <text x="24" y="74" font-family="ui-monospace, monospace" font-size="8.5" fill="#e0af68">read</text>
  <text x="52" y="74" font-family="ui-monospace, monospace" font-size="8.5" fill="#9b93b4">render.js</text>
  <text x="128" y="74" font-family="ui-monospace, monospace" font-size="8.5" fill="#6f6889">4ms</text>
  <rect x="16" y="94" width="148" height="28" rx="5" fill="#1d1a29" stroke="#322b45"/>
  <text x="24" y="112" font-family="ui-monospace, monospace" font-size="8.5" fill="#f7768e">bash</text>
  <text x="52" y="112" font-family="ui-monospace, monospace" font-size="8.5" fill="#9b93b4">npm run check</text>
  <text x="16" y="146" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">name · one-line args · time</text>
  <text x="16" y="160" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">output stays folded</text>
  <text x="16" y="192" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">expanded thinking</text>
  <text x="16" y="208" font-family="ui-monospace, monospace" font-size="8.5" fill="#9b93b4">weighs prepend vs append,</text>
  <text x="16" y="221" font-family="ui-monospace, monospace" font-size="8.5" fill="#9b93b4">then holds the distance</text>
  <text x="16" y="238" font-family="ui-monospace, monospace" font-size="8.5" fill="#9b93b4">from the bottom.</text>
  <text x="16" y="270" font-family="ui-monospace, monospace" font-size="9" fill="#6f6889">▾ thinking</text>
  <rect x="16" y="282" width="148" height="28" rx="5" fill="#1d1a29" stroke="#322b45"/>
  <text x="24" y="300" font-family="ui-monospace, monospace" font-size="8.5" fill="#e0af68">read</text>
  <text x="52" y="300" font-family="ui-monospace, monospace" font-size="8.5" fill="#9b93b4">render.js</text>
  <text x="128" y="300" font-family="ui-monospace, monospace" font-size="8.5" fill="#6f6889">4ms</text>
  <text x="16" y="326" font-family="ui-monospace, monospace" font-size="8.5" fill="#cfc9e0">```</text>
  <text x="16" y="339" font-family="ui-monospace, monospace" font-size="8.5" fill="#cfc9e0">export function toolBlock(</text>
  <text x="16" y="352" font-family="ui-monospace, monospace" font-size="8.5" fill="#cfc9e0">  name, summary, output) {</text>
  <text x="16" y="365" font-family="ui-monospace, monospace" font-size="8.5" fill="#cfc9e0">…</text>
  <text x="16" y="380" font-family="ui-monospace, monospace" font-size="8.5" fill="#6f6889">scrolling output, 60dvh cap</text>
  <rect x="16" y="392" width="74" height="22" rx="5" fill="#1d1a29" stroke="#322b45"/>
  <text x="24" y="407" font-family="ui-monospace, monospace" font-size="8" fill="#9b93b4">load full</text>
  <text x="16" y="434" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">only when the entry was</text>
  <text x="16" y="446" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">capped by the window</text>
  <rect x="196" y="46" width="148" height="28" rx="5" fill="#1d1a29" stroke="#322b45"/>
  <text x="204" y="64" font-family="ui-monospace, monospace" font-size="8.5" fill="#e0af68">bash</text>
  <text x="232" y="64" font-family="ui-monospace, monospace" font-size="8.5" fill="#9b93b4">npm run check</text>
  <text x="196" y="90" font-family="ui-monospace, monospace" font-size="8.5" fill="#9ece6a">$</text>
  <text x="208" y="90" font-family="ui-monospace, monospace" font-size="8.5" fill="#e7e3f2">npm run check</text>
  <text x="196" y="106" font-family="ui-monospace, monospace" font-size="8.5" fill="#cfc9e0">typecheck… ok</text>
  <text x="196" y="120" font-family="ui-monospace, monospace" font-size="8.5" fill="#cfc9e0">214 tests passing</text>
  <text x="196" y="136" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">exit 0 · 42s · not truncated</text>
  <text x="196" y="166" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">streamed text is plain; the</text>
  <text x="196" y="178" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">final body gets ANSI colour</text>
  <rect x="196" y="196" width="148" height="34" rx="5" fill="#1d1a29" stroke="#f7768e"/>
  <text x="204" y="218" font-family="ui-monospace, monospace" font-size="8.5" fill="#f7768e">bash</text>
  <text x="232" y="218" font-family="ui-monospace, monospace" font-size="8.5" fill="#9b93b4">npm test -- daemon</text>
  <text x="196" y="246" font-family="ui-monospace, monospace" font-size="8" fill="#f7768e">exit 1 · error tints the card</text>
  <rect x="196" y="266" width="148" height="58" rx="5" fill="#1d1a29" stroke="#322b45"/>
  <text x="204" y="282" font-family="ui-monospace, monospace" font-size="8.5" fill="#e0af68">show_image_to_user</text>
  <rect x="204" y="290" width="40" height="24" rx="3" fill="#322b45"/>
  <text x="252" y="306" font-family="ui-monospace, monospace" font-size="8" fill="#9b93b4">▸ output</text>
  <text x="196" y="344" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">image cards keep the picture</text>
  <text x="196" y="356" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">visible and fold the text</text>
  <text x="196" y="390" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">Every card is a native details</text>
  <text x="196" y="402" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">element: the reader owns open</text>
  <text x="196" y="414" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">state, and a repaint restores it.</text>
</svg>

## Images in the transcript

An image the **user attached** is recorded in the message and rendered as a thumbnail; tapping it opens the image sheet. The text stays primary, so a screenshot with a one-line question still reads as a question.

An image the **agent shows** comes from exactly one tool, `show_image_to_user`. That card is not a folded result: the image strip is visible at once, with caption, size note and download link beside it, and the text output folds underneath. Only that tool is a deliberate display; an image inside any other result stays textual. Over 1 MB becomes a thumbnail with a download link; over 20 MB, a link only.

The sheet and attachment picker belong to other areas; this one owns how a recorded or displayed image reads.

## References inside messages

A sent user message can carry a `[pixip-ref=…]` tag. In the transcript it becomes an inert inline chip labelled with the referenced message or inbox subject; an unresolved tag degrades to literal text. Transcript chips are display-only — following a reference is a composer action — so tapping one never changes what the reader sees.

Each block also carries a corner action bar: insert the ref into the composer, fork from this point, or copy the ref with or without an excerpt. Tool and compaction actions live in the always-visible summary, because a closed disclosure hides appended children. The grammar and resolver belong to the refs area; here a block's ref comes from its entry id, or from `msg:<role>:<timestamp>` for a live block.

## Reading a long session

The transcript is append-only, and navigation follows from that.

**Scrolling** is native and inside `#log` only. The reader is pinned while within 80 px of the bottom, and live output follows the end; scrolling further up unpins them and new output no longer moves the view. A floating `↓ jump to newest` pill appears while unpinned; tapping it re-pins and glides to the end. It hides immediately and never covers the composer or the inline surface.

**Appending** is cheap and stable: a resume delta adds only unseen entries, deduplicated by id, holding the distance from the bottom for an unpinned reader. Only a replacement snapshot (after compaction or `/new`) drops old windows.

**Prepending** is the delicate case. `load earlier` sits above the oldest painted entry and asks for the preceding window of up to 200 entries; it is disabled and says `loading…` while in flight. Duplicates are dropped and `scrollHeight - scrollTop` is held constant so the reader's line does not jump. With no more history the button disappears.

**Windowing** keeps the first paint small: the newest entries up to about 24 KB paint synchronously, then the older part of the window fills in ~32 KB chunks above, holding the distance each time and always painting at least one entry. The newest message is on screen at once and the rest appears before the reader can scroll into a hole.

A **stopped session** reads from local files the same way: the bounded tail paints, then a wake or restart attaches the child and resumes with the delta.

<svg viewBox="0 0 360 580" width="100%" style="display:block;width:100%;max-width:360px;height:auto" role="img" aria-label="Wireframe of a long session: load earlier at the top, scrolled-up reader with the jump pill, and a pinned view where the pill is hidden">
  <rect x="8" y="4" width="344" height="572" rx="16" fill="#16141f" stroke="#322b45"/>
  <text x="22" y="26" font-family="ui-monospace, monospace" font-size="10" fill="#e7e3f2">long session</text>
  <text x="300" y="26" font-family="ui-monospace, monospace" font-size="10" fill="#6f6889">● ⋯</text>
  <line x1="8" y1="36" x2="352" y2="36" stroke="#322b45"/>
  <rect x="20" y="48" width="320" height="26" rx="6" fill="#1d1a29" stroke="#322b45"/>
  <text x="134" y="65" font-family="ui-monospace, monospace" font-size="9" fill="#9b93b4">load earlier</text>
  <text x="20" y="98" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">↑ this button asks for the previous window</text>
  <rect x="20" y="112" width="2" height="40" fill="#7aa2f7"/>
  <text x="30" y="128" font-family="ui-monospace, monospace" font-size="9" fill="#e7e3f2">older message</text>
  <rect x="20" y="162" width="2" height="40" fill="#bb9af7"/>
  <text x="30" y="178" font-family="ui-monospace, monospace" font-size="9" fill="#e7e3f2">assistant answer</text>
  <rect x="20" y="212" width="2" height="40" fill="#7aa2f7"/>
  <text x="30" y="228" font-family="ui-monospace, monospace" font-size="9" fill="#e7e3f2">older message</text>
  <rect x="20" y="262" width="2" height="64" fill="#bb9af7"/>
  <text x="30" y="278" font-family="ui-monospace, monospace" font-size="9" fill="#e7e3f2">long answer, code block</text>
  <rect x="30" y="288" width="250" height="28" rx="4" fill="#241f33"/>
  <text x="38" y="306" font-family="ui-monospace, monospace" font-size="8.5" fill="#9ece6a">const window = planFirstPaint(…)</text>
  <rect x="216" y="344" width="124" height="26" rx="13" fill="#241f33" stroke="#322b45"/>
  <text x="226" y="361" font-family="ui-monospace, monospace" font-size="9" fill="#e7e3f2">↓ jump to newest</text>
  <line x1="20" y1="386" x2="340" y2="386" stroke="#322b45" stroke-dasharray="4 4"/>
  <text x="20" y="402" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">unpinned: new output lands below the fold,</text>
  <text x="20" y="414" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">the reader keeps their line, the pill appears</text>
  <rect x="20" y="430" width="320" height="40" rx="8" fill="#1d1a29" stroke="#322b45"/>
  <text x="32" y="454" font-family="ui-monospace, monospace" font-size="9" fill="#6f6889">message pi…</text>
  <text x="20" y="490" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">pinned: pill hidden, output follows the end</text>
  <text x="20" y="508" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">prepend, full-entry replace and scale change</text>
  <text x="20" y="520" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">all hold the same distance from the bottom</text>
  <text x="20" y="548" font-family="ui-monospace, monospace" font-size="8" fill="#6f6889">One scroll container: #log. Nothing else scrolls it.</text>
</svg>

## Transcript readability controls

Text size is the only reading preference, and it is transcript-scoped.

The header's `…` menu holds `A−`, the current percentage and `A+`. There are seven stops — 50, 65, 80, 100, 115, 130 and 150 % — and the buttons disable at the ends. A tap steps one stop; a long press (about half a second) resets to 100 % without also firing the step, so the reset is reachable on a phone without a settings detour. On desktop, `Ctrl/Cmd` with `-`, `+` or `0` steps down, up or resets; plain keys are untouched so typing is unaffected.

The preference is device-local and persists. Only the transcript scales: the multiplier applies to `#log`, so the composer keeps 16 px (no iOS focus zoom) and the header, footer and tool-card chrome keep their sizes. A change holds the reader's position, so enlarging the text does not throw away the paragraph being read.

## Port-relevant technical notes

Port notes only; the rules above are the contract.

### Bounded transcript data

The client never receives full history. On attach the hub reads backwards from the JSONL tail, starting at ~256 KB and growing up to 4 MB until the window holds 200 entries with visible main-chat content or reaches the file start, capping every text field at 8 KB and marking the entry `truncated: true`. If a capped window (or an older daemon) still lacks visible history, the client fallback fetches up to three preceding `earlier` windows; older history is `earlier {before}` → `history {entries, more}` in 200-entry windows; a resumed socket asks for `snapshot(since=<last entry id>)` and gets only the delta. The one full entry behind `load full` is `entry {id}` → `entry {entry | error}`, hard-capped at 8 MB; an unflushed entry returns an error the reader can retry. Dedupe is by `id` on append and prepend (`unseenEntries`, `prependWindow`); `mergeTail` keeps loaded windows unless the frame is a replacement.

### First paint and fill budgets

`transcriptWindow.js` is pure: `planFirstPaint` takes the newest entries up to 24 KB (at least one) and `planFillChunk` the previous ~32 KB. `renderTranscript` paints the first slice synchronously behind a token guard that cancels an in-flight fill, then fills above with `setTimeout(0)`.

### Live thinking buffer

`src/liveThinking.ts` keeps one buffer per attached session: text per content block, capped at 256 KB with the oldest trimmed first, cleared at `message_end`, `tool_execution_start` and `agent_settled`, never persisted. Thinking events carry a monotonic `seq` so deltas already folded into the derived frame are not applied twice on attach. After a snapshot the hub sends one `live_thinking {text, active, seq}` frame; `applyLiveThinkingFrame` preserves the tab's `expanded`. `thinkingStream.js` is the pure reducer, and `activityView.js` feeds the live temp row and drawer via `activity.js`'s live helpers.

### Scroll and readability state

`transcriptScroll.js` is pure: `shouldStick` (80 px), `readingDistance` (client height when pinned, else `scrollHeight - scrollTop`) and `restoreScrollTop`; every content or layout change captures a distance first and restores it after, and paints coalesce in `requestAnimationFrame` while `state.stick` is true. `#log` is the transcript's only scroll container; the activity drawer adds one capped internal scroll with pure follow state in `activityDrawerModel.js` (bottom resumes, scrolling up pauses, turn end stops and shows `message sent`), while sheets, surface and composer never scroll it. `transcriptScale.js` snaps to `STEPS`, maps missing or malformed storage to 100 %, and is applied as `--transcript-scale` on `documentElement` with `#log { font-size: calc(1rem * var(--transcript-scale, 1)) }`; the setting lives in `localStorage` under `pixip.transcriptScale`. The long-press reset is a 550 ms pointer timer that suppresses the click; keyboard uses `Ctrl/Cmd` + `-`/`+`/`0`.

### Rendering and safety

`render.js`, `markdown.js`, `transcriptWindow.js`, `activity.js` and `activityDrawerModel.js` are pure and shared with `node --test`; `transcript.js`, `transcriptView.js`, `activityView.js` and `activityDrawer.js` are the DOM painters. Markdown renders once per message through a vendored `marked` build; raw HTML is escaped and links are limited to `http(s)`, `mailto` and in-page targets. ANSI converts once on the final result — SGR styles to spans, 16-colour/256/truecolour mapped, CSI/OSC dropped, and a progress line keeps only its last carriage-return segment.

## Boundaries

The composer owns sending, steering, queue chips, attachments and the 16 px input; sheets own the image viewer. Extension requests and A2UI panels belong to the inline surface (separate from the activity drawer slot), the ref grammar and jump behaviour to the refs area, and the footer stats to session controls. This document records how content reads once it is in the transcript, and no port verdicts.

## Sources

`src/client/transcript.js`, `transcriptView.js`, `activity.js`, `activityView.js`, `activityDrawer.js`, `activityDrawerModel.js`, `thinkingStream.js`, `render.js`, `search.js`, `markdown.js`, `scroll.js`, `transcriptScroll.js`, `transcriptWindow.js`, `transcriptScale.js`, `transcript.css`, `src/liveThinking.ts`, `src/search.ts`, `src/jsonl.ts`, `src/wire.ts`, `ARCHITECTURE.md` (data flow, live thinking, wire protocol), and `ui_work/UI_WIDGET_BREAKDOWN.html` (session widgets).
