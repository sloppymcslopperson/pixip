package hub

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

type chunkPayload struct {
	Data string `json:"data"`
}

type fakeDriver struct {
	frames chan []byte

	mu        sync.Mutex
	sent      [][]byte
	active    int
	maxActive int
	sendErr   error
	sendDelay time.Duration
	err       error

	closeOnce sync.Once
	closed    bool
}

func newFakeDriver() *fakeDriver {
	return &fakeDriver{frames: make(chan []byte, 64)}
}

func (f *fakeDriver) Frames() <-chan []byte {
	return f.frames
}

func (f *fakeDriver) Send(ctx context.Context, frame []byte) error {
	f.mu.Lock()
	f.active++
	if f.active > f.maxActive {
		f.maxActive = f.active
	}
	f.mu.Unlock()
	defer func() {
		f.mu.Lock()
		f.active--
		f.mu.Unlock()
	}()

	if f.sendDelay > 0 {
		timer := time.NewTimer(f.sendDelay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
		}
	}
	f.mu.Lock()
	f.sent = append(f.sent, append([]byte(nil), frame...))
	err := f.sendErr
	f.mu.Unlock()
	return err
}

func (f *fakeDriver) Close() error {
	f.closeOnce.Do(func() {
		f.mu.Lock()
		f.closed = true
		f.mu.Unlock()
		close(f.frames)
	})
	return nil
}

func (f *fakeDriver) Err() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.err
}

func (f *fakeDriver) emit(t *testing.T, frame []byte) {
	t.Helper()
	select {
	case f.frames <- append([]byte(nil), frame...):
	case <-time.After(2 * time.Second):
		t.Fatal("timed out emitting fake driver frame")
	}
}

func (f *fakeDriver) finishWithError(err error) {
	f.mu.Lock()
	f.err = err
	f.mu.Unlock()
	f.closeOnce.Do(func() {
		f.mu.Lock()
		f.closed = true
		f.mu.Unlock()
		close(f.frames)
	})
}

func (f *fakeDriver) sentFrames() [][]byte {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([][]byte, len(f.sent))
	for i, frame := range f.sent {
		out[i] = append([]byte(nil), frame...)
	}
	return out
}

func (f *fakeDriver) maxConcurrentSends() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.maxActive
}

type recordingSink struct {
	mu     sync.Mutex
	frames [][]byte
}

func (s *recordingSink) Append(_ context.Context, frame []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.frames = append(s.frames, append([]byte(nil), frame...))
	return nil
}

func (s *recordingSink) snapshot() [][]byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([][]byte, len(s.frames))
	for i, frame := range s.frames {
		out[i] = append([]byte(nil), frame...)
	}
	return out
}

func readFrame(t *testing.T, sub *Subscription) []byte {
	t.Helper()
	select {
	case frame := <-sub.Frames():
		return frame
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for subscriber frame")
		return nil
	}
}

func decodeEvent(t *testing.T, frame []byte) protocol.Event {
	t.Helper()
	var event protocol.Event
	if err := json.Unmarshal(frame, &event); err != nil {
		t.Fatalf("decode frame %q: %v", frame, err)
	}
	return event
}

func startTestHub(t *testing.T, queueSize int) (*Registry, *fakeDriver, *recordingSink) {
	t.Helper()
	fd := newFakeDriver()
	sink := &recordingSink{}
	reg, err := New(context.Background(), Config{
		SessionID: "sess-hub-test",
		Process:   fd,
		Sink:      sink,
		QueueSize: queueSize,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close registry: %v", err)
		}
	})
	return reg, fd, sink
}

