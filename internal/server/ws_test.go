package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/sloppymcslopperson/pixip/internal/driver"
	"github.com/sloppymcslopperson/pixip/internal/driver/dummy"
	"github.com/sloppymcslopperson/pixip/internal/hub"
	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

type testDriver struct {
	frames chan []byte

	mu        sync.Mutex
	sent      [][]byte
	err       error
	closed    bool
	closeOnce sync.Once
}

func newTestDriver() *testDriver {
	return &testDriver{frames: make(chan []byte, 64)}
}

func (d *testDriver) Frames() <-chan []byte {
	return d.frames
}

func (d *testDriver) Send(ctx context.Context, frame []byte) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed {
		return errors.New("driver closed")
	}
	d.sent = append(d.sent, append([]byte(nil), frame...))
	return nil
}

func (d *testDriver) Close() error {
	d.closeOnce.Do(func() {
		d.mu.Lock()
		d.closed = true
		d.mu.Unlock()
		close(d.frames)
	})
	return nil
}

func (d *testDriver) Err() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.err
}

func (d *testDriver) emit(t *testing.T, frame []byte) {
	t.Helper()
	select {
	case d.frames <- append([]byte(nil), frame...):
	case <-time.After(3 * time.Second):
		t.Fatal("timed out emitting test driver frame")
	}
}

func (d *testDriver) sentFrames() [][]byte {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := make([][]byte, len(d.sent))
	for i, frame := range d.sent {
		out[i] = append([]byte(nil), frame...)
	}
	return out
}

type captureSink struct {
	mu     sync.Mutex
	frames [][]byte
	count  int
}

func (s *captureSink) Append(_ context.Context, frame []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.count++
	if s.frames != nil {
		s.frames = append(s.frames, append([]byte(nil), frame...))
	}
	return nil
}

func (s *captureSink) snapshot() [][]byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([][]byte, len(s.frames))
	for i, frame := range s.frames {
		out[i] = append([]byte(nil), frame...)
	}
	return out
}

func (s *captureSink) frameCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.count
}

func startHubServer(t *testing.T, process driver.Process, sink hub.Sink, configure func(*Config)) (*httptest.Server, *hub.Registry) {
	t.Helper()
	reg, err := hub.New(context.Background(), hub.Config{
		SessionID: "sess-server-test",
		Process:   process,
		Sink:      sink,
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{
		DataDir:  t.TempDir(),
		Registry: reg,
	}
	if configure != nil {
		configure(&cfg)
	}
	ts := httptest.NewServer(New(cfg))
	t.Cleanup(ts.Close)
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close registry: %v", err)
		}
	})
	return ts, reg
}

func dialWS(ts *httptest.Server, origin string) (*websocket.Conn, *http.Response, error) {
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	opts := &websocket.DialOptions{HTTPHeader: http.Header{}}
	if origin != "" {
		opts.HTTPHeader.Set("Origin", origin)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	return websocket.Dial(ctx, wsURL, opts)
}

func mustDialWS(t *testing.T, ts *httptest.Server, origin string) *websocket.Conn {
	t.Helper()
	conn, resp, err := dialWS(ts, origin) //nolint:bodyclose // coder/websocket documents resp.Body never needs closing.
	if err != nil {
		status := 0
		if resp != nil {
			status = resp.StatusCode
		}
		t.Fatalf("dial websocket: %v (status=%d)", err, status)
	}
	t.Cleanup(func() {
		if err := conn.CloseNow(); err != nil && !errors.Is(err, net.ErrClosed) {
			t.Errorf("close websocket: %v", err)
		}
	})
	return conn
}

func writeWS(t *testing.T, conn *websocket.Conn, data []byte) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatalf("write websocket message: %v", err)
	}
}

func readWSFrame(t *testing.T, conn *websocket.Conn) []byte {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	typ, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read websocket message: %v", err)
	}
	if typ != websocket.MessageText {
		t.Fatalf("message type = %v, want text", typ)
	}
	return data
}

func decodeEvent(t *testing.T, frame []byte) protocol.Event {
	t.Helper()
	var event protocol.Event
	if err := json.Unmarshal(frame, &event); err != nil {
		t.Fatalf("decode event %q: %v", frame, err)
	}
	return event
}

