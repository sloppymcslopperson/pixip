import TestGroup from "./vendor/braindead.js"
import { connectSession, computeBackoffDelay, DEFAULT_RECONNECT } from "/ws.js"
import { startShell } from "/shell.js"

const g = new TestGroup("Harness sample")

g.test("Test page mounts the shared test root", (asserts) => {
  asserts.is_truthy(document.querySelector("#braindead_testroot"))
})

g.test("Sample equality assertion passes", (asserts) => {
  asserts.are_equal({ harness: "braindead" }, { harness: "braindead" })
})

// Auto-reconnect tests use real DOM/braindead assertions with injectable
// sockets/timers for deterministic protocol scenarios, plus one live iframe
// integration test against the running daemon. Test bodies that touch shared
// DOM/daemon state run serially because braindead starts registered tests
// immediately.
let serialChain = Promise.resolve()
function serial(fn) {
  const run = serialChain.then(fn)
  serialChain = run.catch(() => {})
  return run
}

function makeTimers() {
  let now = 0
  let nextId = 1
  const timers = new Map()
  return {
    setTimeout(fn, ms) {
      const id = nextId++
      timers.set(id, { at: now + ms, fn })
      return id
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    advance(ms) {
      now += ms
      let guard = 0
      while (true) {
        let due = null
        for (const [id, timer] of timers) {
          if (timer.at <= now && (due === null || timer.at < due.timer.at)) {
            due = { id, timer }
          }
        }
        if (!due) break
        timers.delete(due.id)
        due.timer.fn()
        if (++guard > 1000) throw new Error("fake timer runaway")
      }
    },
    delays() {
      return [...timers.values()].map((t) => t.at - now).sort((a, b) => a - b)
    },
  }
}

function makeWebSocketClass() {
  const instances = []
  class FakeSocket {
    static OPEN = 1
    static CONNECTING = 0
    static CLOSING = 2
    static CLOSED = 3

    constructor(url) {
      this.url = url
      this.readyState = 0
      this.listeners = new Map()
      this.sent = []
      this.closedByClient = false
      instances.push(this)
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    }

    emit(type, event = {}) {
      for (const fn of this.listeners.get(type) || []) fn(event)
    }

    send(data) {
      this.sent.push(JSON.parse(data))
    }

    open() {
      this.readyState = 1
      this.emit("open")
    }

    receive(frame) {
      this.emit("message", { data: JSON.stringify(frame) })
    }

    serverClose() {
      this.readyState = 3
      this.emit("close", {})
    }

    close() {
      if (this.readyState === 3) return
      this.closedByClient = true
      this.readyState = 3
      this.emit("close", {})
    }
  }
  return { Cls: FakeSocket, instances }
}

function makeDocument(initialVisibility = "visible") {
  const listeners = new Map()
  return {
    visibilityState: initialVisibility,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || []
      const index = list.indexOf(fn)
      if (index >= 0) list.splice(index, 1)
    },
    dispatch(type) {
      for (const fn of [...(listeners.get(type) || [])]) fn({ type })
    },
  }
}

function frame(type, seq, payload = {}) {
  return {
    v: 1,
    type,
    session_id: "sess-test",
    seq,
    ts: "2026-01-01T00:00:00Z",
    payload,
  }
}

function attachAck(seq = 1) {
  return frame("attach.ack", seq, { session_id: "sess-test", state: "running" })
}

function readonlyAck(seq = 1, sessionId = "uuid-test") {
  return frame("attach.ack", seq, { session_id: sessionId, state: "readonly" })
}

function makeRoot() {
  const root = document.createElement("div")
  document.body.appendChild(root)
  return root
}

const emptySessionsFetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ sessions: [] }),
})

function startMockShell({
  timers,
  ws,
  doc = null,
  session = "",
  screen = "",
  config = {},
  connectionOptions = {},
  fetchImpl = emptySessionsFetch,
  now = () => Date.now(),
}) {
  const root = makeRoot()
  const shell = startShell({
    root,
    session,
    screen,
    windowRef: null,
    fetchImpl,
    now,
    connectionOptions: {
      WebSocketImpl: ws.Cls,
      setTimeoutImpl: timers.setTimeout,
      clearTimeoutImpl: timers.clearTimeout,
      random: () => 0.5,
      config,
      documentImpl: doc,
      url: "ws://test/ws",
      ...connectionOptions,
    },
  })
  return {
    root,
    shell,
    socket() {
      return ws.instances[ws.instances.length - 1]
    },
    cleanup() {
      shell.destroy()
      root.remove()
    },
  }
}

async function flushRender() {
  await new Promise((resolve) => requestAnimationFrame(() => resolve()))
  await new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch {
      // Predicate may inspect a not-yet-loaded iframe document.
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`timed out waiting for ${label}`)
}