func TestVerbatimFanoutSinkAndControlPlaneSeparation(t *testing.T) {
	reg, fd, sink := startTestHub(t, DefaultQueueSize)
	sub, err := reg.Attach(context.Background(), 7, "")
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Detach(context.Background(), sub)

	ackFrame := readFrame(t, sub)
	ack := decodeEvent(t, ackFrame)
	if ack.Type != protocol.EventAttachAck {
		t.Fatalf("first frame type = %q, want %q", ack.Type, protocol.EventAttachAck)
	}
	if ack.SessionID != "sess-hub-test" {
		t.Fatalf("attach.ack session_id = %q", ack.SessionID)
	}
	var ackPayload protocol.AttachAckPayload
	if err := json.Unmarshal(ack.Payload, &ackPayload); err != nil {
		t.Fatal(err)
	}
	if ackPayload.SessionID != "sess-hub-test" || ackPayload.State != protocol.SessionStateRunning {
		t.Fatalf("attach.ack payload = %+v", ackPayload)
	}

	driverFrames := [][]byte{
		[]byte(`{"v":1,"type":"session.ready","session_id":"sess-hub-test","seq":1,"ts":"2026-01-01T00:00:00Z","payload":{"driver":"dummy"}}`),
		[]byte(`{"v":1,"type":"custom.raw","session_id":"sess-hub-test","seq":2,"ts":"2026-01-01T00:00:00Z","payload": { "keep" : "spacing" }}`),
		[]byte(`{"v":1,"type":"agent.end","session_id":"sess-hub-test","seq":3,"ts":"2026-01-01T00:00:00Z","payload":{"reason":"completed"}}`),
	}
	for _, frame := range driverFrames {
		fd.emit(t, frame)
		got := readFrame(t, sub)
		if !bytes.Equal(got, frame) {
			t.Fatalf("forwarded frame = %s, want verbatim %s", got, frame)
		}
	}

	if ack.Seq <= 0 {
		t.Fatalf("attach.ack control seq = %d, want > 0", ack.Seq)
	}
	driverSeqs := make([]uint64, len(driverFrames))
	for i, frame := range driverFrames {
		driverSeqs[i] = decodeEvent(t, frame).Seq
	}
	if driverSeqs[0] != 1 || driverSeqs[1] != 2 || driverSeqs[2] != 3 {
		t.Fatalf("driver seqs = %v, want unchanged 1,2,3", driverSeqs)
	}

	// Malformed, unknown, and empty-prompt commands yield control-plane
	// command.rejected frames and never reach driver.Send.
	rejects := []string{
		`{"v":1,"type":`,
		`{"v":1,"type":"unknown.command","payload":{}}`,
		`{"v":1,"type":"prompt","payload":{"text":"   "}}`,
	}
	for _, raw := range rejects {
		if err := reg.HandleClientCommand(context.Background(), sub, []byte(raw)); err != nil {
			t.Fatalf("HandleClientCommand(%s): %v", raw, err)
		}
		rejectedFrame := readFrame(t, sub)
		rejected := decodeEvent(t, rejectedFrame)
		if rejected.Type != protocol.EventCommandRejected {
			t.Fatalf("rejected type = %q, want %q", rejected.Type, protocol.EventCommandRejected)
		}
		if rejected.Seq <= ack.Seq {
			t.Fatalf("control seq = %d, want > ack seq %d", rejected.Seq, ack.Seq)
		}
		ack.Seq = rejected.Seq
		var payload protocol.CommandRejectedPayload
		if err := json.Unmarshal(rejected.Payload, &payload); err != nil || payload.Reason == "" {
			t.Fatalf("command.rejected payload = %+v, err=%v", payload, err)
		}
	}
	if sent := fd.sentFrames(); len(sent) != 0 {
		t.Fatalf("rejected commands reached driver: %q", sent)
	}

	valid := []byte(`{"v":1,"type":"prompt","payload":{"text":"hello"}}`)
	if err := reg.HandleClientCommand(context.Background(), sub, valid); err != nil {
		t.Fatal(err)
	}
	deadline := time.After(2 * time.Second)
	for {
		sent := fd.sentFrames()
		if len(sent) == 1 {
			if !bytes.Equal(sent[0], valid) {
				t.Fatalf("driver received %s, want %s", sent[0], valid)
			}
			break
		}
		select {
		case <-deadline:
			t.Fatal("valid prompt was not forwarded to driver")
		case <-time.After(5 * time.Millisecond):
		}
	}

	// Sink has session.started, attach.ack, all driver frames verbatim, the
	// three rejections, in that order.
	expectedTypes := []string{
		protocol.EventSessionStarted,
		protocol.EventAttachAck,
		"session.ready",
		"custom.raw",
		protocol.EventAgentEnd,
		protocol.EventCommandRejected,
		protocol.EventCommandRejected,
		protocol.EventCommandRejected,
	}
	waitFor(t, func() bool {
		return len(sink.snapshot()) == len(expectedTypes)
	}, 2*time.Second, "sink did not receive all expected frames")
	sinkFrames := sink.snapshot()
	if len(sinkFrames) != len(expectedTypes) {
		t.Fatalf("sink frame count = %d, want %d", len(sinkFrames), len(expectedTypes))
	}
	for i, wantType := range expectedTypes {
		event := decodeEvent(t, sinkFrames[i])
		if event.Type != wantType {
			t.Fatalf("sink frame %d type = %q, want %q", i, event.Type, wantType)
		}
	}
	for i, frame := range driverFrames {
		if !bytes.Equal(sinkFrames[2+i], frame) {
			t.Fatalf("sink driver frame %d = %s, want verbatim %s", i, sinkFrames[2+i], frame)
		}
	}
}

