// Wires the client state, renderer, and connection together into one shell
// instance. Kept separate from app.js so tests can mount a shell against fake
// sockets or timers.

import { createState, reduceFrame, resetState, setConnection } from "./state.js";
import { connectSession } from "./ws.js";
import { initRenderer, scheduleRender } from "./render.js";

function normalizeSessionEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const file = typeof raw.session === "string" ? raw.session : "";
  if (!file) return null;
  return {
    file,
    id: typeof raw.id === "string" ? raw.id : "",
    label: typeof raw.label === "string" ? raw.label : "",
    mtime: typeof raw.mtime === "string" ? raw.mtime : "",
    size: typeof raw.size === "number" ? raw.size : 0,
    live: raw.live === true,
  };
}

export function startShell({
  root,
  session: sessionFile = "",
  screen: screenParam = "",
  connectionOptions = {},
  windowRef = typeof window !== "undefined" ? window : null,
  fetchImpl = typeof fetch !== "undefined" ? fetch.bind(globalThis) : null,
  now = () => Date.now(),
} = {}) {
  const state = createState();
  state.screen = screenParam === "sessions" ? "sessions" : "session";
  let session = null;
  let destroyed = false;

  const actions = {
    prompt(text) {
      if (state.readOnly) return false;
      return session ? session.sendPrompt(text) : false;
    },
    steer(text) {
      if (state.readOnly) return false;
      return session ? session.sendSteer(text) : false;
    },
    send(text, command) {
      if (command === "steer") return actions.steer(text);
      if (command === "prompt") return actions.prompt(text);
      return false;
    },
    loadOlder() {
      if (!state.readOnly || !state.historyHasMore || !session) return false;
      state.prepending = true;
      state.prependIndex = 0;
      const sent = session.sendHistoryBefore(state.historyCursor);
      if (!sent) {
        state.prepending = false;
        state.prependIndex = 0;
      }
      return sent;
    },
    reconnect() {
      if (session) session.reconnectNow();
    },
    fullReload() {
      resetState(state);
      if (session) session.reconnectNow();
      scheduleRender();
    },
    now() {
      return now();
    },
    async refreshSessions() {
      if (!fetchImpl) return false;
      try {
        const response = await fetchImpl("/sessions");
        if (!response || !response.ok) {
          throw new Error(`HTTP ${response ? response.status : "error"}`);
        }
        const body = await response.json();
        if (destroyed) return false;
        const rawSessions = body && Array.isArray(body.sessions) ? body.sessions : [];
        state.sessions = rawSessions.map(normalizeSessionEntry).filter(Boolean);
        state.sessionsLoaded = true;
        state.sessionsError = "";
        scheduleRender();
        return true;
      } catch (error) {
        if (destroyed) return false;
        state.sessionsLoaded = true;
        state.sessionsError = error && error.message ? error.message : "failed to load sessions";
        scheduleRender();
        return false;
      }
    },
  };

  initRenderer(root, () => state, actions);

  session = connectSession({
    getLastSeenSeq: () => state.lastSeenSeq,
    ...connectionOptions,
    session: connectionOptions.session ?? sessionFile,
    onFrame(frame) {
      reduceFrame(state, frame);
      scheduleRender();
    },
    onStatus(status, detail = "") {
      setConnection(state, status, detail);
      scheduleRender();
    },
  });

  void actions.refreshSessions();

  const onPageHide = () => {
    if (session) session.close();
  };
  if (windowRef && windowRef.addEventListener) {
    windowRef.addEventListener("pagehide", onPageHide);
  }

  return {
    state,
    actions,
    session,
    refreshSessions() {
      return actions.refreshSessions();
    },
    destroy() {
      destroyed = true;
      if (windowRef && windowRef.removeEventListener) {
        windowRef.removeEventListener("pagehide", onPageHide);
      }
      if (session) session.close();
      session = null;
    },
  };
}
