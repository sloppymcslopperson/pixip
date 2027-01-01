package hub

import (
	"bytes"
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

type fakeReplayer struct {
	mu        sync.Mutex
	result    ReplayResult
	blockSeen func(lastSeenSeq uint64) <-chan struct{}
	started   chan struct{}
	startOnce sync.Once
	calls     int
	lastSeen  uint64
	limit     int
}

func (f *fakeReplayer) Replay(_ context.Context, _ string, lastSeenSeq uint64, limit int) (ReplayResult, error) {
	f.mu.Lock()
	f.calls++
	f.lastSeen = lastSeenSeq
	f.limit = limit
	result := f.result
	blockSeen := f.blockSeen
	started := f.started
	f.mu.Unlock()
	if started != nil {
		f.startOnce.Do(func() { close(started) })
	}
	if blockSeen != nil {
		ch := blockSeen(lastSeenSeq)
		if ch == nil {
			return ReplayResult{}, nil
		}
		<-ch
	}
	return result, nil
}

func TestReplayPrecedesLiveAndDoesNotBlockFanout(t *testing.T) {
	fd := newFakeDriver()
	sink := &recordingSink{}
	block := make(chan struct{})
	var closeBlock sync.Once
	releaseBlock := func() { closeBlock.Do(func() { close(block) }) }
	started := make(chan struct{})
	replayer := &fakeReplayer{
		started: started,
		blockSeen: func(lastSeenSeq uint64) <-chan struct{} {
			if lastSeenSeq == 0 {
				return block
			}
			return nil
		},
	}
	const replayCount = 300 // larger than the bounded queue
	replayFrames := make([][]byte, 0, replayCount)
	for i := 0; i < replayCount; i++ {
		frame, err := protocol.MarshalEvent("sess-hub-test", uint64(i+1), protocol.EventTextDelta, protocol.TextDeltaPayload{
			MessageID: "history",
			Text:      "replay",
		})
		if err != nil {
			t.Fatal(err)
		}
		replayFrames = append(replayFrames, frame)
	}
	replayer.result = ReplayResult{Frames: replayFrames}

	t.Cleanup(releaseBlock)
	reg, err := New(context.Background(), Config{
		SessionID:   "sess-hub-test",
		Process:     fd,
		Sink:        sink,
		Replayer:    replayer,
		ReplayLimit: 42,
		QueueSize:   8,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close registry: %v", err)
		}
	})

	// Attach a second subscriber whose replay is empty; it must stay live
	// while the first subscriber's long replay is in progress.
	fast, err := reg.Attach(context.Background(), 999, "")
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Detach(context.Background(), fast)
	readFrame(t, fast) // attach.ack

	slow, err := reg.Attach(context.Background(), 0, "")
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Detach(context.Background(), slow)
	ack := readFrame(t, slow)
	if got := decodeEvent(t, ack).Type; got != protocol.EventAttachAck {
		t.Fatalf("first frame type = %q, want attach.ack", got)
	}
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("replay did not start")
	}
	replayer.mu.Lock()
	if replayer.limit != 42 {
		t.Fatalf("replay limit = %d, want 42", replayer.limit)
	}
	replayer.mu.Unlock()

	liveFrames := make([][]byte, 3)
	for i := range liveFrames {
		frame, err := protocol.MarshalEvent("sess-hub-test", uint64(100+i), "live.event", struct {
			N int `json:"n"`
		}{N: i})
		if err != nil {
			t.Fatal(err)
		}
		liveFrames[i] = frame
		fd.emit(t, frame)
		// fast subscriber stays live while slow replay is blocked.
		if got := readFrame(t, fast); !bytes.Equal(got, frame) {
			t.Fatalf("fast subscriber frame mismatch")
		}
	}

	// Slow subscriber held its live frames; nothing follows attach.ack yet.
	select {
	case frame := <-slow.Frames():
		t.Fatalf("slow subscriber received %s during blocked replay", frame)
	case <-time.After(50 * time.Millisecond):
	}

	releaseBlock()
	for i := 0; i < replayCount; i++ {
		got := readFrame(t, slow)
		if !bytes.Equal(got, replayFrames[i]) {
			t.Fatalf("replay frame %d mismatch", i)
		}
	}
	for i := range liveFrames {
		got := readFrame(t, slow)
		if !bytes.Equal(got, liveFrames[i]) {
			t.Fatalf("held live frame %d did not follow replay", i)
		}
	}
}

func TestReplayTruncatedControlFrameDeliveryAndStorage(t *testing.T) {
	fd := newFakeDriver()
	sink := &recordingSink{}
	frames := make([][]byte, 2)
	for i := range frames {
		frame, err := protocol.MarshalEvent("sess-hub-test", uint64(42+i), protocol.EventTextDelta, protocol.TextDeltaPayload{
			MessageID: "history",
			Text:      "tail",
		})
		if err != nil {
			t.Fatal(err)
		}
		frames[i] = frame
	}
	ready := make(chan struct{})
	close(ready)
	replayer := &fakeReplayer{
		result: ReplayResult{
			Frames:    frames,
			Truncated: true,
			OldestSeq: 42,
		},
		blockSeen: func(lastSeenSeq uint64) <-chan struct{} {
			if lastSeenSeq == 999 {
				return nil
			}
			return ready
		},
	}
	reg, err := New(context.Background(), Config{
		SessionID: "sess-hub-test",
		Process:   fd,
		Sink:      sink,
		Replayer:  replayer,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close registry: %v", err)
		}
	})

	sub, err := reg.Attach(context.Background(), 0, "")
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Detach(context.Background(), sub)

	ack := decodeEvent(t, readFrame(t, sub))
	if ack.Type != protocol.EventAttachAck {
		t.Fatalf("first frame type = %q, want attach.ack", ack.Type)
	}
	truncatedFrame := readFrame(t, sub)
	truncated := decodeEvent(t, truncatedFrame)
	if truncated.Type != protocol.EventReplayTruncated {
		t.Fatalf("second frame type = %q, want replay.truncated", truncated.Type)
	}
	if truncated.Seq <= ack.Seq {
		t.Fatalf("replay.truncated control seq = %d, want > ack seq %d", truncated.Seq, ack.Seq)
	}
	var payload protocol.ReplayTruncatedPayload
	if err := json.Unmarshal(truncated.Payload, &payload); err != nil {
		t.Fatalf("decode replay.truncated payload: %v", err)
	}
	if payload.OldestSeq != 42 {
		t.Fatalf("oldest_seq = %d, want 42", payload.OldestSeq)
	}
	for i := range frames {
		if got := readFrame(t, sub); !bytes.Equal(got, frames[i]) {
			t.Fatalf("replay frame %d mismatch", i)
		}
	}

	waitFor(t, func() bool {
		for _, frame := range sink.snapshot() {
			if decodeEvent(t, frame).Type == protocol.EventReplayTruncated {
				return true
			}
		}
		return false
	}, 2*time.Second, "replay.truncated was not stored via sink")

	other, err := reg.Attach(context.Background(), 999, "")
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Detach(context.Background(), other)
	if first := decodeEvent(t, readFrame(t, other)); first.Type != protocol.EventAttachAck {
		t.Fatalf("other subscriber first frame type = %q, want attach.ack", first.Type)
	}
	select {
	case frame := <-other.Frames():
		t.Fatalf("replay.truncated leaked to other subscriber: %s", frame)
	case <-time.After(50 * time.Millisecond):
	}
}
