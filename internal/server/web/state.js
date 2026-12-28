// Client-side session state. Normalized protocol frames are reduced in arrival
// order into an append-only stream model; the renderer reads this state and
// never sends anything back except through the ws module.

export function createState() {
  return {
    connection: "connecting",
    connectionDetail: "",
    sessionId: "",
    sessionState: "",
    agentBusy: false,
    items: [],
    byKey: new Map(),
    roles: new Map(),
    nextNotice: 1,
  };
}

export function setConnection(state, status, detail = "") {
  state.connection = status;
  state.connectionDetail = detail;
}

function addNotice(state, noticeKind, text) {
  const key = `notice:${state.nextNotice}`;
  state.nextNotice += 1;
  state.items.push({ kind: "notice", key, noticeKind, text });
  state.byKey.set(key, state.items[state.items.length - 1]);
}

function appendItem(state, key, item) {
  item.key = key;
  state.items.push(item);
  state.byKey.set(key, item);
  return item;
}

function getOrCreate(state, key, make) {
  let item = state.byKey.get(key);
  if (!item) item = appendItem(state, key, make());
  return item;
}

function stringify(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toolArgsFromFrame(frame) {
  const ext = frame.extension;
  if (!ext || typeof ext !== "object") return "";
  const value = ext.args ?? ext.arguments ?? ext.input;
  return value === undefined ? "" : stringify(value);
}

function toolResultFromFrame(frame, payload) {
  if (payload.summary) return payload.summary;
  const ext = frame.extension;
  if (ext && typeof ext === "object" && ext.result !== undefined) {
    return stringify(ext.result);
  }
  return "";
}

export function reduceFrame(state, frame) {
  if (!frame || typeof frame !== "object") return;
  const payload = frame.payload && typeof frame.payload === "object" ? frame.payload : {};

  switch (frame.type) {
    case "attach.ack": {
      state.sessionId = payload.session_id || "";
      state.sessionState = payload.state || "";
      setConnection(state, "attached");
      return;
    }
    case "session.started": {
      state.sessionState = payload.state || "running";
      return;
    }
    case "session.stopped": {
      state.sessionState = payload.state || "stopped";
      const reason = payload.reason ? `: ${payload.reason}` : "";
      addNotice(state, "notice", `Session stopped${reason}`);
      return;
    }
    case "session.error": {
      state.sessionState = "error";
      addNotice(state, "error", `Session error: ${payload.message || "unknown error"}`);
      return;
    }
    case "agent.start": {
      state.agentBusy = true;
      return;
    }
    case "agent.end": {
      state.agentBusy = false;
      return;
    }
    case "message.start": {
      const id = payload.message_id || "";
      state.roles.set(id, payload.role || "assistant");
      return;
    }
    case "text.delta": {
      const id = payload.message_id || "";
      const key = `message:${id}`;
      const role = state.roles.get(id) || "assistant";
      const message = getOrCreate(state, key, () => ({
        kind: "message",
        id,
        role,
        text: "",
        complete: false,
      }));
      message.text += payload.text || "";
      return;
    }
    case "message.end": {
      const id = payload.message_id || "";
      const message = state.byKey.get(`message:${id}`);
      if (message) message.complete = true;
      state.roles.delete(id);
      return;
    }
    case "thought.delta": {
      const id = payload.message_id || "anonymous";
      const key = `thought:${id}`;
      const thought = getOrCreate(state, key, () => ({ kind: "thought", id, text: "" }));
      thought.text += payload.text || "";
      return;
    }
    case "tool.start": {
      const callId = payload.call_id || `anon-${state.nextNotice}`;
      const key = `tool:${callId}`;
      const tool = getOrCreate(state, key, () => ({
        kind: "tool",
        id: callId,
        name: "tool",
        title: "",
        status: "",
        summary: "",
        args: "",
        result: "",
      }));
      tool.name = payload.name || tool.name;
      tool.title = payload.title || "";
      const args = toolArgsFromFrame(frame);
      if (args) tool.args = args;
      return;
    }
    case "tool.end": {
      const callId = payload.call_id || "anonymous";
      const key = `tool:${callId}`;
      const tool = getOrCreate(state, key, () => ({
        kind: "tool",
        id: callId,
        name: "tool",
        title: "",
        status: "",
        summary: "",
        args: "",
        result: "",
      }));
      tool.status = payload.status || "";
      tool.summary = payload.summary || "";
      const result = toolResultFromFrame(frame, payload);
      if (result) tool.result = result;
      return;
    }
    case "error": {
      addNotice(state, "error", payload.message || "Error");
      return;
    }
    case "command.rejected": {
      addNotice(state, "error", `Command rejected: ${payload.reason || "rejected"}`);
      return;
    }
    case "subscriber.overflow": {
      addNotice(
        state,
        "error",
        `Stream interrupted: ${payload.reason || "subscriber overflow"}. Reload to resync.`,
      );
      return;
    }
    case "replay.truncated": {
      addNotice(
        state,
        "notice",
        `Earlier history is unavailable; replay starts at seq ${payload.oldest_seq ?? "?"}.`,
      );
      return;
    }
    default:
      // Unknown normalized events stay ignored by this minimal shell; the
      // protocol preserves them for richer clients.
      return;
  }
}
