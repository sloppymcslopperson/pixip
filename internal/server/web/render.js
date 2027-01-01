// rAF-batched lit-html rendering of the session stream.

import { html, render } from "/vendor/lit-html.js";
import { composerAffordance, composerTemplate } from "./composer.js";
import { markdownTemplate } from "./markdown.js";

let root = null;
let getState = null;
let actions = null;
let scheduled = false;

export function initRenderer(rootElement, stateGetter, actionHandlers) {
  root = rootElement;
  getState = stateGetter;
  actions = actionHandlers;
  renderNow();
}

// One scheduled render per animation frame; WebSocket message macrotasks do not
// batch with each other on their own.
export function scheduleRender() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    renderNow();
  });
}

function renderNow() {
  if (!root || !getState) return;
  render(view(getState(), actions), root);
}

const CONNECTION_LABELS = {
  connecting: "connecting",
  attaching: "attaching",
  attached: "attached",
  reconnecting: "reconnecting…",
  reconnect_failed: "disconnected — reconnect attempts exhausted",
  disconnected: "disconnected",
  error: "connection error",
};

export function relativeTime(value, nowMs = Date.now()) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  const diff = Math.max(0, nowMs - ms);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  const years = Math.floor(days / 365);
  return `${years}y ago`;
}

function sessionHref(file) {
  return `/?session=${encodeURIComponent(file)}`;
}

function sessionsScreenView(state, handlers) {
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  const nowMs = handlers && handlers.now ? handlers.now() : Date.now();
  const placeholder = state.sessionsLoaded ? "no sessions" : "loading…";
  return html`
    <section class="screen sessions-screen" data-screen="sessions" aria-label="Sessions">
      <header class="sessions-header">
        <div class="sessions-title">sessions</div>
        <a class="nav-live-link" href="/">live session</a>
      </header>
      ${state.sessionsError
        ? html`<p class="sessions-placeholder sessions-error">${state.sessionsError}</p>`
        : ""}
      ${sessions.length === 0
        ? state.sessionsError
          ? ""
          : html`<p class="sessions-placeholder">${placeholder}</p>`
        : html`
            <nav class="session-list">
              ${sessions.map(
                (item) => html`
                  <div class="session-row" data-session=${item.file}>
                    <a
                      class="session-link${item.live ? ' session-live' : ''}"
                      href=${item.live ? "/" : sessionHref(item.file)}
                      >${item.label || item.id || item.file}${item.live ? " · live" : ""}</a
                    >
                    <span class="session-time">${relativeTime(item.mtime, nowMs)}</span>
                  </div>
                `,
              )}
            </nav>
          `}
    </section>
  `;
}

function statusView(state, handlers) {
  return html`
    <header class="status-bar">
      <span class="connection connection-${state.connection}">${CONNECTION_LABELS[state.connection] || state.connection}</span>
      ${state.connectionDetail ? html`<span class="connection-detail">${state.connectionDetail}</span>` : ""}
      <span class="session-id">session: ${state.sessionId || "—"}</span>
      <span class="session-state">state: ${state.sessionState || "—"}</span>
      <a class="nav-sessions-link" href="/?screen=sessions">sessions</a>
      ${state.model
        ? html`<span class="status-model">${state.model.provider}/${state.model.model}</span>`
        : ""}
      ${state.thinking
        ? html`<span class="status-thinking">thinking: ${state.thinking}</span>`
        : ""}
      ${state.agentBusy ? html`<span class="agent-state">agent running</span>` : ""}
      ${state.connection === "reconnect_failed"
        ? html`<button
            type="button"
            class="reconnect-button"
            @click=${() => handlers.reconnect && handlers.reconnect()}
          >
            Reconnect
          </button>`
        : ""}
    </header>
  `;
}

function historyControls(state, handlers) {
  if (!state.readOnly || !state.historyHasMore) return "";
  return html`
    <div class="history-controls">
      <button
        type="button"
        class="load-older-button"
        @click=${() => handlers.loadOlder && handlers.loadOlder()}
      >
        Load older
      </button>
    </div>
  `;
}

function truncatedBanner(state, handlers) {
  if (!state.replayTruncated) return "";
  return html`
    <div class="notice notice-truncated" role="status">
      <span>Earlier history is unavailable; the live stream may be incomplete.</span>
      <button
        type="button"
        class="full-reload-button"
        @click=${() => handlers.fullReload && handlers.fullReload()}
      >
        Reload full history
      </button>
    </div>
  `;
}

function toolView(item) {
  const showTitle = item.title && item.title !== item.name;
  const hasDetails = item.args || item.result;
  return html`
    <details class="tool">
      <summary class="tool-line">
        <span class="tool-name">${item.name || "tool"}</span>
        ${showTitle ? html`<span class="tool-title">${item.title}</span>` : ""}
        ${item.summary ? html`<span class="tool-summary">${item.summary}</span>` : ""}
        ${item.status ? html`<span class="tool-status tool-status-${item.status}">${item.status}</span>` : ""}
      </summary>
      <div class="tool-body">
        ${item.args
          ? html`<div class="tool-section">
              <div class="tool-label">args</div>
              <pre class="tool-pre">${item.args}</pre>
            </div>`
          : ""}
        ${item.result
          ? html`<div class="tool-section">
              <div class="tool-label">result</div>
              <pre class="tool-pre">${item.result}</pre>
            </div>`
          : ""}
        ${hasDetails ? "" : html`<div class="tool-empty">no details</div>`}
      </div>
    </details>
  `;
}

function itemView(item) {
  switch (item.kind) {
    case "message":
      if (item.role === "user") {
        return html`
          <article class="message user">
            <div class="who">you</div>
            <div class="body user-text">${item.text}</div>
          </article>
        `;
      }
      return html`
        <article class="message assistant">
          <div class="who">assistant</div>
          <div class="body markdown">${item.text ? markdownTemplate(item.text) : ""}</div>
        </article>
      `;
    case "thought":
      return html`
        <details class="thought">
          <summary>thinking</summary>
          <pre class="thought-text">${item.text}</pre>
        </details>
      `;
    case "tool":
      return toolView(item);
    case "notice":
      return html`<div class="notice notice-${item.noticeKind}" role="status">${item.text}</div>`;
    default:
      return "";
  }
}

function view(state, handlers) {
  return html`
    <div class="shell" data-active-screen=${state.screen}>
      <main class="screen session-screen session-column" data-screen="session">
        ${statusView(state, handlers)}
        ${truncatedBanner(state, handlers)}
        ${historyControls(state, handlers)}
        <section class="stream" aria-live="polite">
          ${state.items.map(itemView)}
        </section>
        ${state.readOnly ? "" : composerTemplate(composerAffordance(state), handlers.send)}
      </main>
      ${sessionsScreenView(state, handlers)}
    </div>
  `;
}
