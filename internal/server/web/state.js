// Client-side session state. Normalized protocol frames are reduced in arrival
// order into an append-only stream model; the renderer reads this state and
// never sends anything back except through the ws module.

// Capabilities reported in session.ready are mapped to shell affordances.
// Only capabilities with a corresponding affordance affect the UI; unknown
// capabilities are ignored and the map is extended per feature slice.
const CAPABILITY_AFFORDANCES = {
  steer: "mid-turn-steer",
};

export function affordancesForCapabilities(capabilities) {
  const affordances = new Set();
  if (!Array.isArray(capabilities)) return affordances;
  for (const capability of capabilities) {
    const affordance = CAPABILITY_AFFORDANCES[capability];
    if (affordance) affordances.add(affordance);
  }
  return affordances;
}

export function createState() {
  return {
    connection: "connecting",
    connectionDetail: "",
    sessionId: "",
    sessionState: "",
    driver: "",
    capabilities: [],
    affordances: new Set(),
    agentBusy: false,
    model: null,
    thinking: "",
    items: [],
    byKey: new Map(),
    roles: new Map(),
    nextNotice: 1,
    // Highest driver-space seq reduced into this state; sent on resubscribe as
    // the cumulative ACK. Hub control-plane frames use a separate seq space.
    lastSeenSeq: 0,
    replayTruncated: false,
    readOnly: false,
    historyCursor: 0,
    historyHasMore: false,
    prepending: false,
    prependIndex: 0,
    screen: "session",
    sessions: [],
    sessionsLoaded: false,
    sessionsError: "",
  };
}

// Hub control-plane frame types. Their seq belongs to the hub's own control
// sequence space and must never advance the driver cumulative ACK.
const CONTROL_TYPES = new Set([
  "session.started",
  "session.stopped",
  "session.error",
  "attach.ack",
  "command.rejected",
  "subscriber.overflow",
  "replay.truncated",
  "history.window",
]);

export function resetState(state) {
  state.connection = "connecting";
  state.connectionDetail = "";
  state.sessionId = "";
  state.sessionState = "";
  state.driver = "";
  state.capabilities = [];
  state.affordances = new Set();
  state.agentBusy = false;
  state.model = null;
  state.thinking = "";
  state.items = [];
  state.byKey = new Map();
  state.roles = new Map();
  state.nextNotice = 1;
  state.lastSeenSeq = 0;
  state.replayTruncated = false;
  state.readOnly = false;
  state.historyCursor = 0;
  state.historyHasMore = false;
  state.prepending = false;
  state.prependIndex = 0;
  return state;
}

export function setConnection(state, status, detail = "") {
  state.connection = status;
  state.connectionDetail = detail;
}

function insertItem(state, item) {
  if (state.prepending) {
    const index = Math.min(state.prependIndex, state.items.length);
    state.items.splice(index, 0, item);
    state.prependIndex = index + 1;
  } else {
    state.items.push(item);
  }
  state.byKey.set(item.key, item);
  return item;
}

function addNotice(state, noticeKind, text) {
  const key = `notice:${state.nextNotice}`;
  state.nextNotice += 1;
  insertItem(state, { kind: "notice", key, noticeKind, text });
}

function appendItem(state, key, item) {
  item.key = key;
  return insertItem(state, item);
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

  // Driver frames carry the cumulative-ACK sequence space. Drop duplicates
  // (seq already seen or below the ACK) so replay cannot double-render frames
  // that were already applied before a reconnect.
  if (!CONTROL_TYPES.has(frame.type) && !state.readOnly && typeof frame.seq === "number") {
    if (frame.seq <= state.lastSeenSeq) return;
    state.lastSeenSeq = frame.seq;
  }

  switch (frame.type) {
    case "attach.ack": {
      const readonly = payload.state === "readonly";
      if (readonly || state.readOnly) resetState(state);
      state.readOnly = readonly;
      state.sessionId = payload.session_id || "";
      state.sessionState = payload.state || "";
      setConnection(state, "attached");
      return;
    }
    case "session.started": {
      state.sessionState = payload.state || "running";
      return;
    }
    case "session.ready": {
      state.driver = payload.driver || "";
      state.capabilities = Array.isArray(payload.capabilities)
        ? payload.capabilities.filter((capability) => typeof capability === "string")
        : [];
      state.affordances = affordancesForCapabilities(state.capabilities);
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
    case "model.change": {
      state.model = {
        provider: payload.provider || "",
        model: payload.model || "",
        label: payload.label || "",
      };
      return;
    }
    case "thinking.change": {
      state.thinking = payload.level || "";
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
      if (state.readOnly) {
        state.prepending = false;
        state.prependIndex = 0;
      }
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
      state.replayTruncated = true;
      addNotice(
        state,
        "notice",
        `Earlier history is unavailable; replay starts at seq ${payload.oldest_seq ?? "?"}.`,
      );
      return;
    }
    case "history.window": {
      state.prepending = false;
      state.prependIndex = 0;
      state.historyCursor = typeof payload.cursor === "number" ? payload.cursor : 0;
      state.historyHasMore = Boolean(payload.has_more);
      if (Array.isArray(payload.warnings)) {
        for (const warning of payload.warnings) {
          if (typeof warning === "string" && warning !== "") {
            addNotice(state, "notice", `History warning: ${warning}`);
          }
        }
      }
      return;
    }
    default:
      // Unknown normalized events stay ignored by this minimal shell; the
      // protocol preserves them for richer clients.
      return;
  }
}
