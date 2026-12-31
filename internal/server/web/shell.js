// Wires the client state, renderer, and connection together into one shell
// instance. Kept separate from app.js so tests can mount a shell against fake
// sockets or timers.

import { createState, reduceFrame, resetState, setConnection } from "./state.js";
import { connectSession } from "./ws.js";
import { initRenderer, scheduleRender } from "./render.js";

export function startShell({
  root,
  connectionOptions = {},
  windowRef = typeof window !== "undefined" ? window : null,
} = {}) {
  const state = createState();
  let session = null;

  const actions = {
    prompt(text) {
      return session ? session.sendPrompt(text) : false;
    },
    steer(text) {
      return session ? session.sendSteer(text) : false;
    },
    send(text, command) {
      if (command === "steer") return actions.steer(text);
      if (command === "prompt") return actions.prompt(text);
      return false;
    },
    reconnect() {
      if (session) session.reconnectNow();
    },
    fullReload() {
      resetState(state);
      if (session) session.reconnectNow();
      scheduleRender();
    },
  };

  initRenderer(root, () => state, actions);

  session = connectSession({
    getLastSeenSeq: () => state.lastSeenSeq,
    ...connectionOptions,
    onFrame(frame) {
      reduceFrame(state, frame);
      scheduleRender();
    },
    onStatus(status, detail = "") {
      setConnection(state, status, detail);
      scheduleRender();
    },
  });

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
    destroy() {
      if (windowRef && windowRef.removeEventListener) {
        windowRef.removeEventListener("pagehide", onPageHide);
      }
      if (session) session.close();
      session = null;
    },
  };
}