func TestBlockedSubscriberOverflowLeavesOthersAndSinkUnaffected(t *testing.T) {
	reg, fd, sink := startTestHub(t, DefaultQueueSize)

	slow, err := reg.Attach(context.Background(), 0, "")
	if err != nil {
		t.Fatal(err)
	}
	fast, err := reg.Attach(context.Background(), 0, "")
	if err != nil {
		t.Fatal(err)
	}
	readFrame(t, slow)
	readFrame(t, fast)

	const frameCount = DefaultQueueSize + 40
	const payloadSize = 1024
	frames := make([][]byte, frameCount)
	for i := range frames {
		payload := bytes.Repeat([]byte{'x'}, payloadSize)
		frame, err := protocol.MarshalEvent("sess-hub-test", uint64(i+1), "chunk", chunkPayload{Data: string(payload)})
		if err != nil {
			t.Fatal(err)
		}
		frames[i] = frame
	}

	gotFast := make(chan error, 1)
	go func() {
		for _, want := range frames {
			select {
			case got := <-fast.Frames():
				if !bytes.Equal(got, want) {
					gotFast <- errors.New("fast subscriber frame mismatch")
					return
				}
			case <-time.After(5 * time.Second):
				gotFast <- errors.New("fast subscriber timed out")
				return
			}
		}
		gotFast <- nil
	}()

	for _, frame := range frames {
		fd.emit(t, frame)
	}

	select {
	case <-slow.Overflow():
	case <-time.After(5 * time.Second):
		t.Fatal("slow subscriber did not overflow")
	}
	overflowFrame := slow.OverflowFrame()
	if len(overflowFrame) == 0 {
		t.Fatal("overflow frame is empty")
	}
	overflowEvent := decodeEvent(t, overflowFrame)
	if overflowEvent.Type != protocol.EventSubscriberOverflow {
		t.Fatalf("overflow frame type = %q, want %q", overflowEvent.Type, protocol.EventSubscriberOverflow)
	}
	var overflowPayload protocol.SubscriberOverflowPayload
	if err := json.Unmarshal(overflowEvent.Payload, &overflowPayload); err != nil || overflowPayload.Reason == "" {
		t.Fatalf("overflow payload = %+v, err=%v", overflowPayload, err)
	}

	if err := <-gotFast; err != nil {
		t.Fatal(err)
	}

	// Drain any additional frames so the sink catches up, then verify all
	// driver frames arrived verbatim and in order.
	waitFor(t, func() bool {
		return len(sink.snapshot()) == 3+frameCount+1
	}, 5*time.Second, "sink did not receive all frames plus overflow status")
	sinkFrames := sink.snapshot()
	driverIndex := 0
	overflowSeen := 0
	for _, sinkFrame := range sinkFrames {
		eventType := decodeEvent(t, sinkFrame).Type
		switch eventType {
		case protocol.EventSubscriberOverflow:
			overflowSeen++
		case protocol.EventSessionStarted, protocol.EventAttachAck:
		default:
			if driverIndex >= len(frames) || !bytes.Equal(sinkFrame, frames[driverIndex]) {
				t.Fatalf("sink driver frame %d mismatch", driverIndex)
			}
			driverIndex++
		}
	}
	if driverIndex != len(frames) {
		t.Fatalf("sink driver frame count = %d, want %d", driverIndex, len(frames))
	}
	if overflowSeen != 1 {
		t.Fatalf("sink overflow status frame count = %d, want 1", overflowSeen)
	}
}