const ackGroup = new TestGroup("Auto-reconnect: cumulative ACK and convergence")

ackGroup.test(
  "Mid-turn socket kill reconnects with last_seen_seq and replay continues in order without duplicates",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const h = startMockShell({ timers, ws })

      const first = ws.instances[0]
      first.open()
      asserts.are_equal(first.sent[0], {
        v: 1,
        type: "attach",
        payload: { last_seen_seq: 0 },
      })
      first.receive(attachAck())
      first.receive(frame("message.start", 1, { message_id: "m1", role: "assistant" }))
      first.receive(frame("text.delta", 2, { message_id: "m1", text: "Hello " }))
      await flushRender()
      asserts.are_equal(h.shell.state.lastSeenSeq, 2)

      // Unexpected close mid-turn (not initiated by the page).
      first.serverClose()
      await flushRender()
      asserts.are_equal(h.shell.state.connection, "reconnecting")
      asserts.are_equal(timers.delays()[0], 500)

      timers.advance(500)
      asserts.are_equal(ws.instances.length, 2)
      const second = ws.instances[1]
      second.open()
      asserts.are_equal(second.sent[0], {
        v: 1,
        type: "attach",
        payload: { last_seen_seq: 2 },
      })

      // Control frames share seq values but not the driver ACK space.
      second.receive(attachAck(1))
      second.receive(frame("text.delta", 3, { message_id: "m1", text: "world" }))
      // Duplicate replay of an already-rendered driver frame is suppressed.
      second.receive(frame("text.delta", 2, { message_id: "m1", text: "Hello " }))
      second.receive(frame("message.end", 4, { message_id: "m1" }))
      await flushRender()

      asserts.are_equal(h.shell.state.lastSeenSeq, 4)
      asserts.are_equal(h.shell.state.connection, "attached")
      asserts.are_equal(
        h.root.querySelector(".message.assistant .body").textContent.trim(),
        "Hello world",
      )
      asserts.are_equal(h.root.querySelectorAll(".message.assistant").length, 1)
      h.cleanup()
    }),
)

const backoffGroup = new TestGroup("Auto-reconnect: backoff and manual reconnect")

backoffGroup.test(
  "Backoff doubles with jitter, caps at 15s, stops after 10 failed attempts, and manual reconnect restarts",
  (asserts) =>
    serial(async () => {
      asserts.are_equal(
        computeBackoffDelay(0, { ...DEFAULT_RECONNECT, jitter: 0.2 }, () => 0),
        400,
      )
      asserts.are_equal(
        computeBackoffDelay(0, { ...DEFAULT_RECONNECT, jitter: 0.2 }, () => 1),
        600,
      )
      asserts.are_equal(
        computeBackoffDelay(20, { ...DEFAULT_RECONNECT, jitter: 0 }, () => 0.5),
        15000,
      )

      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const statuses = []
      const conn = connectSession({
        WebSocketImpl: ws.Cls,
        setTimeoutImpl: timers.setTimeout,
        clearTimeoutImpl: timers.clearTimeout,
        random: () => 0.5,
        getLastSeenSeq: () => 7,
        documentImpl: null,
        url: "ws://test/ws",
        onStatus: (status) => statuses.push(status),
      })

      const initial = ws.instances[0]
      initial.open()
      initial.receive(attachAck())
      initial.serverClose()

      const expectedDelays = [500, 1000, 2000, 4000, 8000, 15000, 15000, 15000, 15000, 15000]
      for (const expected of expectedDelays) {
        const delays = timers.delays()
        asserts.are_equal(delays.length, 1)
        asserts.are_equal(delays[0], expected)
        timers.advance(expected)
        const sock = ws.instances[ws.instances.length - 1]
        sock.serverClose()
      }

      asserts.are_equal(ws.instances.length, 11)
      asserts.are_equal(timers.delays().length, 0)
      asserts.are_equal(statuses[statuses.length - 1], "reconnect_failed")

      conn.reconnectNow()
      asserts.are_equal(ws.instances.length, 12)
      const manual = ws.instances[11]
      manual.open()
      asserts.are_equal(manual.sent[0], {
        v: 1,
        type: "attach",
        payload: { last_seen_seq: 7 },
      })
      conn.close()
    }),
)