func attachWS(t *testing.T, conn *websocket.Conn, lastSeenSeq uint64) protocol.Event {
	t.Helper()
	frame, err := protocol.MarshalCommand(protocol.CommandAttach, protocol.AttachPayload{LastSeenSeq: lastSeenSeq})
	if err != nil {
		t.Fatal(err)
	}
	writeWS(t, conn, frame)
	ackFrame := readWSFrame(t, conn)
	ack := decodeEvent(t, ackFrame)
	if ack.Type != protocol.EventAttachAck {
		t.Fatalf("attach response type = %q, want %q", ack.Type, protocol.EventAttachAck)
	}
	var payload protocol.AttachAckPayload
	if err := json.Unmarshal(ack.Payload, &payload); err != nil {
		t.Fatalf("decode attach.ack payload: %v", err)
	}
	if payload.SessionID != "sess-server-test" && payload.SessionID != "sess-e2e" {
		t.Fatalf("attach.ack session_id = %q", payload.SessionID)
	}
	return ack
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

func assertOriginRejected(t *testing.T, ts *httptest.Server, origin string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatalf("origin request: %v", err)
	}
	defer func() {
		if err := resp.Body.Close(); err != nil {
			t.Errorf("close response body: %v", err)
		}
	}()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", resp.StatusCode)
	}
}

func TestOriginMatrix(t *testing.T) {
	driverProc := newTestDriver()
	ts, _ := startHubServer(t, driverProc, nil, nil)

	t.Run("missing origin rejected", func(t *testing.T) {
		assertOriginRejected(t, ts, "")
	})

	t.Run("cross origin rejected", func(t *testing.T) {
		assertOriginRejected(t, ts, "http://evil.example")
	})

	t.Run("different port rejected", func(t *testing.T) {
		assertOriginRejected(t, ts, "http://127.0.0.1:1")
	})

	t.Run("malformed origin rejected", func(t *testing.T) {
		assertOriginRejected(t, ts, "not a url")
	})

	t.Run("same origin allowed", func(t *testing.T) {
		conn := mustDialWS(t, ts, ts.URL)
		ack := attachWS(t, conn, 99)
		var payload protocol.AttachAckPayload
		if err := json.Unmarshal(ack.Payload, &payload); err != nil {
			t.Fatal(err)
		}
		if payload.State != protocol.SessionStateRunning {
			t.Fatalf("attach state = %q, want running", payload.State)
		}
	})
}

type recordingProcess struct {
	inner  driver.Process
	frames chan []byte
	raw    chan []byte
}

func newRecordingProcess(inner driver.Process) *recordingProcess {
	rp := &recordingProcess{
		inner:  inner,
		frames: make(chan []byte, 64),
		raw:    make(chan []byte, 256),
	}
	go func() {
		defer close(rp.frames)
		for frame := range inner.Frames() {
			copied := append([]byte(nil), frame...)
			rp.raw <- copied
			rp.frames <- copied
		}
	}()
	return rp
}

func (p *recordingProcess) Frames() <-chan []byte {
	return p.frames
}

func (p *recordingProcess) Send(ctx context.Context, frame []byte) error {
	return p.inner.Send(ctx, frame)
}

func (p *recordingProcess) Close() error {
	return p.inner.Close()
}

func (p *recordingProcess) Err() error {
	return p.inner.Err()
}

func TestEndToEndDummyDriverVerbatimOrder(t *testing.T) {
	const sessionID = "sess-e2e"
	script := &dummy.Script{Turns: []dummy.Turn{{Actions: []dummy.Action{
		{Kind: dummy.ActionSay, Text: "hello "},
		{Kind: dummy.ActionThink, Text: "thinking"},
		{Kind: dummy.ActionToolStart, Name: "tool", Title: "Tool"},
		{Kind: dummy.ActionSay, Text: "world"},
	}}}}
	proc, err := dummy.NewProcess(context.Background(), sessionID, 0, script)
	if err != nil {
		t.Fatal(err)
	}
	recording := newRecordingProcess(proc)
	sink := &captureSink{frames: [][]byte{}}
	reg, err := hub.New(context.Background(), hub.Config{
		SessionID: sessionID,
		Process:   recording,
		Sink:      sink,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close registry: %v", err)
		}
	})
	ts := httptest.NewServer(New(Config{DataDir: t.TempDir(), Registry: reg}))
	t.Cleanup(ts.Close)

	// Consume the boot-time session.ready from both the raw capture and sink
	// so the attach happens after boot frames.
	select {
	case ready := <-recording.raw:
		if decodeEvent(t, ready).Type != protocol.EventSessionReady {
			t.Fatalf("first driver frame type = %q", decodeEvent(t, ready).Type)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for dummy session.ready")
	}
	waitFor(t, func() bool {
		for _, frame := range sink.snapshot() {
			if decodeEvent(t, frame).Type == protocol.EventSessionReady {
				return true
			}
		}
		return false
	}, 3*time.Second, "sink did not receive boot session.ready")

	conn := mustDialWS(t, ts, ts.URL)
	attachWS(t, conn, 123)

	prompt, err := protocol.MarshalCommand(protocol.CommandPrompt, protocol.PromptPayload{Text: "hello"})
	if err != nil {
		t.Fatal(err)
	}
	writeWS(t, conn, prompt)

	var delivered [][]byte
	for {
		frame := readWSFrame(t, conn)
		event := decodeEvent(t, frame)
		switch event.Type {
		case protocol.EventSessionStarted, protocol.EventAttachAck,
			protocol.EventCommandRejected, protocol.EventSubscriberOverflow:
			t.Fatalf("unexpected control frame during prompt: %s", frame)
		case protocol.EventSessionError, protocol.EventSessionStopped:
			t.Fatalf("unexpected session end frame during prompt: %s", frame)
		}
		var raw []byte
		select {
		case raw = <-recording.raw:
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for raw driver frame")
		}
		if !bytes.Equal(frame, raw) {
			t.Fatalf("delivered frame not byte-identical:\n got: %s\nwant: %s", frame, raw)
		}
		delivered = append(delivered, frame)
		if event.Type == protocol.EventAgentEnd {
			break
		}
	}
	if len(delivered) < 10 {
		t.Fatalf("delivered only %d driver frames", len(delivered))
	}

	waitFor(t, func() bool {
		return len(sink.snapshot()) == 3+len(delivered)
	}, 3*time.Second, "sink did not receive all delivered frames")
	sinkFrames := sink.snapshot()
	if len(sinkFrames) != 3+len(delivered) {
		t.Fatalf("sink frame count = %d, want %d", len(sinkFrames), 3+len(delivered))
	}
	for i, frame := range delivered {
		if !bytes.Equal(sinkFrames[3+i], frame) {
			t.Fatalf("sink frame %d is not the delivered frame", i)
		}
	}
}