func TestDriverDeathEmitsErrorThenStoppedAndControlPlaneStaysOpen(t *testing.T) {
	reg, fd, sink := startTestHub(t, DefaultQueueSize)
	sub, err := reg.Attach(context.Background(), 0, "")
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Detach(context.Background(), sub)
	readFrame(t, sub) // attach.ack

	fd.finishWithError(errors.New("child exploded"))

	errorFrame := readFrame(t, sub)
	errorEvent := decodeEvent(t, errorFrame)
	if errorEvent.Type != protocol.EventSessionError {
		t.Fatalf("first death frame type = %q, want %q", errorEvent.Type, protocol.EventSessionError)
	}
	stoppedFrame := readFrame(t, sub)
	stoppedEvent := decodeEvent(t, stoppedFrame)
	if stoppedEvent.Type != protocol.EventSessionStopped {
		t.Fatalf("second death frame type = %q, want %q", stoppedEvent.Type, protocol.EventSessionStopped)
	}
	if stoppedEvent.Seq <= errorEvent.Seq {
		t.Fatalf("control seq did not advance: error=%d stopped=%d", errorEvent.Seq, stoppedEvent.Seq)
	}

	// Existing subscription remains open and new attaches see stopped state.
	select {
	case <-sub.Done():
		t.Fatal("existing subscription Done closed on driver death")
	default:
	}
	late, err := reg.Attach(context.Background(), 0, "")
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Detach(context.Background(), late)
	lateAck := decodeEvent(t, readFrame(t, late))
	var ackPayload protocol.AttachAckPayload
	if err := json.Unmarshal(lateAck.Payload, &ackPayload); err != nil {
		t.Fatal(err)
	}
	if ackPayload.State != protocol.SessionStateStopped {
		t.Fatalf("late attach state = %q, want stopped", ackPayload.State)
	}

	waitFor(t, func() bool {
		return len(sink.snapshot()) >= 5
	}, 2*time.Second, "sink did not receive death frames")
	sinkFrames := sink.snapshot()
	if len(sinkFrames) < 5 {
		t.Fatalf("sink frame count = %d, want >= 5", len(sinkFrames))
	}
}

func TestPromptPathSingleWriter(t *testing.T) {
	reg, fd, _ := startTestHub(t, DefaultQueueSize)
	fd.mu.Lock()
	fd.sendDelay = 20 * time.Millisecond
	fd.mu.Unlock()

	sub1, err := reg.Attach(context.Background(), 0, "")
	if err != nil {
		t.Fatal(err)
	}
	sub2, err := reg.Attach(context.Background(), 0, "")
	if err != nil {
		t.Fatal(err)
	}
	readFrame(t, sub1)
	readFrame(t, sub2)

	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			sub := sub1
			if i%2 == 1 {
				sub = sub2
			}
			frame, err := protocol.MarshalCommand(protocol.CommandPrompt, protocol.PromptPayload{Text: "hi"})
			if err != nil {
				t.Errorf("marshal command: %v", err)
				return
			}
			if err := reg.HandleClientCommand(context.Background(), sub, frame); err != nil {
				t.Errorf("HandleClientCommand: %v", err)
			}
		}(i)
	}
	wg.Wait()

	waitFor(t, func() bool {
		return len(fd.sentFrames()) == 6
	}, 3*time.Second, "driver did not receive all prompts")
	if max := fd.maxConcurrentSends(); max != 1 {
		t.Fatalf("max concurrent driver.Send = %d, want 1", max)
	}
}

func waitFor(t *testing.T, cond func() bool, timeout time.Duration, message string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal(message)
}