backoffGroup.test(
  "Shell shows manual Reconnect after exhausted attempts and rapid closes keep escalating backoff",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const h = startMockShell({ timers, ws })

      const first = ws.instances[0]
      first.open()
      first.receive(attachAck())
      first.receive(frame("text.delta", 2, { message_id: "m1", text: "seen" }))
      await flushRender()

      // Rapid drop before the stability window must not reset attempts.
      first.serverClose()
      asserts.are_equal(timers.delays()[0], 500)
      timers.advance(500)
      const second = ws.instances[1]
      second.open()
      second.receive(attachAck())
      second.serverClose()
      asserts.are_equal(timers.delays()[0], 1000)

      // Let the next connection stay attached past the stability window.
      timers.advance(1000)
      const third = ws.instances[2]
      third.open()
      third.receive(attachAck())
      timers.advance(5000)
      third.serverClose()
      asserts.are_equal(timers.delays()[0], 500)

      // Drive the remaining failures to exhaustion.
      let guard = 0
      while (h.shell.state.connection !== "reconnect_failed") {
        const delays = timers.delays()
        if (delays.length === 0) throw new Error("backoff stopped unexpectedly")
        timers.advance(delays[0])
        ws.instances[ws.instances.length - 1].serverClose()
        guard++
        if (guard > 20) throw new Error("attempt limit not enforced")
      }
      await flushRender()
      const button = h.root.querySelector(".reconnect-button")
      asserts.is_truthy(button)
      asserts.are_equal(button.textContent.trim(), "Reconnect")

      const before = ws.instances.length
      button.click()
      asserts.are_equal(ws.instances.length, before + 1)
      const manual = ws.instances[ws.instances.length - 1]
      manual.open()
      asserts.are_equal(manual.sent[0], {
        v: 1,
        type: "attach",
        payload: { last_seen_seq: 2 },
      })
      h.cleanup()
    }),
)

backoffGroup.test(
  "Page-initiated close is intentional and never reconnects",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const conn = connectSession({
        WebSocketImpl: ws.Cls,
        setTimeoutImpl: timers.setTimeout,
        clearTimeoutImpl: timers.clearTimeout,
        random: () => 0.5,
        documentImpl: null,
        url: "ws://test/ws",
        config: { stableAfterMs: 50 },
      })
      const initial = ws.instances[0]
      initial.open()
      initial.receive(attachAck())
      initial.serverClose()
      asserts.are_equal(timers.delays().length, 1)

      conn.close()
      asserts.are_equal(timers.delays().length, 0)
      timers.advance(60000)
      asserts.are_equal(ws.instances.length, 1)
    }),
)

const resumeGroup = new TestGroup("Auto-reconnect: foreground resume")

resumeGroup.test(
  "visibilitychange visible reattaches with cumulative ACK and cancels suspended backoff timers",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const doc = makeDocument("visible")
      const h = startMockShell({ timers, ws, doc })

      const first = ws.instances[0]
      first.open()
      first.receive(attachAck())
      first.receive(frame("message.start", 1, { message_id: "m1", role: "assistant" }))
      first.receive(frame("text.delta", 2, { message_id: "m1", text: "one" }))
      await flushRender()
      asserts.are_equal(h.shell.state.lastSeenSeq, 2)

      // Backgrounding suspends the page; on return the socket may be dead or
      // half-open even though it still looks OPEN.
      doc.visibilityState = "hidden"
      doc.dispatch("visibilitychange")
      doc.visibilityState = "visible"
      doc.dispatch("visibilitychange")
      asserts.is_truthy(first.closedByClient)
      asserts.are_equal(ws.instances.length, 2)

      const second = ws.instances[1]
      second.open()
      asserts.are_equal(second.sent[0], {
        v: 1,
        type: "attach",
        payload: { last_seen_seq: 2 },
      })
      second.receive(attachAck())
      second.receive(frame("text.delta", 3, { message_id: "m1", text: " two" }))
      second.receive(frame("text.delta", 2, { message_id: "m1", text: "one" }))
      await flushRender()
      asserts.are_equal(
        h.root.querySelector(".message.assistant .body").textContent.trim(),
        "one two",
      )

      // A pending reconnect timer left over from background suspension is
      // replaced by an immediate cumulative-ACK reattach on resume.
      second.serverClose()
      asserts.are_equal(timers.delays().length, 1)
      doc.visibilityState = "hidden"
      doc.dispatch("visibilitychange")
      doc.visibilityState = "visible"
      doc.dispatch("visibilitychange")
      asserts.are_equal(timers.delays().length, 0)
      asserts.are_equal(ws.instances.length, 3)
      const third = ws.instances[2]
      third.open()
      asserts.are_equal(third.sent[0], {
        v: 1,
        type: "attach",
        payload: { last_seen_seq: 3 },
      })
      h.cleanup()
    }),
)

const truncatedGroup = new TestGroup("Auto-reconnect: replay truncated")

