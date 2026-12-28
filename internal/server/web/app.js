import { html, render } from '/vendor/lit-html.js';

const root = document.getElementById('app');
const state = {
  status: 'connecting',
  sessionId: '',
  sessionState: '',
  frames: [],
};

let socket;

function connectionURL() {
  const url = new URL('/ws', window.location.href);
  url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return url;
}

function sendPrompt(text) {
  if (!socket || socket.readyState !== WebSocket.OPEN || text.trim() === '') {
    return;
  }
  socket.send(JSON.stringify({ v: 1, type: 'prompt', payload: { text } }));
}

function handleMessage(event) {
  const text = typeof event.data === 'string' ? event.data : '[binary frame]';
  let frame = null;
  try {
    frame = JSON.parse(text);
  } catch {
    frame = null;
  }
  if (frame && frame.type === 'attach.ack' && frame.payload) {
    state.sessionId = frame.payload.session_id || '';
    state.sessionState = frame.payload.state || '';
    state.status = 'attached';
  }
  if (frame && (frame.type === 'session.started' || frame.type === 'session.stopped')) {
    if (frame.payload && frame.payload.state) {
      state.sessionState = frame.payload.state;
    }
  }
  if (frame && frame.type === 'session.error' && frame.payload && frame.payload.message) {
    state.sessionState = 'error: ' + frame.payload.message;
  }
  state.frames = [...state.frames, text];
  update();
}

function view() {
  return html`
    <header>
      <span class="status">${state.status}</span>
      <span>session: ${state.sessionId || '—'}</span>
      <span>state: ${state.sessionState || '—'}</span>
    </header>
    <main class="stream">
      ${state.frames.map((line) => html`<div class="frame">${line}</div>`)}
    </main>
    <form
      class="composer"
      @submit=${(event) => {
        event.preventDefault();
        const input = event.currentTarget.querySelector('input');
        sendPrompt(input.value);
        input.value = '';
      }}
    >
      <input type="text" placeholder="Prompt" autocomplete="off" />
      <button type="submit">Send</button>
    </form>
  `;
}

function update() {
  render(view(), root);
}

function connect() {
  update();
  socket = new WebSocket(connectionURL());
  socket.addEventListener('open', () => {
    state.status = 'attached';
    socket.send(JSON.stringify({ v: 1, type: 'attach', payload: { last_seen_seq: 0 } }));
    update();
  });
  socket.addEventListener('message', handleMessage);
  socket.addEventListener('close', () => {
    state.status = 'closed';
    update();
  });
  socket.addEventListener('error', () => {
    state.status = 'error';
    update();
  });
}

connect();
