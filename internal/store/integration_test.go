package store_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"log/slog"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/driver"
	"github.com/sloppymcslopperson/pixip/internal/driver/dummy"
	"github.com/sloppymcslopperson/pixip/internal/hub"
	"github.com/sloppymcslopperson/pixip/internal/protocol"
	"github.com/sloppymcslopperson/pixip/internal/store"
)

func testStoreLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func readHubFrame(t *testing.T, sub *hub.Subscription) []byte {
	t.Helper()
	select {
	case frame := <-sub.Frames():
		return frame
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for hub frame")
		return nil
	}
}

func decodeHubEvent(t *testing.T, frame []byte) protocol.Event {
	t.Helper()
	var event protocol.Event
	if err := json.Unmarshal(frame, &event); err != nil {
		t.Fatalf("decode frame %q: %v", frame, err)
	}
	return event
}

func TestEndToEndSessionStoresDeliveredFramesInOrder(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "pixip.db")
	st, err := store.Open(ctx, path, testStoreLogger())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() {
		if err := st.Close(); err != nil {
			t.Errorf("close store: %v", err)
		}
	})

	const sessionID = "sess-store-e2e"
	script := &dummy.Script{Turns: []dummy.Turn{
		{Actions: []dummy.Action{
			{Kind: dummy.ActionSay, Text: "hello"},
			{Kind: dummy.ActionToolStart, Name: "tool", Title: "Tool"},
			{Kind: dummy.ActionToolEnd, Status: "ok", Summary: "done"},
		}},
		{Actions: []dummy.Action{{Kind: dummy.ActionSay, Text: "second"}}},
	}}
	proc, err := dummy.NewProcess(ctx, sessionID, 0, script)
	if err != nil {
		t.Fatalf("start dummy: %v", err)
	}
	reg, err := hub.New(ctx, hub.Config{
		SessionID:   sessionID,
		Process:     proc,
		Sink:        st,
		Replayer:    st,
		ReplayLimit: 200,
		QueueSize:   32,
	})
	if err != nil {
		t.Fatalf("start hub: %v", err)
	}
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close hub: %v", err)
		}
	})

	// Wait until the boot session.ready has reached the store so fresh attach
	// replays it as history.
	deadline := time.Now().Add(3 * time.Second)
	var bootStored bool
	for time.Now().Before(deadline) {
		result, replayErr := st.Replay(ctx, sessionID, 0, 0)
		if replayErr != nil {
			t.Fatalf("replay boot frames: %v", replayErr)
		}
		if len(result.Frames) == 1 {
			bootStored = true
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !bootStored {
		t.Fatal("boot session.ready was not stored")
	}

	sub, err := reg.Attach(ctx, 0, "")
	if err != nil {
		t.Fatalf("attach: %v", err)
	}
	defer reg.Detach(context.WithoutCancel(ctx), sub)

	ack := decodeHubEvent(t, readHubFrame(t, sub))
	if ack.Type != protocol.EventAttachAck {
		t.Fatalf("first frame type = %q, want attach.ack", ack.Type)
	}
	var deliveredDriver [][]byte
	readyFrame := readHubFrame(t, sub)
	readyEvent := decodeHubEvent(t, readyFrame)
	if readyEvent.Type != protocol.EventSessionReady {
		t.Fatalf("first replayed frame type = %q, want session.ready", readyEvent.Type)
	}
	deliveredDriver = append(deliveredDriver, readyFrame)

	for turn := 0; turn < 2; turn++ {
		prompt, marshalErr := protocol.MarshalCommand(protocol.CommandPrompt, protocol.PromptPayload{Text: "hi"})
		if marshalErr != nil {
			t.Fatalf("marshal prompt: %v", marshalErr)
		}
		if err := reg.HandleClientCommand(ctx, sub, prompt); err != nil {
			t.Fatalf("handle prompt: %v", err)
		}
		for {
			frame := readHubFrame(t, sub)
			event := decodeHubEvent(t, frame)
			deliveredDriver = append(deliveredDriver, frame)
			if event.Type == protocol.EventAgentEnd {
				break
			}
		}
	}

	// Let the async sink drain, then compare stored driver frames with what
	// the subscriber received (replay frame plus all live driver frames).
	var storedDriver [][]byte
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		result, replayErr := st.Replay(ctx, sessionID, 0, 0)
		if replayErr != nil {
			t.Fatalf("replay stored driver frames: %v", replayErr)
		}
		storedDriver = result.Frames
		if len(storedDriver) == len(deliveredDriver) {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if len(storedDriver) != len(deliveredDriver) {
		t.Fatalf("stored driver frames = %d, delivered driver frames = %d", len(storedDriver), len(deliveredDriver))
	}
	for i := range deliveredDriver {
		if !bytes.Equal(storedDriver[i], deliveredDriver[i]) {
			t.Fatalf("driver frame %d: stored %s != delivered %s", i, storedDriver[i], deliveredDriver[i])
		}
	}

	// Inspect the raw table for ordinals and both monotonic seq spaces.
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open raw db: %v", err)
	}
	defer func() {
		if err := db.Close(); err != nil {
			t.Errorf("close raw db: %v", err)
		}
	}()
	rows, err := db.QueryContext(ctx, `SELECT ordinal, session_id, seq, type FROM frames ORDER BY ordinal`)
	if err != nil {
		t.Fatalf("query frames table: %v", err)
	}
	defer func() {
		if err := rows.Close(); err != nil {
			t.Errorf("close rows: %v", err)
		}
	}()
	var prevOrdinal int64
	var lastDriverSeq, lastControlSeq uint64
	var rowCount, driverCount int
	for rows.Next() {
		var ordinal int64
		var rowSession, typ string
		var seq uint64
		if err := rows.Scan(&ordinal, &rowSession, &seq, &typ); err != nil {
			t.Fatalf("scan frame row: %v", err)
		}
		if ordinal <= prevOrdinal {
			t.Fatalf("ordinal %d is not strictly after %d", ordinal, prevOrdinal)
		}
		prevOrdinal = ordinal
		if rowSession != sessionID {
			t.Fatalf("stored session_id = %q, want %q", rowSession, sessionID)
		}
		rowCount++
		if isControlEvent(typ) {
			if seq <= lastControlSeq {
				t.Fatalf("control seq %d not after %d for %s", seq, lastControlSeq, typ)
			}
			lastControlSeq = seq
			continue
		}
		if seq <= lastDriverSeq {
			t.Fatalf("driver seq %d not after %d for %s", seq, lastDriverSeq, typ)
		}
		lastDriverSeq = seq
		driverCount++
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate frames table: %v", err)
	}
	if driverCount != len(deliveredDriver) {
		t.Fatalf("table driver frames = %d, want %d", driverCount, len(deliveredDriver))
	}
	if rowCount < driverCount+2 {
		t.Fatalf("table rows = %d, expected boot/control rows plus driver frames", rowCount)
	}
}

func isControlEvent(typ string) bool {
	switch typ {
	case protocol.EventSessionStarted, protocol.EventSessionStopped, protocol.EventSessionError,
		protocol.EventAttachAck, protocol.EventCommandRejected, protocol.EventSubscriberOverflow,
		protocol.EventReplayTruncated:
		return true
	default:
		return false
	}
}

type staticProcess struct {
	frames    chan []byte
	closeOnce sync.Once
}

func newStaticProcess() *staticProcess {
	return &staticProcess{frames: make(chan []byte)}
}

func (p *staticProcess) Frames() <-chan []byte              { return p.frames }
func (p *staticProcess) Send(context.Context, []byte) error { return nil }
func (p *staticProcess) Close() error {
	p.closeOnce.Do(func() { close(p.frames) })
	return nil
}
func (p *staticProcess) Err() error { return nil }

var _ driver.Process = (*staticProcess)(nil)

func TestHubReplayThroughStoreLastSeenAndTruncation(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "pixip.db")
	st, err := store.Open(ctx, path, testStoreLogger())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() {
		if err := st.Close(); err != nil {
			t.Errorf("close store: %v", err)
		}
	})

	const sessionID = "sess-store-replay"
	driverFrames := make(map[uint64][]byte)
	for seq := uint64(1); seq <= 5; seq++ {
		frame, marshalErr := protocol.MarshalEvent(sessionID, seq, protocol.EventTextDelta, protocol.TextDeltaPayload{
			MessageID: "m1",
			Text:      "history",
		})
		if marshalErr != nil {
			t.Fatalf("marshal driver frame: %v", marshalErr)
		}
		driverFrames[seq] = frame
		if err := st.Append(ctx, frame); err != nil {
			t.Fatalf("append driver frame: %v", err)
		}
	}

	reg, err := hub.New(ctx, hub.Config{
		SessionID:   sessionID,
		Process:     newStaticProcess(),
		Sink:        st,
		Replayer:    st,
		ReplayLimit: 3,
		QueueSize:   16,
	})
	if err != nil {
		t.Fatalf("start hub: %v", err)
	}
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close hub: %v", err)
		}
	})

	// last_seen_seq yields exactly the frames after it when under the cap.
	sub, err := reg.Attach(ctx, 2, "")
	if err != nil {
		t.Fatalf("attach last seen 2: %v", err)
	}
	if got := decodeHubEvent(t, readHubFrame(t, sub)).Type; got != protocol.EventAttachAck {
		t.Fatalf("first frame type = %q, want attach.ack", got)
	}
	for _, seq := range []uint64{3, 4, 5} {
		if got := readHubFrame(t, sub); !bytes.Equal(got, driverFrames[seq]) {
			t.Fatalf("replay frame for seq %d mismatch", seq)
		}
	}
	reg.Detach(context.WithoutCancel(ctx), sub)

	// Fresh attach replays the most recent limit frames after replay.truncated.
	fresh, err := reg.Attach(ctx, 0, "")
	if err != nil {
		t.Fatalf("fresh attach: %v", err)
	}
	if got := decodeHubEvent(t, readHubFrame(t, fresh)).Type; got != protocol.EventAttachAck {
		t.Fatalf("fresh first frame type = %q, want attach.ack", got)
	}
	truncated := decodeHubEvent(t, readHubFrame(t, fresh))
	if truncated.Type != protocol.EventReplayTruncated {
		t.Fatalf("fresh second frame type = %q, want replay.truncated", truncated.Type)
	}
	var truncPayload protocol.ReplayTruncatedPayload
	if err := json.Unmarshal(truncated.Payload, &truncPayload); err != nil {
		t.Fatalf("decode replay.truncated payload: %v", err)
	}
	if truncPayload.OldestSeq != 3 {
		t.Fatalf("oldest_seq = %d, want 3", truncPayload.OldestSeq)
	}
	for _, seq := range []uint64{3, 4, 5} {
		if got := readHubFrame(t, fresh); !bytes.Equal(got, driverFrames[seq]) {
			t.Fatalf("fresh replay frame for seq %d mismatch", seq)
		}
	}
	reg.Detach(context.WithoutCancel(ctx), fresh)

	// Up to date: empty replay and no replay.truncated.
	current, err := reg.Attach(ctx, 5, "")
	if err != nil {
		t.Fatalf("attach up to date: %v", err)
	}
	if got := decodeHubEvent(t, readHubFrame(t, current)).Type; got != protocol.EventAttachAck {
		t.Fatalf("current first frame type = %q, want attach.ack", got)
	}
	select {
	case frame := <-current.Frames():
		t.Fatalf("up-to-date attach received unexpected replay frame: %s", frame)
	case <-time.After(50 * time.Millisecond):
	}
	reg.Detach(context.WithoutCancel(ctx), current)
}