truncatedGroup.test(
  "replay.truncated warns and offers full reload, which reattaches from journal head",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const h = startMockShell({ timers, ws })

      const first = ws.instances[0]
      first.open()
      first.receive(attachAck())
      first.receive(frame("message.start", 1, { message_id: "m1", role: "assistant" }))
      first.receive(frame("text.delta", 2, { message_id: "m1", text: "old history" }))
      await flushRender()

      first.receive(frame("replay.truncated", 2, { oldest_seq: 50 }))
      await flushRender()
      asserts.is_truthy(h.shell.state.replayTruncated)
      asserts.is_truthy(h.root.textContent.includes("seq 50"))
      const button = h.root.querySelector(".full-reload-button")
      asserts.is_truthy(button)
      asserts.are_equal(button.textContent.trim(), "Reload full history")
      // Must not silently resync or clear state on its own.
      asserts.are_equal(ws.instances.length, 1)
      asserts.is_truthy(h.root.textContent.includes("old history"))

      button.click()
      asserts.is_truthy(first.closedByClient)
      asserts.are_equal(ws.instances.length, 2)
      const fresh = ws.instances[1]
      fresh.open()
      asserts.are_equal(fresh.sent[0], {
        v: 1,
        type: "attach",
        payload: { last_seen_seq: 0 },
      })
      fresh.receive(attachAck())
      fresh.receive(frame("message.start", 50, { message_id: "m50", role: "assistant" }))
      fresh.receive(frame("text.delta", 51, { message_id: "m50", text: "fresh history" }))
      await flushRender()

      asserts.is_falsy(h.shell.state.replayTruncated)
      asserts.are_equal(h.shell.state.lastSeenSeq, 51)
      asserts.is_falsy(h.root.querySelector(".full-reload-button"))
      asserts.is_falsy(h.root.textContent.includes("old history"))
      asserts.are_equal(
        h.root.querySelector(".message.assistant .body").textContent.trim(),
        "fresh history",
      )
      h.cleanup()
    }),
)

const integrationGroup = new TestGroup("Auto-reconnect: live shell integration")

integrationGroup.test(
  "Server-side socket kill reconnects the live shell, converges the stream in order, and live continues",
  (asserts) =>
    serial(async () => {
      const iframe = document.createElement("iframe")
      // Keep the live frame inside the viewport so mobile browsers do not
      // defer loading an offscreen iframe while the test page is long.
      iframe.style.position = "fixed"
      iframe.style.top = "0"
      iframe.style.left = "0"
      iframe.style.width = "390px"
      iframe.style.height = "844px"
      iframe.style.opacity = "0"
      iframe.style.pointerEvents = "none"
      iframe.style.zIndex = "-1"
      iframe.loading = "eager"
      const loaded = new Promise((resolve) => iframe.addEventListener("load", resolve, { once: true }))
      iframe.src = "/"
      document.body.appendChild(iframe)
      await loaded
      const doc = () => iframe.contentDocument
      const submit = (text) => {
        const input = doc().querySelector(".composer input")
        input.value = text
        const form = doc().querySelector(".composer")
        form.dispatchEvent(new iframe.contentWindow.Event("submit", { bubbles: true, cancelable: true }))
      }

      const timeoutMs = 10000
      const completeCount = () => {
        const text = doc().querySelector(".stream").textContent
        return (text.match(/Dummy turn complete\./g) || []).length
      }
      const waitForStableStream = async (label) => {
        const deadline = performance.now() + timeoutMs
        let previous = doc().querySelector(".stream").textContent
        let stableSince = performance.now()
        while (performance.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 25))
          const current = doc().querySelector(".stream").textContent
          if (current !== previous) {
            previous = current
            stableSince = performance.now()
            continue
          }
          if (performance.now() - stableSince >= 100) return
        }
        throw new Error(`timed out waiting for ${label} to settle`)
      }
      const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const firstPrompt = `reconnect-integration-1-${runId}`
      const secondPrompt = `reconnect-integration-2-${runId}`

      try {
        await waitFor(() => doc().querySelector(".connection-attached"), timeoutMs, "initial attach")
        await waitForStableStream("initial replay")
        const completesBeforeFirst = completeCount()

        submit(firstPrompt)
        await waitFor(
          () => doc().querySelector(".stream").textContent.includes(`You said: ${firstPrompt}`),
          timeoutMs,
          "first turn response",
        )
        await waitFor(
          () => completeCount() > completesBeforeFirst,
          timeoutMs,
          "first turn completion",
        )
        const before = [...doc().querySelectorAll(".stream > *")].map((el) => el.textContent)

        const response = await fetch("/tests/kill-ws", { method: "POST" })
        asserts.are_equal(response.status, 204)

        let leftAttached = false
        await waitFor(() => {
          const el = doc().querySelector(".connection")
          const cls = el ? el.className : ""
          if (!cls.includes("connection-attached")) leftAttached = true
          return leftAttached && cls.includes("connection-attached")
        }, timeoutMs, "automatic reconnect and re-attach")
        asserts.is_truthy(leftAttached)
        await waitForStableStream("reconnect replay")

        await waitFor(
          () => doc().querySelector(".stream").textContent.includes(`You said: ${firstPrompt}`),
          timeoutMs,
          "replayed stream content",
        )
        const after = [...doc().querySelectorAll(".stream > *")].map((el) => el.textContent)
        asserts.are_equal(after, before)

        const completesBeforeSecond = completeCount()
        submit(secondPrompt)
        await waitFor(
          () => doc().querySelector(".stream").textContent.includes(`You said: ${secondPrompt}`),
          timeoutMs,
          "second turn response",
        )
        await waitFor(
          () => completeCount() > completesBeforeSecond,
          timeoutMs,
          "second turn completion",
        )
        const text = doc().querySelector(".stream").textContent
        asserts.is_truthy(text.indexOf(firstPrompt) < text.indexOf(secondPrompt))
        asserts.is_truthy(text.includes("Dummy turn complete."))
      } finally {
        iframe.remove()
      }
    }),
)

