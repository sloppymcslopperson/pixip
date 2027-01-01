// WebSocket connection, attach handshake, and auto-reconnect for the single
// live session. Reconnect is TCP-inspired: resubscribe with the cumulative ACK
// (last seen driver seq) and let journal replay converge the stream.

const WS_OPEN = 1;
const WS_CONNECTING = 0;

export const DEFAULT_RECONNECT = Object.freeze({
  initialDelayMs: 500,
  maxDelayMs: 15000,
  maxAttempts: 10,
  jitter: 0.2,
  stableAfterMs: 5000,
});

export function websocketURL() {
  const url = new URL("/ws", window.location.href);
  url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return url;
}

export function computeBackoffDelay(attempt, config = DEFAULT_RECONNECT, random = Math.random) {
  const exponential = config.initialDelayMs * 2 ** attempt;
  const capped = Math.min(config.maxDelayMs, exponential);
  const jitter = config.jitter ?? DEFAULT_RECONNECT.jitter;
  const factor = 1 + (random() * 2 - 1) * jitter;
  return Math.max(0, Math.min(config.maxDelayMs, Math.round(capped * factor)));
}

export function connectSession({
  onFrame = () => {},
  onStatus = () => {},
  getLastSeenSeq = () => 0,
  session = "",
  WebSocketImpl = WebSocket,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
  random = Math.random,
  config = {},
  url = websocketURL(),
  documentImpl = typeof document !== "undefined" ? document : null,
} = {}) {
  const cfg = { ...DEFAULT_RECONNECT, ...config };
  const readOnlySession = typeof session === "string" ? session : "";
  const readOnly = readOnlySession !== "";

  let socketMeta = null;
  let closedByUs = false;
  let attached = false;
  let terminalRejected = false;
  let terminalReason = "";
  let attempts = 0;
  let reconnectTimer = null;
  let stableTimer = null;
  let wasHidden = Boolean(documentImpl && documentImpl.visibilityState === "hidden");

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      clearTimeoutImpl(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function clearStableTimer() {
    if (stableTimer !== null) {
      clearTimeoutImpl(stableTimer);
      stableTimer = null;
    }
  }

  function openSocket() {
    const sock = new WebSocketImpl(url);
    const meta = { sock, intentional: false };
    socketMeta = meta;

    sock.addEventListener("open", () => {
      if (socketMeta !== meta) return;
      onStatus("attaching");
      const payload = readOnly
        ? { session: readOnlySession }
        : { last_seen_seq: getLastSeenSeq() };
      sock.send(JSON.stringify({ v: 1, type: "attach", payload }));
    });

    sock.addEventListener("message", (event) => {
      if (socketMeta !== meta) return;
      if (typeof event.data !== "string") return;
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }
      if (frame && frame.type === "attach.ack") {
        attached = true;
        terminalRejected = false;
        clearStableTimer();
        // Only a connection that stays attached for a while clears the
        // backoff history; rapid repeated drops keep escalating.
        stableTimer = setTimeoutImpl(() => {
          stableTimer = null;
          attempts = 0;
        }, cfg.stableAfterMs);
      } else if (readOnly && !attached && frame && frame.type === "command.rejected") {
        terminalRejected = true;
        terminalReason = (frame.payload && frame.payload.reason) || "read-only attach rejected";
      }
      onFrame(frame);
    });

    sock.addEventListener("close", () => {
      if (meta.intentional || closedByUs) return;
      if (socketMeta !== meta) return;
      socketMeta = null;
      attached = false;
      clearStableTimer();
      if (terminalRejected) {
        onStatus("error", terminalReason);
        return;
      }
      scheduleReconnect();
    });

    sock.addEventListener("error", () => {
      // Browsers follow a socket error with a close event; reconnect is driven
      // solely by close so a single drop cannot schedule twice.
    });
  }

  function abandonSocket() {
    const meta = socketMeta;
    if (!meta) return;
    meta.intentional = true;
    socketMeta = null;
    try {
      meta.sock.close();
    } catch {
      // Socket may already be closed.
    }
  }

  function scheduleReconnect() {
    if (closedByUs || terminalRejected || reconnectTimer !== null || socketMeta !== null) return;
    if (attempts >= cfg.maxAttempts) {
      onStatus("reconnect_failed", `${attempts} reconnect attempts failed`);
      return;
    }
    const delay = computeBackoffDelay(attempts, cfg, random);
    const attemptNumber = attempts + 1;
    attempts += 1;
    onStatus("reconnecting", `attempt ${attemptNumber} in ${(delay / 1000).toFixed(1)}s`);
    reconnectTimer = setTimeoutImpl(() => {
      reconnectTimer = null;
      if (closedByUs) return;
      openSocket();
    }, delay);
  }

  // Immediate reconnect preserving the current backoff history. Used by the
  // manual Reconnect button only (which explicitly resets attempts) and by
  // foreground resume (which preserves attempts so backoff still escalates).
  function startImmediate(metaIntended = false) {
    clearReconnectTimer();
    clearStableTimer();
    attached = false;
    if (metaIntended) abandonSocket();
    openSocket();
  }

  function reconnectNow() {
    if (closedByUs) return;
    attempts = 0;
    startImmediate(true);
  }

  function resumeFromBackground() {
    if (closedByUs) return;
    if (reconnectTimer !== null) {
      // Timers may have been suspended while hidden; verify now instead of
      // waiting out the remaining backoff.
      startImmediate(true);
      return;
    }
    const meta = socketMeta;
    if (meta) {
      if (meta.sock.readyState === WS_CONNECTING) return;
      // A WebSocket can remain OPEN while half-open after iOS/Safari
      // suspension. With no app-level heartbeat in this slice, re-verifying
      // means reattaching with the cumulative ACK.
      startImmediate(true);
      return;
    }
    if (attempts >= cfg.maxAttempts) return;
    startImmediate(false);
  }

  function onVisibilityChange() {
    if (!documentImpl) return;
    if (documentImpl.visibilityState === "hidden") {
      wasHidden = true;
      return;
    }
    if (documentImpl.visibilityState !== "visible" || !wasHidden) return;
    wasHidden = false;
    resumeFromBackground();
  }

  if (documentImpl && documentImpl.addEventListener) {
    documentImpl.addEventListener("visibilitychange", onVisibilityChange);
  }

  openSocket();

  function sendCommand(type, text) {
    if (readOnly) return false;
    const meta = socketMeta;
    if (!meta || meta.sock.readyState !== WS_OPEN) return false;
    meta.sock.send(JSON.stringify({ v: 1, type, payload: { text } }));
    return true;
  }

  function sendHistoryBefore(cursor) {
    if (!readOnly) return false;
    const meta = socketMeta;
    if (!meta || meta.sock.readyState !== WS_OPEN) return false;
    meta.sock.send(
      JSON.stringify({
        v: 1,
        type: "history.before",
        payload: { session: readOnlySession, cursor },
      }),
    );
    return true;
  }

  return {
    sendPrompt(text) {
      return sendCommand("prompt", text);
    },
    sendSteer(text) {
      return sendCommand("steer", text);
    },
    sendHistoryBefore,
    reconnectNow,
    close() {
      closedByUs = true;
      clearReconnectTimer();
      clearStableTimer();
      attached = false;
      if (documentImpl && documentImpl.removeEventListener) {
        documentImpl.removeEventListener("visibilitychange", onVisibilityChange);
      }
      abandonSocket();
    },
  };
}
