// WebSocket connection and attach handshake for the single live session.

export function websocketURL() {
  const url = new URL("/ws", window.location.href);
  url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return url;
}

export function connectSession({ onFrame, onStatus }) {
  let closedByUs = false;
  const socket = new WebSocket(websocketURL());

  socket.addEventListener("open", () => {
    onStatus("attaching");
    socket.send(JSON.stringify({ v: 1, type: "attach", payload: { last_seen_seq: 0 } }));
  });

  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") return;
    let frame;
    try {
      frame = JSON.parse(event.data);
    } catch {
      return;
    }
    onFrame(frame);
  });

  socket.addEventListener("close", () => {
    if (!closedByUs) onStatus("disconnected");
  });

  socket.addEventListener("error", () => {
    onStatus("error");
  });

  return {
    sendPrompt(text) {
      if (socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify({ v: 1, type: "prompt", payload: { text } }));
      return true;
    },
    close() {
      closedByUs = true;
      socket.close();
    },
  };
}