const modelGroup = new TestGroup("Shell state: model and thinking")

modelGroup.test(
  "model.change and thinking.change update the status line to the latest model and thinking level",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const h = startMockShell({ timers, ws })

      const sock = ws.instances[0]
      sock.open()
      sock.receive(attachAck())
      sock.receive(frame("session.ready", 1, { driver: "pi", capabilities: ["prompt", "steer"] }))
      sock.receive(
        frame("model.change", 2, { provider: "pixip-scripted", model: "scripted-1", label: "Scripted 1" }),
      )
      await flushRender()

      let status = h.root.querySelector(".status-bar")
      asserts.is_truthy(status.textContent.includes("pixip-scripted/scripted-1"))
      asserts.is_falsy(status.textContent.includes("thinking:"))

      sock.receive(frame("thinking.change", 3, { level: "high" }))
      await flushRender()
      status = h.root.querySelector(".status-bar")
      asserts.is_truthy(status.textContent.includes("pixip-scripted/scripted-1"))
      asserts.is_truthy(status.textContent.includes("thinking: high"))

      sock.receive(frame("model.change", 4, { provider: "other", model: "model-2" }))
      sock.receive(frame("thinking.change", 5, { level: "low" }))
      await flushRender()
      status = h.root.querySelector(".status-bar")
      asserts.is_truthy(status.textContent.includes("other/model-2"))
      asserts.is_falsy(status.textContent.includes("pixip-scripted/scripted-1"))
      asserts.is_truthy(status.textContent.includes("thinking: low"))
      h.cleanup()
    }),
)

const capabilityGroup = new TestGroup("Shell capabilities: steering")

capabilityGroup.test(
  "Driver advertising steer turns mid-turn composer input into a wire steer and renders the turn",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const h = startMockShell({ timers, ws })

      const sock = ws.instances[0]
      sock.open()
      sock.receive(attachAck())
      sock.receive(
        frame("session.ready", 1, {
          driver: "dummy",
          capabilities: ["prompt", "stream", "steer"],
        }),
      )
      sock.receive(frame("agent.start", 2, { turn_id: "turn-1" }))
      await flushRender()

      const form = h.root.querySelector(".composer")
      const input = h.root.querySelector(".composer input")
      const button = h.root.querySelector(".composer button")
      asserts.is_falsy(input.disabled)
      asserts.is_falsy(input.readOnly)
      asserts.is_falsy(button.disabled)
      asserts.is_truthy(input.placeholder.toLowerCase().includes("steer"))

      input.value = "change course"
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
      await flushRender()

      asserts.are_equal(sock.sent[sock.sent.length - 1], {
        v: 1,
        type: "steer",
        payload: { text: "change course" },
      })
      asserts.are_equal(input.value, "")

      sock.receive(frame("message.start", 3, { message_id: "u-2", role: "user" }))
      sock.receive(frame("text.delta", 4, { message_id: "u-2", text: "change course" }))
      sock.receive(frame("message.end", 5, { message_id: "u-2" }))
      sock.receive(frame("message.start", 6, { message_id: "a-1", role: "assistant" }))
      sock.receive(frame("text.delta", 7, { message_id: "a-1", text: "Steered response" }))
      sock.receive(frame("message.end", 8, { message_id: "a-1" }))
      sock.receive(frame("agent.end", 9, { reason: "completed" }))
      await flushRender()

      asserts.is_truthy(h.root.querySelector(".stream").textContent.includes("change course"))
      asserts.is_truthy(h.root.querySelector(".stream").textContent.includes("Steered response"))
      h.cleanup()
    }),
)

