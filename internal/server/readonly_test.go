package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/sloppymcslopperson/pixip/internal/hub"
	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

type wsHistorySource struct {
	mu      sync.Mutex
	meta    hub.SessionMeta
	metaErr error
	pages   map[int64]hub.HistoryPage
	pageErr error
	calls   []wsHistoryCall
}

type wsHistoryCall struct {
	path      string
	sessionID string
	before    int64
}

func (s *wsHistorySource) ReadSessionMeta(_ context.Context, _ string) (hub.SessionMeta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.metaErr != nil {
		return hub.SessionMeta{}, s.metaErr
	}
	return s.meta, nil
}

func (s *wsHistorySource) ReadHistoryPage(
	_ context.Context,
	path, sessionID string,
	before int64,
	limit int,
) (hub.HistoryPage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls = append(s.calls, wsHistoryCall{path: path, sessionID: sessionID, before: before})
	if s.pageErr != nil {
		return hub.HistoryPage{}, s.pageErr
	}
	return s.pages[before], nil
}

func (s *wsHistorySource) snapshotCalls() []wsHistoryCall {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]wsHistoryCall, len(s.calls))
	copy(out, s.calls)
	return out
}

func startReadOnlyWSServer(
	t *testing.T,
	source hub.HistorySource,
	sessionsDir string,
	liveFile func() string,
) *httptest.Server {
	t.Helper()
	reg, err := hub.New(context.Background(), hub.Config{
		SessionID:     "sess-server-test",
		Process:       newTestDriver(),
		HistorySource: source,
		SessionsDir:   sessionsDir,
		LiveFile:      liveFile,
	})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(New(Config{DataDir: t.TempDir(), Registry: reg}))
	t.Cleanup(ts.Close)
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close registry: %v", err)
		}
	})
	return ts
}

func wsHistoryFrame(t *testing.T, sessionID string, seq uint64, typ string, payload any) []byte {
	t.Helper()
	frame, err := protocol.MarshalEvent(sessionID, seq, typ, payload)
	if err != nil {
		t.Fatal(err)
	}
	return frame
}

func sendAttachSession(t *testing.T, conn *websocket.Conn, session string) {
	t.Helper()
	frame, err := protocol.MarshalCommand(protocol.CommandAttach, protocol.AttachPayload{Session: session})
	if err != nil {
		t.Fatal(err)
	}
	writeWS(t, conn, frame)
}

func TestWSAttachReadOnlyPagingAndReconnectRepaint(t *testing.T) {
	dir := t.TempDir()
	newest := [][]byte{
		wsHistoryFrame(t, "uuid-ws", 1, protocol.EventMessageStart, protocol.MessageStartPayload{MessageID: "u-1", Role: "user"}),
		wsHistoryFrame(t, "uuid-ws", 2, protocol.EventTextDelta, protocol.TextDeltaPayload{MessageID: "u-1", Text: "newest"}),
		wsHistoryFrame(t, "uuid-ws", 3, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: "u-1"}),
	}
	older := [][]byte{
		wsHistoryFrame(t, "uuid-ws", 1, protocol.EventMessageStart, protocol.MessageStartPayload{MessageID: "u-0", Role: "user"}),
		wsHistoryFrame(t, "uuid-ws", 2, protocol.EventTextDelta, protocol.TextDeltaPayload{MessageID: "u-0", Text: "older"}),
		wsHistoryFrame(t, "uuid-ws", 3, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: "u-0"}),
	}
	source := &wsHistorySource{
		meta: hub.SessionMeta{ID: "uuid-ws"},
		pages: map[int64]hub.HistoryPage{
			0: {Frames: newest, NextCursor: 3, HasMore: true, Warnings: []string{"ignored corrupt trailing line"}},
			3: {Frames: older, NextCursor: 0, HasMore: false},
		},
	}
	ts := startReadOnlyWSServer(t, source, dir, func() string { return "" })

	conn := mustDialWS(t, ts, ts.URL)
	sendAttachSession(t, conn, "session.jsonl")
	ack := decodeEvent(t, readWSFrame(t, conn))
	if ack.Type != protocol.EventAttachAck {
		t.Fatalf("first frame = %q, want attach.ack", ack.Type)
	}
	if ack.SessionID != "uuid-ws" {
		t.Fatalf("attach.ack session_id = %q, want uuid-ws", ack.SessionID)
	}
	var ackPayload protocol.AttachAckPayload
	if err := json.Unmarshal(ack.Payload, &ackPayload); err != nil {
		t.Fatal(err)
	}
	if ackPayload.SessionID != "uuid-ws" || ackPayload.State != protocol.SessionStateReadOnly {
		t.Fatalf("attach.ack payload = %+v", ackPayload)
	}
	for i, want := range newest {
		got := readWSFrame(t, conn)
		if !bytes.Equal(got, want) {
			t.Fatalf("newest frame %d = %s, want %s", i, got, want)
		}
	}
	windowEvent := decodeEvent(t, readWSFrame(t, conn))
	if windowEvent.Type != protocol.EventHistoryWindow {
		t.Fatalf("window frame = %q, want history.window", windowEvent.Type)
	}
	var window protocol.HistoryWindowPayload
	if err := json.Unmarshal(windowEvent.Payload, &window); err != nil {
		t.Fatal(err)
	}
	if window.Cursor != 3 || !window.HasMore || len(window.Warnings) != 1 {
		t.Fatalf("history.window = %+v", window)
	}

	beforeFrame, err := protocol.MarshalCommand(protocol.CommandHistoryBefore, protocol.HistoryBeforePayload{
		Session: "session.jsonl",
		Cursor:  3,
	})
	if err != nil {
		t.Fatal(err)
	}
	writeWS(t, conn, beforeFrame)
	for i, want := range older {
		got := readWSFrame(t, conn)
		if !bytes.Equal(got, want) {
			t.Fatalf("older frame %d = %s, want %s", i, got, want)
		}
	}
	olderWindow := decodeEvent(t, readWSFrame(t, conn))
	if olderWindow.Type != protocol.EventHistoryWindow {
		t.Fatalf("older window frame = %q, want history.window", olderWindow.Type)
	}
	var olderPayload protocol.HistoryWindowPayload
	if err := json.Unmarshal(olderWindow.Payload, &olderPayload); err != nil {
		t.Fatal(err)
	}
	if olderPayload.Cursor != 0 || olderPayload.HasMore {
		t.Fatalf("older history.window = %+v", olderPayload)
	}

	// Reconnect is a fresh stateless replay of the newest window.
	reconn := mustDialWS(t, ts, ts.URL)
	sendAttachSession(t, reconn, "session.jsonl")
	reack := decodeEvent(t, readWSFrame(t, reconn))
	if reack.Type != protocol.EventAttachAck {
		t.Fatalf("reconnect first frame = %q, want attach.ack", reack.Type)
	}
	for i, want := range newest {
		got := readWSFrame(t, reconn)
		if !bytes.Equal(got, want) {
			t.Fatalf("reconnect frame %d = %s, want %s", i, got, want)
		}
	}
	if event := decodeEvent(t, readWSFrame(t, reconn)); event.Type != protocol.EventHistoryWindow {
		t.Fatalf("reconnect window frame = %q, want history.window", event.Type)
	}

	calls := source.snapshotCalls()
	if len(calls) != 3 {
		t.Fatalf("history calls = %d, want 3", len(calls))
	}
	wantPath := filepath.Join(dir, "session.jsonl")
	for _, call := range calls {
		if call.path != wantPath || call.sessionID != "uuid-ws" {
			t.Fatalf("history call = %+v, want path %s session uuid-ws", call, wantPath)
		}
	}
	if calls[0].before != 0 || calls[1].before != 3 || calls[2].before != 0 {
		t.Fatalf("history cursors = %d,%d,%d", calls[0].before, calls[1].before, calls[2].before)
	}

	// Prompt on a read-only websocket is rejected.
	promptFrame, err := protocol.MarshalCommand(protocol.CommandPrompt, protocol.PromptPayload{Text: "nope"})
	if err != nil {
		t.Fatal(err)
	}
	writeWS(t, conn, promptFrame)
	rejected := decodeEvent(t, readWSFrame(t, conn))
	if rejected.Type != protocol.EventCommandRejected {
		t.Fatalf("prompt response = %q, want command.rejected", rejected.Type)
	}
}

