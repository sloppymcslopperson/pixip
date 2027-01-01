package hub

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

type fakeHistorySource struct {
	mu       sync.Mutex
	meta     SessionMeta
	metaErr  error
	pages    map[int64]HistoryPage
	pageErr  error
	metaPath []string
	calls    []historyCall
}

type historyCall struct {
	path      string
	sessionID string
	before    int64
	limit     int
}

func (f *fakeHistorySource) ReadSessionMeta(_ context.Context, path string) (SessionMeta, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.metaPath = append(f.metaPath, path)
	if f.metaErr != nil {
		return SessionMeta{}, f.metaErr
	}
	return f.meta, nil
}

func (f *fakeHistorySource) ReadHistoryPage(
	_ context.Context,
	path, sessionID string,
	before int64,
	limit int,
) (HistoryPage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, historyCall{path: path, sessionID: sessionID, before: before, limit: limit})
	if f.pageErr != nil {
		return HistoryPage{}, f.pageErr
	}
	page, ok := f.pages[before]
	if !ok {
		return HistoryPage{}, nil
	}
	return page, nil
}

func (f *fakeHistorySource) snapshotCalls() []historyCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]historyCall, len(f.calls))
	copy(out, f.calls)
	return out
}

func (f *fakeHistorySource) snapshotMetaPaths() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, len(f.metaPath))
	copy(out, f.metaPath)
	return out
}

func makeHistoryFrame(t *testing.T, sessionID string, seq uint64, typ string, payload any) []byte {
	t.Helper()
	frame, err := protocol.MarshalEvent(sessionID, seq, typ, payload)
	if err != nil {
		t.Fatal(err)
	}
	return frame
}