capabilityGroup.test(
  "Driver omitting steer disables mid-turn send without sending a prompt, then prompts normally between turns",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const h = startMockShell({ timers, ws })

      const sock = ws.instances[0]
      sock.open()
      sock.receive(attachAck())
      sock.receive(
        frame("session.ready", 1, {
          driver: "dummy",
          capabilities: ["prompt", "stream"],
        }),
      )
      sock.receive(frame("agent.start", 2, { turn_id: "turn-1" }))
      await flushRender()

      const form = h.root.querySelector(".composer")
      const input = h.root.querySelector(".composer input")
      const button = h.root.querySelector(".composer button")
      asserts.is_falsy(input.disabled)
      asserts.is_falsy(input.readOnly)
      asserts.is_truthy(button.disabled)
      asserts.is_truthy(input.placeholder.toLowerCase().includes("turn"))

      input.value = "blocked mid-turn"
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
      await flushRender()
      asserts.are_equal(sock.sent.length, 1)
      asserts.are_equal(sock.sent[0].type, "attach")
      asserts.is_falsy(sock.sent.some((cmd) => cmd.type === "prompt" || cmd.type === "steer"))
      asserts.are_equal(input.value, "blocked mid-turn")

      sock.receive(frame("agent.end", 3, { reason: "completed" }))
      await flushRender()
      asserts.is_falsy(button.disabled)
      asserts.are_equal(input.placeholder, "Prompt…")

      input.value = "after turn"
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
      await flushRender()
      asserts.are_equal(sock.sent[sock.sent.length - 1], {
        v: 1,
        type: "prompt",
        payload: { text: "after turn" },
      })
      asserts.are_equal(input.value, "")

      sock.receive(frame("message.start", 4, { message_id: "u-2", role: "user" }))
      sock.receive(frame("text.delta", 5, { message_id: "u-2", text: "after turn" }))
      sock.receive(frame("message.end", 6, { message_id: "u-2" }))
      sock.receive(frame("message.start", 7, { message_id: "a-2", role: "assistant" }))
      sock.receive(frame("text.delta", 8, { message_id: "a-2", text: "You said: after turn" }))
      sock.receive(frame("message.end", 9, { message_id: "a-2" }))
      sock.receive(frame("agent.end", 10, { reason: "completed" }))
      await flushRender()
      asserts.is_truthy(h.root.querySelector(".stream").textContent.includes("You said: after turn"))
      h.cleanup()
    }),
)

const readonlyGroup = new TestGroup("Read-only session attach")

readonlyGroup.test(
  "?session opens read-only, hides composer, surfaces warnings, and prepends older windows",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const h = startMockShell({ timers, ws, session: "session.jsonl" })

      const sock = ws.instances[0]
      sock.open()
      asserts.are_equal(sock.sent[0], {
        v: 1,
        type: "attach",
        payload: { session: "session.jsonl" },
      })
      sock.receive(readonlyAck())
      sock.receive(frame("message.start", 1, { message_id: "u-2", role: "user" }))
      sock.receive(frame("text.delta", 2, { message_id: "u-2", text: "newer" }))
      sock.receive(frame("message.end", 3, { message_id: "u-2" }))
      sock.receive(frame("history.window", 4, { cursor: 2, has_more: true, warnings: ["ignored corrupt trailing line"] }))
      await flushRender()

      asserts.is_truthy(h.shell.state.readOnly)
      asserts.are_equal(h.shell.state.sessionId, "uuid-test")
      asserts.are_equal(h.shell.state.sessionState, "readonly")
      asserts.is_falsy(h.root.querySelector(".composer"))
      asserts.is_truthy(h.root.querySelector(".stream").textContent.includes("newer"))
      asserts.is_truthy(h.root.textContent.includes("ignored corrupt trailing line"))
      const button = h.root.querySelector(".load-older-button")
      asserts.is_truthy(button)
      asserts.are_equal(button.textContent.trim(), "Load older")

      button.click()
      asserts.are_equal(sock.sent[sock.sent.length - 1], {
        v: 1,
        type: "history.before",
        payload: { session: "session.jsonl", cursor: 2 },
      })

      sock.receive(frame("message.start", 1, { message_id: "u-1", role: "user" }))
      sock.receive(frame("text.delta", 2, { message_id: "u-1", text: "older" }))
      sock.receive(frame("message.end", 3, { message_id: "u-1" }))
      sock.receive(frame("history.window", 5, { cursor: 0, has_more: false }))
      await flushRender()

      const streamText = h.root.querySelector(".stream").textContent
      asserts.is_truthy(streamText.indexOf("older") < streamText.indexOf("newer"))
      asserts.is_falsy(h.root.querySelector(".load-older-button"))
      h.cleanup()
    }),
)