func TestWSAttachReadOnlyRefusalIsTerminalFrame(t *testing.T) {
	dir := t.TempDir()

	t.Run("missing file", func(t *testing.T) {
		source := &wsHistorySource{metaErr: errors.New("no such file")}
		ts := startReadOnlyWSServer(t, source, dir, nil)
		conn := mustDialWS(t, ts, ts.URL)
		sendAttachSession(t, conn, "missing.jsonl")
		frame := readWSFrame(t, conn)
		event := decodeEvent(t, frame)
		if event.Type != protocol.EventCommandRejected {
			t.Fatalf("refusal frame type = %q, want command.rejected", event.Type)
		}
		var payload protocol.CommandRejectedPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(payload.Reason, "cannot read session") {
			t.Fatalf("reason = %q", payload.Reason)
		}
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if _, _, err := conn.Read(ctx); err == nil {
			t.Fatal("connection stayed open after terminal attach refusal")
		}
	})

	t.Run("live file refused", func(t *testing.T) {
		livePath := filepath.Join(dir, "live.jsonl")
		source := &wsHistorySource{meta: hub.SessionMeta{ID: "uuid-live"}}
		ts := startReadOnlyWSServer(t, source, dir, func() string { return livePath })
		conn := mustDialWS(t, ts, ts.URL)
		sendAttachSession(t, conn, "live.jsonl")
		event := decodeEvent(t, readWSFrame(t, conn))
		if event.Type != protocol.EventCommandRejected {
			t.Fatalf("refusal frame type = %q, want command.rejected", event.Type)
		}
		var payload protocol.CommandRejectedPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(payload.Reason, "live session") {
			t.Fatalf("reason = %q", payload.Reason)
		}
		if calls := source.snapshotCalls(); len(calls) != 0 {
			t.Fatalf("live refusal read history page: %+v", calls)
		}
	})

	t.Run("non-basename rejected", func(t *testing.T) {
		source := &wsHistorySource{meta: hub.SessionMeta{ID: "uuid-x"}}
		ts := startReadOnlyWSServer(t, source, dir, nil)
		conn := mustDialWS(t, ts, ts.URL)
		sendAttachSession(t, conn, "../escape.jsonl")
		event := decodeEvent(t, readWSFrame(t, conn))
		if event.Type != protocol.EventCommandRejected {
			t.Fatalf("refusal frame type = %q, want command.rejected", event.Type)
		}
	})
}