func TestCommandRejectedAndStreamContinues(t *testing.T) {
	driverProc := newTestDriver()
	ts, _ := startHubServer(t, driverProc, nil, nil)
	conn := mustDialWS(t, ts, ts.URL)
	attachWS(t, conn, 0)

	oversizedText := strings.Repeat("x", hub.MaxClientMessageBytes+64)
	oversized, err := protocol.MarshalCommand(protocol.CommandPrompt, protocol.PromptPayload{Text: oversizedText})
	if err != nil {
		t.Fatal(err)
	}
	badCommands := []struct {
		name string
		raw  []byte
	}{
		{name: "malformed JSON", raw: []byte(`{"v":1,"type":`)},
		{name: "unknown command", raw: []byte(`{"v":1,"type":"bogus"}`)},
		{name: "empty prompt", raw: []byte(`{"v":1,"type":"prompt","payload":{"text":"   "}}`)},
		{name: "oversized message", raw: oversized},
	}
	for _, tc := range badCommands {
		writeWS(t, conn, tc.raw)
		frame := readWSFrame(t, conn)
		event := decodeEvent(t, frame)
		if event.Type != protocol.EventCommandRejected {
			t.Fatalf("%s: response type = %q, want %q", tc.name, event.Type, protocol.EventCommandRejected)
		}
		var payload protocol.CommandRejectedPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil || payload.Reason == "" {
			t.Fatalf("%s: rejected payload = %+v, err=%v", tc.name, payload, err)
		}
	}
	if sent := driverProc.sentFrames(); len(sent) != 0 {
		t.Fatalf("bad commands reached driver: %q", sent)
	}

	valid := []byte(`{"v":1,"type":"prompt","payload":{"text":"hello"}}`)
	writeWS(t, conn, valid)
	waitFor(t, func() bool {
		return len(driverProc.sentFrames()) == 1
	}, 3*time.Second, "valid prompt did not reach driver")
	if got := driverProc.sentFrames()[0]; !bytes.Equal(got, valid) {
		t.Fatalf("driver received %s, want %s", got, valid)
	}

	driverFrame := []byte(`{"v":1,"type":"custom.event","session_id":"sess-server-test","seq":9,"ts":"2026-01-01T00:00:00Z","payload": {"verbatim": true }}`)
	driverProc.emit(t, driverFrame)
	if got := readWSFrame(t, conn); !bytes.Equal(got, driverFrame) {
		t.Fatalf("stream did not continue verbatim: got %s want %s", got, driverFrame)
	}
}