readonlyGroup.test(
  "Read-only reconnect repaints fresh newest window without duplicated text",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const h = startMockShell({ timers, ws, session: "session.jsonl" })

      const first = ws.instances[0]
      first.open()
      first.receive(readonlyAck())
      first.receive(frame("message.start", 1, { message_id: "u-old", role: "user" }))
      first.receive(frame("text.delta", 2, { message_id: "u-old", text: "stale text" }))
      first.receive(frame("message.end", 3, { message_id: "u-old" }))
      first.receive(frame("history.window", 4, { cursor: 0, has_more: false }))
      await flushRender()
      asserts.is_truthy(h.root.textContent.includes("stale text"))

      first.serverClose()
      asserts.are_equal(timers.delays()[0], 500)
      timers.advance(500)
      const second = ws.instances[1]
      second.open()
      asserts.are_equal(second.sent[0], {
        v: 1,
        type: "attach",
        payload: { session: "session.jsonl" },
      })
      second.receive(readonlyAck())
      second.receive(frame("message.start", 1, { message_id: "u-new", role: "user" }))
      second.receive(frame("text.delta", 2, { message_id: "u-new", text: "fresh text" }))
      second.receive(frame("message.end", 3, { message_id: "u-new" }))
      second.receive(frame("history.window", 4, { cursor: 0, has_more: false }))
      await flushRender()

      const streamText = h.root.querySelector(".stream").textContent
      asserts.is_truthy(streamText.includes("fresh text"))
      asserts.is_falsy(streamText.includes("stale text"))
      asserts.are_equal(h.root.querySelectorAll(".message.user").length, 1)
      h.cleanup()
    }),
)

readonlyGroup.test(
  "Rejected read-only attach shows terminal error notice and stops retrying",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const h = startMockShell({ timers, ws, session: "missing.jsonl" })

      const sock = ws.instances[0]
      sock.open()
      sock.receive(
        frame("command.rejected", 1, { reason: "cannot read session \"missing.jsonl\": no such file" }),
      )
      sock.serverClose()
      await flushRender()

      asserts.are_equal(h.shell.state.connection, "error")
      asserts.is_truthy(h.root.textContent.includes("cannot read session"))
      asserts.are_equal(timers.delays().length, 0)
      timers.advance(60000)
      asserts.are_equal(ws.instances.length, 1)
      h.cleanup()
    }),
)

const sessionListGroup = new TestGroup("Session list")

sessionListGroup.test(
  "URL-driven active-screen attribute plus CSS shows exactly one screen and links connect them",
  (asserts) =>
    serial(async () => {
      const styleLink = document.createElement("link")
      styleLink.rel = "stylesheet"
      styleLink.href = "/app.css"
      const styleLoaded = new Promise((resolve) => {
        styleLink.addEventListener("load", resolve, { once: true })
        styleLink.addEventListener("error", resolve, { once: true })
      })
      document.head.appendChild(styleLink)
      await styleLoaded
      try {
        const timers = makeTimers()
        const ws = makeWebSocketClass()
        const h = startMockShell({ timers, ws })
        const liveSessionScreen = h.root.querySelector(".session-screen")
        const liveSessionsScreen = h.root.querySelector(".sessions-screen")
        asserts.is_truthy(liveSessionScreen)
        asserts.is_truthy(liveSessionsScreen)
        asserts.are_equal(
          h.root.querySelector(".shell").getAttribute("data-active-screen"),
          "session",
        )
        asserts.are_equal(getComputedStyle(liveSessionScreen).display === "none", false)
        asserts.are_equal(getComputedStyle(liveSessionsScreen).display, "none")
        asserts.are_equal(
          h.root.querySelector(".nav-sessions-link").getAttribute("href"),
          "/?screen=sessions",
        )
        const liveSock = ws.instances[0]
        liveSock.open()
        asserts.are_equal(liveSock.sent[0], {
          v: 1,
          type: "attach",
          payload: { last_seen_seq: 0 },
        })
        h.cleanup()

        const ws2 = makeWebSocketClass()
        const h2 = startMockShell({ timers, ws: ws2, screen: "sessions" })
        const sessionsScreen = h2.root.querySelector(".session-screen")
        const listScreen = h2.root.querySelector(".sessions-screen")
        asserts.are_equal(
          h2.root.querySelector(".shell").getAttribute("data-active-screen"),
          "sessions",
        )
        asserts.are_equal(getComputedStyle(sessionsScreen).display, "none")
        asserts.are_equal(getComputedStyle(listScreen).display === "none", false)
        asserts.are_equal(h2.root.querySelector(".nav-live-link").getAttribute("href"), "/")
        h2.cleanup()

        const ws3 = makeWebSocketClass()
        const h3 = startMockShell({ timers, ws: ws3, session: "new.jsonl" })
        const readonlyScreen = h3.root.querySelector(".session-screen")
        const readonlyListScreen = h3.root.querySelector(".sessions-screen")
        asserts.are_equal(
          h3.root.querySelector(".shell").getAttribute("data-active-screen"),
          "session",
        )
        asserts.are_equal(getComputedStyle(readonlyScreen).display === "none", false)
        asserts.are_equal(getComputedStyle(readonlyListScreen).display, "none")
        const readonlySock = ws3.instances[0]
        readonlySock.open()
        asserts.are_equal(readonlySock.sent[0], {
          v: 1,
          type: "attach",
          payload: { session: "new.jsonl" },
        })
        h3.cleanup()
      } finally {
        styleLink.remove()
      }
    }),
)