func TestReadOnlyAttachServesNewestWindowAndPagesOlder(t *testing.T) {
	dir := t.TempDir()
	newestFrames := [][]byte{
		makeHistoryFrame(t, "uuid-1", 1, protocol.EventMessageStart, protocol.MessageStartPayload{MessageID: "u-1", Role: "user"}),
		makeHistoryFrame(t, "uuid-1", 2, protocol.EventTextDelta, protocol.TextDeltaPayload{MessageID: "u-1", Text: "newer"}),
		makeHistoryFrame(t, "uuid-1", 3, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: "u-1"}),
	}
	olderFrames := [][]byte{
		makeHistoryFrame(t, "uuid-1", 1, protocol.EventMessageStart, protocol.MessageStartPayload{MessageID: "u-0", Role: "user"}),
		makeHistoryFrame(t, "uuid-1", 2, protocol.EventTextDelta, protocol.TextDeltaPayload{MessageID: "u-0", Text: "older"}),
		makeHistoryFrame(t, "uuid-1", 3, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: "u-0"}),
	}
	source := &fakeHistorySource{
		meta: SessionMeta{ID: "uuid-1"},
		pages: map[int64]HistoryPage{
			0: {Frames: newestFrames, NextCursor: 3, HasMore: true, Warnings: []string{"ignored corrupt trailing line"}},
			3: {Frames: olderFrames, NextCursor: 0, HasMore: false},
		},
	}
	fd := newFakeDriver()
	sink := &recordingSink{}
	reg, err := New(context.Background(), Config{
		SessionID:     "sess-hub-test",
		Process:       fd,
		Sink:          sink,
		HistorySource: source,
		SessionsDir:   dir,
		LiveFile:      func() string { return "" },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close registry: %v", err)
		}
	})
	waitFor(t, func() bool { return len(sink.snapshot()) == 1 }, 2*time.Second, "session.started not stored")
	beforeAttach := len(sink.snapshot())

	sub, err := reg.Attach(context.Background(), 0, "session.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Detach(context.Background(), sub)

	ack := decodeEvent(t, readFrame(t, sub))
	if ack.Type != protocol.EventAttachAck {
		t.Fatalf("first frame type = %q, want attach.ack", ack.Type)
	}
	if ack.SessionID != "uuid-1" {
		t.Fatalf("attach.ack session_id = %q, want uuid-1", ack.SessionID)
	}
	var ackPayload protocol.AttachAckPayload
	if err := json.Unmarshal(ack.Payload, &ackPayload); err != nil {
		t.Fatal(err)
	}
	if ackPayload.SessionID != "uuid-1" || ackPayload.State != protocol.SessionStateReadOnly {
		t.Fatalf("attach.ack payload = %+v", ackPayload)
	}
	for i, want := range newestFrames {
		got := readFrame(t, sub)
		if !bytes.Equal(got, want) {
			t.Fatalf("newest frame %d = %s, want %s", i, got, want)
		}
	}
	windowEvent := decodeEvent(t, readFrame(t, sub))
	if windowEvent.Type != protocol.EventHistoryWindow {
		t.Fatalf("window frame type = %q, want history.window", windowEvent.Type)
	}
	var window protocol.HistoryWindowPayload
	if err := json.Unmarshal(windowEvent.Payload, &window); err != nil {
		t.Fatal(err)
	}
	if window.Cursor != 3 || !window.HasMore {
		t.Fatalf("history.window = %+v, want cursor 3 has_more true", window)
	}
	if len(window.Warnings) != 1 || window.Warnings[0] != "ignored corrupt trailing line" {
		t.Fatalf("history.window warnings = %v", window.Warnings)
	}
	if got := len(sink.snapshot()); got != beforeAttach {
		t.Fatalf("read-only attach wrote %d frames to sink, want none", got-beforeAttach)
	}

	calls := source.snapshotCalls()
	if len(calls) != 1 {
		t.Fatalf("history calls = %d, want 1", len(calls))
	}
	wantPath := filepath.Join(dir, "session.jsonl")
	if calls[0].path != wantPath || calls[0].sessionID != "uuid-1" || calls[0].before != 0 {
		t.Fatalf("initial history call = %+v, want path %s session uuid-1 before 0", calls[0], wantPath)
	}
	metaPaths := source.snapshotMetaPaths()
	if len(metaPaths) != 1 || metaPaths[0] != wantPath {
		t.Fatalf("meta paths = %v, want [%s]", metaPaths, wantPath)
	}

	beforeFrame, err := protocol.MarshalCommand(protocol.CommandHistoryBefore, protocol.HistoryBeforePayload{
		Session: "session.jsonl",
		Cursor:  3,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := reg.HandleClientCommand(context.Background(), sub, beforeFrame); err != nil {
		t.Fatal(err)
	}
	for i, want := range olderFrames {
		got := readFrame(t, sub)
		if !bytes.Equal(got, want) {
			t.Fatalf("older frame %d = %s, want %s", i, got, want)
		}
	}
	olderWindow := decodeEvent(t, readFrame(t, sub))
	if olderWindow.Type != protocol.EventHistoryWindow {
		t.Fatalf("older window type = %q, want history.window", olderWindow.Type)
	}
	var olderPayload protocol.HistoryWindowPayload
	if err := json.Unmarshal(olderWindow.Payload, &olderPayload); err != nil {
		t.Fatal(err)
	}
	if olderPayload.Cursor != 0 || olderPayload.HasMore {
		t.Fatalf("older history.window = %+v, want cursor 0 has_more false", olderPayload)
	}
	if got := len(sink.snapshot()); got != beforeAttach {
		t.Fatalf("history.before wrote %d frames to sink, want none", got-beforeAttach)
	}
	calls = source.snapshotCalls()
	if len(calls) != 2 || calls[1].before != 3 || calls[1].sessionID != "uuid-1" {
		t.Fatalf("calls = %+v", calls)
	}

	// Live driver frames must not leak into a read-only subscription.
	liveFrame := makeHistoryFrame(t, "sess-hub-test", 1, protocol.EventTextDelta, protocol.TextDeltaPayload{
		MessageID: "live",
		Text:      "live",
	})
	fd.emit(t, liveFrame)
	select {
	case got := <-sub.Frames():
		t.Fatalf("read-only subscriber received live frame: %s", got)
	case <-time.After(50 * time.Millisecond):
	}

	// Prompt commands on a read-only subscription are rejected without journaling.
	waitFor(t, func() bool { return len(sink.snapshot()) == beforeAttach+1 }, 2*time.Second, "live frame not stored")
	beforePrompt := len(sink.snapshot())
	promptFrame, err := protocol.MarshalCommand(protocol.CommandPrompt, protocol.PromptPayload{Text: "hi"})
	if err != nil {
		t.Fatal(err)
	}
	if err := reg.HandleClientCommand(context.Background(), sub, promptFrame); err != nil {
		t.Fatal(err)
	}
	rejected := decodeEvent(t, readFrame(t, sub))
	if rejected.Type != protocol.EventCommandRejected {
		t.Fatalf("prompt response = %q, want command.rejected", rejected.Type)
	}
	if got := len(sink.snapshot()); got != beforePrompt {
		t.Fatalf("read-only rejection wrote %d frames to sink, want none", got-beforePrompt)
	}
}

func TestReadOnlyAttachRejectsNonBasenamesBeforeFilesystem(t *testing.T) {
	dir := t.TempDir()
	source := &fakeHistorySource{meta: SessionMeta{ID: "uuid-1"}}
	fd := newFakeDriver()
	reg, err := New(context.Background(), Config{
		SessionID:     "sess-hub-test",
		Process:       fd,
		HistorySource: source,
		SessionsDir:   dir,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close registry: %v", err)
		}
	})

	bad := []string{"   ", ".", "..", "../escape.jsonl", "sub/session.jsonl", `sub\session.jsonl`, "bad\x00name"}
	for _, name := range bad {
		_, err := reg.Attach(context.Background(), 0, name)
		if err == nil {
			t.Fatalf("Attach(%q) succeeded, want rejection", name)
		}
		var rejected *AttachRejectedError
		if !errors.As(err, &rejected) {
			t.Fatalf("Attach(%q) error = %T %v, want *AttachRejectedError", name, err, err)
		}
		if len(rejected.Frame) == 0 {
			t.Fatalf("Attach(%q) rejection frame is empty", name)
		}
		event := decodeEvent(t, rejected.Frame)
		if event.Type != protocol.EventCommandRejected {
			t.Fatalf("Attach(%q) rejection frame type = %q", name, event.Type)
		}
	}
	if paths := source.snapshotMetaPaths(); len(paths) != 0 {
		t.Fatalf("invalid basenames touched filesystem: %v", paths)
	}
	if calls := source.snapshotCalls(); len(calls) != 0 {
		t.Fatalf("invalid basenames read history: %+v", calls)
	}
}

func TestReadOnlyAttachRefusesLiveFileAndMissingFile(t *testing.T) {
	dir := t.TempDir()
	livePath := filepath.Join(dir, "live.jsonl")

	t.Run("live file refused", func(t *testing.T) {
		source := &fakeHistorySource{meta: SessionMeta{ID: "uuid-live"}}
		fd := newFakeDriver()
		reg, err := New(context.Background(), Config{
			SessionID:     "sess-hub-test",
			Process:       fd,
			HistorySource: source,
			SessionsDir:   dir,
			LiveFile:      func() string { return livePath },
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := reg.Close(); err != nil {
				t.Errorf("close registry: %v", err)
			}
		})
		_, err = reg.Attach(context.Background(), 0, "live.jsonl")
		var rejected *AttachRejectedError
		if !errors.As(err, &rejected) {
			t.Fatalf("Attach error = %T %v, want *AttachRejectedError", err, err)
		}
		if !strings.Contains(rejected.Reason, "live session") {
			t.Fatalf("rejection reason = %q, want live session explanation", rejected.Reason)
		}
		if len(rejected.Frame) == 0 || decodeEvent(t, rejected.Frame).Type != protocol.EventCommandRejected {
			t.Fatalf("missing command.rejected frame")
		}
		if calls := source.snapshotCalls(); len(calls) != 0 {
			t.Fatalf("live file refusal read history page: %+v", calls)
		}
	})

	t.Run("missing file rejected", func(t *testing.T) {
		source := &fakeHistorySource{metaErr: errors.New("no such session file")}
		fd := newFakeDriver()
		reg, err := New(context.Background(), Config{
			SessionID:     "sess-hub-test",
			Process:       fd,
			HistorySource: source,
			SessionsDir:   dir,
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := reg.Close(); err != nil {
				t.Errorf("close registry: %v", err)
			}
		})
		_, err = reg.Attach(context.Background(), 0, "missing.jsonl")
		var rejected *AttachRejectedError
		if !errors.As(err, &rejected) {
			t.Fatalf("Attach error = %T %v, want *AttachRejectedError", err, err)
		}
		if !strings.Contains(rejected.Reason, "cannot read session") {
			t.Fatalf("rejection reason = %q", rejected.Reason)
		}
		if len(rejected.Frame) == 0 || decodeEvent(t, rejected.Frame).Type != protocol.EventCommandRejected {
			t.Fatalf("missing command.rejected frame")
		}
	})
}