func TestIdleWebSocketOutlivesHTTPServerTimeouts(t *testing.T) {
	driverProc := newTestDriver()
	reg, err := hub.New(context.Background(), hub.Config{
		SessionID: "sess-server-test",
		Process:   driverProc,
	})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewUnstartedServer(New(Config{DataDir: t.TempDir(), Registry: reg}))
	ts.Config.ReadHeaderTimeout = 50 * time.Millisecond
	ts.Config.ReadTimeout = 60 * time.Millisecond
	ts.Config.WriteTimeout = 60 * time.Millisecond
	ts.Config.IdleTimeout = 80 * time.Millisecond
	ts.Start()
	t.Cleanup(ts.Close)
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close registry: %v", err)
		}
	})

	conn := mustDialWS(t, ts, ts.URL)
	attachWS(t, conn, 0)
	time.Sleep(300 * time.Millisecond)

	prompt := []byte(`{"v":1,"type":"prompt","payload":{"text":"after idle"}}`)
	writeWS(t, conn, prompt)
	waitFor(t, func() bool {
		return len(driverProc.sentFrames()) == 1
	}, 3*time.Second, "prompt after idle did not reach driver")

	driverFrame := []byte(`{"v":1,"type":"custom.event","session_id":"sess-server-test","seq":1,"ts":"2026-01-01T00:00:00Z"}`)
	driverProc.emit(t, driverFrame)
	if got := readWSFrame(t, conn); !bytes.Equal(got, driverFrame) {
		t.Fatalf("frame after idle = %s, want %s", got, driverFrame)
	}
}

func TestPingPongKeepaliveAndReaping(t *testing.T) {
	driverProc := newTestDriver()
	ts, _ := startHubServer(t, driverProc, nil, func(cfg *Config) {
		cfg.PingInterval = 40 * time.Millisecond
		cfg.PingTimeout = 40 * time.Millisecond
	})

	t.Run("responsive client stays open", func(t *testing.T) {
		conn := mustDialWS(t, ts, ts.URL)
		attachWS(t, conn, 0)

		frames := make(chan []byte, 16)
		readErr := make(chan error, 1)
		go func() {
			for {
				ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
				typ, data, err := conn.Read(ctx)
				cancel()
				if err != nil {
					readErr <- err
					return
				}
				if typ == websocket.MessageText {
					frames <- data
				}
			}
		}()

		time.Sleep(220 * time.Millisecond)
		select {
		case err := <-readErr:
			t.Fatalf("responsive client closed early: %v", err)
		default:
		}

		writeWS(t, conn, []byte(`{"v":1,"type":"bogus"}`))
		select {
		case frame := <-frames:
			if event := decodeEvent(t, frame); event.Type != protocol.EventCommandRejected {
				t.Fatalf("response type = %q, want command.rejected", event.Type)
			}
		case err := <-readErr:
			t.Fatalf("responsive client closed before response: %v", err)
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for command.rejected after keepalive")
		}
	})

	t.Run("unresponsive client reaped", func(t *testing.T) {
		conn := mustDialWS(t, ts, ts.URL)
		attachWS(t, conn, 0)
		// Stop reading so pings are never answered.
		time.Sleep(250 * time.Millisecond)
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_, _, err := conn.Read(ctx)
		if err == nil {
			t.Fatal("unresponsive connection still open after missed pongs")
		}
		if errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("read timed out instead of server reaping connection: %v", err)
		}
	})
}

func TestBlockedSubscriberSocketClosedOthersUnaffected(t *testing.T) {
	driverProc := newTestDriver()
	sink := &captureSink{} // count-only, frames is nil
	ts, _ := startHubServer(t, driverProc, sink, nil)

	slow := mustDialWS(t, ts, ts.URL)
	attachWS(t, slow, 0)
	fast := mustDialWS(t, ts, ts.URL)
	attachWS(t, fast, 0)

	const frameSize = 16 * 1024
	payload := strings.Repeat("y", frameSize)
	frame, err := protocol.MarshalEvent("sess-server-test", 1, "chunk", struct {
		Data string `json:"data"`
	}{Data: payload})
	if err != nil {
		t.Fatal(err)
	}
	const frameCount = 1200

	fastDone := make(chan error, 1)
	go func() {
		for i := 0; i < frameCount; i++ {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			typ, data, readErr := fast.Read(ctx)
			cancel()
			if readErr != nil {
				fastDone <- fmt.Errorf("fast subscriber read %d: %w", i, readErr)
				return
			}
			if typ != websocket.MessageText || !bytes.Equal(data, frame) {
				fastDone <- fmt.Errorf("fast subscriber frame %d mismatch", i)
				return
			}
		}
		fastDone <- nil
	}()

	for i := 0; i < frameCount; i++ {
		driverProc.emit(t, frame)
		// Pace the burst so the fast subscriber's writer keeps up while the
		// slow subscriber's socket stays blocked and its queue overflows.
		time.Sleep(time.Millisecond)
	}

	select {
	case err := <-fastDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("fast subscriber did not receive all frames")
	}
	waitFor(t, func() bool {
		return sink.frameCount() == 3+frameCount+1
	}, 10*time.Second, "sink did not receive all frames and overflow status")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	closed := false
	for {
		_, _, err := slow.Read(ctx)
		if err != nil {
			if errors.Is(err, context.DeadlineExceeded) {
				t.Fatal("slow subscriber socket was not closed")
			}
			closed = true
			break
		}
	}
	if !closed {
		t.Fatal("slow subscriber socket remained open")
	}
}