sessionListGroup.test(
  "Sessions list paints newest-first labels and relative time, repaints on refetch, and opens read-only history",
  (asserts) =>
    serial(async () => {
      const timers = makeTimers()
      const ws = makeWebSocketClass()
      const fixedNow = Date.parse("2026-01-02T12:00:00Z")
      let payload = {
        sessions: [
          {
            session: "new.jsonl",
            id: "uuid-new",
            label: "Newest title",
            mtime: "2026-01-02T11:55:00Z",
            size: 123,
          },
          {
            session: "old.jsonl",
            id: "uuid-old",
            label: "",
            mtime: "2026-01-02T10:00:00Z",
            size: 45,
          },
          {
            session: "live.jsonl",
            id: "uuid-live",
            label: "Live now",
            mtime: "2026-01-02T11:58:00Z",
            size: 99,
            live: true,
          },
        ],
      }
      const fetchImpl = async () => ({
        ok: true,
        status: 200,
        json: async () => payload,
      })
      const h = startMockShell({
        timers,
        ws,
        screen: "sessions",
        fetchImpl,
        now: () => fixedNow,
      })
      await h.shell.refreshSessions()
      await flushRender()
      asserts.are_equal(
        h.root.querySelector(".shell").getAttribute("data-active-screen"),
        "sessions",
      )
      asserts.is_truthy(h.root.querySelector(".session-screen"))
      asserts.is_truthy(h.root.querySelector(".sessions-screen"))

      const rows = [...h.root.querySelectorAll(".session-list .session-row")]
      asserts.are_equal(rows.length, 3)
      asserts.are_equal(rows[0].querySelector(".session-link").textContent.trim(), "Newest title")
      asserts.is_truthy(rows[0].textContent.includes("5m ago"))
      asserts.are_equal(
        rows[0].querySelector(".session-link").getAttribute("href"),
        "/?session=new.jsonl",
      )
      asserts.are_equal(rows[1].querySelector(".session-link").textContent.trim(), "uuid-old")
      asserts.is_truthy(rows[1].textContent.includes("2h ago"))
      asserts.are_equal(
        rows[1].querySelector(".session-link").getAttribute("href"),
        "/?session=old.jsonl",
      )
      asserts.are_equal(
        rows[2].querySelector(".session-link").getAttribute("href"),
        "/",
      )
      asserts.is_truthy(
        rows[2].querySelector(".session-link").classList.contains("session-live"),
      )
      asserts.is_truthy(rows[2].textContent.includes("live"))

      payload = {
        sessions: [
          {
            session: "only.jsonl",
            id: "uuid-only",
            label: "Refetched",
            mtime: "2026-01-02T11:00:00Z",
            size: 9,
          },
        ],
      }
      await h.shell.refreshSessions()
      await flushRender()
      const updatedRows = [...h.root.querySelectorAll(".session-list .session-row")]
      asserts.are_equal(updatedRows.length, 1)
      asserts.is_truthy(updatedRows[0].textContent.includes("Refetched"))
      h.cleanup()

      const ws2 = makeWebSocketClass()
      const h2 = startMockShell({ timers, ws: ws2, session: "new.jsonl", fetchImpl })
      const sock = ws2.instances[0]
      sock.open()
      asserts.are_equal(sock.sent[0], {
        v: 1,
        type: "attach",
        payload: { session: "new.jsonl" },
      })
      sock.receive(readonlyAck(1, "uuid-new"))
      sock.receive(frame("message.start", 1, { message_id: "u-1", role: "user" }))
      sock.receive(frame("text.delta", 2, { message_id: "u-1", text: "history before live" }))
      sock.receive(frame("message.end", 3, { message_id: "u-1" }))
      sock.receive(frame("history.window", 4, { cursor: 0, has_more: false }))
      await flushRender()

      asserts.is_truthy(h2.shell.state.readOnly)
      asserts.are_equal(
        h2.root.querySelector(".shell").getAttribute("data-active-screen"),
        "session",
      )
      asserts.is_truthy(h2.root.querySelector(".stream").textContent.includes("history before live"))
      asserts.is_falsy(h2.root.querySelector(".composer"))
      h2.cleanup()
    }),
)
