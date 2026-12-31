package pi

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

type frameReader struct {
	t         *testing.T
	frames    <-chan []byte
	sessionID string
	lastSeq   uint64
}

func newFrameReader(t *testing.T, frames <-chan []byte, sessionID string) *frameReader {
	t.Helper()
	return &frameReader{t: t, frames: frames, sessionID: sessionID}
}

func (r *frameReader) next() protocol.Event {
	r.t.Helper()
	select {
	case frame, ok := <-r.frames:
		if !ok {
			r.t.Fatal("frames channel closed while waiting for event")
		}
		var event protocol.Event
		if err := json.Unmarshal(frame, &event); err != nil {
			r.t.Fatalf("decode event frame %q: %v", frame, err)
		}
		if event.V != protocol.Version {
			r.t.Fatalf("event version = %d, want %d", event.V, protocol.Version)
		}
		if event.SessionID != r.sessionID {
			r.t.Fatalf("event session_id = %q, want %q", event.SessionID, r.sessionID)
		}
		if event.Seq <= r.lastSeq {
			r.t.Fatalf("event seq = %d, want > %d", event.Seq, r.lastSeq)
		}
		r.lastSeq = event.Seq
		if event.TS.IsZero() {
			r.t.Fatal("event timestamp is zero")
		}
		return event
	case <-time.After(10 * time.Second):
		r.t.Fatal("timed out waiting for event frame")
		return protocol.Event{}
	}
}

func (r *frameReader) untilAgentEnd() []protocol.Event {
	r.t.Helper()
	var events []protocol.Event
	for {
		event := r.next()
		events = append(events, event)
		if event.Type == protocol.EventAgentEnd {
			return events
		}
	}
}

func eventTypes(events []protocol.Event) []string {
	types := make([]string, len(events))
	for i, event := range events {
		types[i] = event.Type
	}
	return types
}

func hasCapability(capabilities []string, want string) bool {
	for _, capability := range capabilities {
		if capability == want {
			return true
		}
	}
	return false
}

func sendNormalizedPrompt(t *testing.T, process interface {
	Send(context.Context, []byte) error
}, text string) {
	t.Helper()
	frame, err := protocol.MarshalCommand(protocol.CommandPrompt, protocol.PromptPayload{Text: text})
	if err != nil {
		t.Fatal(err)
	}
	if err := process.Send(context.Background(), frame); err != nil {
		t.Fatalf("send prompt: %v", err)
	}
}

func sendNormalizedSteer(t *testing.T, process interface {
	Send(context.Context, []byte) error
}, text string) {
	t.Helper()
	frame, err := protocol.MarshalCommand(protocol.CommandSteer, protocol.SteerPayload{Text: text})
	if err != nil {
		t.Fatal(err)
	}
	if err := process.Send(context.Background(), frame); err != nil {
		t.Fatalf("send steer: %v", err)
	}
}

func sendNormalizedAbort(t *testing.T, process interface {
	Send(context.Context, []byte) error
}) {
	t.Helper()
	frame, err := protocol.MarshalCommand(protocol.CommandAbort, protocol.AbortPayload{})
	if err != nil {
		t.Fatal(err)
	}
	if err := process.Send(context.Background(), frame); err != nil {
		t.Fatalf("send abort: %v", err)
	}
}

func TestResolveBinaryAndVersionProbe(t *testing.T) {
	dir := t.TempDir()
	writeExecutable := func(name, body string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(body), 0o700); err != nil { // #nosec G306 -- test helper executable.
			t.Fatal(err)
		}
		return path
	}

	piPath := writeExecutable("pi", "#!/bin/sh\necho 1.11.0\n")
	piBoltPath := writeExecutable("pi-bolt", "#!/bin/sh\necho 'Pi-Bolt 1.6.0, Pi 1.10.0, linux-x64, JIT off'\n")
	t.Setenv("PATH", dir)

	resolved, err := ResolveBinary("")
	if err != nil {
		t.Fatal(err)
	}
	if resolved != piBoltPath {
		t.Fatalf("resolved = %q, want pi-bolt preferred: %q", resolved, piBoltPath)
	}
	resolved, err = ResolveBinary("pi-bolt")
	if err != nil {
		t.Fatal(err)
	}
	if resolved != piBoltPath {
		t.Fatalf("resolved pi-bolt = %q, want %q", resolved, piBoltPath)
	}
	if _, err := ResolveBinary("missing-pi-binary"); err == nil {
		t.Fatal("ResolveBinary accepted missing explicit binary")
	}

	if err := os.Remove(piBoltPath); err != nil {
		t.Fatal(err)
	}
	resolved, err = ResolveBinary("")
	if err != nil {
		t.Fatal(err)
	}
	if resolved != piPath {
		t.Fatalf("fallback resolved = %q, want %q", resolved, piPath)
	}

	if err := os.Remove(piPath); err != nil {
		t.Fatal(err)
	}
	if _, err := ResolveBinary(""); err == nil {
		t.Fatal("ResolveBinary succeeded with empty PATH")
	}

	ctx := context.Background()
	version, err := ProbeVersion(ctx, writeExecutable("version-ok", "#!/bin/sh\necho 1.11.0\n"))
	if err != nil || version != "1.11.0" {
		t.Fatalf("ProbeVersion version=%q err=%v", version, err)
	}
	version, err = ProbeVersion(ctx, writeExecutable("version-bolt", "#!/bin/sh\necho 'Pi-Bolt 1.6.0, Pi 1.10.0, linux-x64'\n"))
	if err != nil || version != "1.10.0" {
		t.Fatalf("ProbeVersion pi-bolt version=%q err=%v", version, err)
	}
	if _, err := ProbeVersion(ctx, writeExecutable("version-old", "#!/bin/sh\necho 1.9.9\n")); err == nil || !strings.Contains(err.Error(), "below minimum") {
		t.Fatalf("ProbeVersion old err=%v, want below minimum", err)
	}
	if _, err := ProbeVersion(ctx, writeExecutable("version-garbage", "#!/bin/sh\necho nope\n")); err == nil {
		t.Fatal("ProbeVersion accepted garbage version")
	}

	cases := map[string]string{
		"1.11.0\n": "1.11.0",
		"Pi-Bolt 1.6.0, Pi 1.10.0, linux-x64-baseline, JIT off\n": "1.10.0",
		"v1.10.1": "1.10.1",
	}
	for input, want := range cases {
		got, err := checkVersionOutput(input)
		if err != nil || got != want {
			t.Fatalf("checkVersionOutput(%q) = %q, %v; want %q", input, got, err, want)
		}
	}
}

func fakePiWrapper(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	wrapper := filepath.Join(dir, "fake-pi")
	script := "#!/bin/sh\n" +
		"if [ \"$1\" = \"--version\" ]; then\n" +
		"  printf '%s\\n' \"${PIXIP_FAKE_PI_VERSION:-1.11.0}\"\n" +
		"  exit 0\n" +
		"fi\n" +
		"exec \"$PIXIP_FAKE_PI_TEST_BIN\" -test.run=^TestFakePiProcess$\n"
	if err := os.WriteFile(wrapper, []byte(script), 0o700); err != nil { // #nosec G306 -- test helper executable.
		t.Fatal(err)
	}
	return wrapper
}

func fakePiEnv(version string) []string {
	return append(os.Environ(),
		"PIXIP_FAKE_PI_PROCESS=1",
		"PIXIP_FAKE_PI_TEST_BIN="+os.Args[0],
		"PIXIP_FAKE_PI_VERSION="+version,
	)
}

func TestDriverWithFakePiProcess(t *testing.T) {
	const sessionID = "sess-fake-pi"
	binary := fakePiWrapper(t)
	process, err := Start(context.Background(), Config{
		Binary:     binary,
		SessionID:  sessionID,
		SessionDir: filepath.Join(t.TempDir(), "sessions"),
		Env:        fakePiEnv("1.11.0"),
	})
	if err != nil {
		t.Fatal(err)
	}

	reader := newFrameReader(t, process.Frames(), sessionID)
	ready := reader.next()
	if ready.Type != protocol.EventSessionReady {
		t.Fatalf("first event = %q, want %q", ready.Type, protocol.EventSessionReady)
	}
	var readyPayload protocol.SessionReadyPayload
	if err := json.Unmarshal(ready.Payload, &readyPayload); err != nil {
		t.Fatal(err)
	}
	if readyPayload.Driver != DriverName {
		t.Fatalf("ready driver = %q, want %q", readyPayload.Driver, DriverName)
	}
	if !hasCapability(readyPayload.Capabilities, "steer") {
		t.Fatalf("ready capabilities = %v, want steer advertised", readyPayload.Capabilities)
	}

	modelEvent := reader.next()
	if modelEvent.Type != protocol.EventModelChange {
		t.Fatalf("second event = %q, want %q", modelEvent.Type, protocol.EventModelChange)
	}
	var modelPayload protocol.ModelChangePayload
	if err := json.Unmarshal(modelEvent.Payload, &modelPayload); err != nil {
		t.Fatal(err)
	}
	if modelPayload.Provider != "fake-provider" || modelPayload.Model != "fake-model" || modelPayload.Label != "Fake Label" {
		t.Fatalf("model.change = %+v", modelPayload)
	}
	if len(modelEvent.Extension) == 0 {
		t.Fatal("model.change missing preserved pi extension payload")
	}
	thinkingEvent := reader.next()
	if thinkingEvent.Type != protocol.EventThinkingChange {
		t.Fatalf("third event = %q, want %q", thinkingEvent.Type, protocol.EventThinkingChange)
	}
	var thinkingPayload protocol.ThinkingChangePayload
	if err := json.Unmarshal(thinkingEvent.Payload, &thinkingPayload); err != nil {
		t.Fatal(err)
	}
	if thinkingPayload.Level != "medium" {
		t.Fatalf("thinking.change = %+v", thinkingPayload)
	}
	if got := process.SessionFile(); got != "/tmp/fake-session.jsonl" {
		t.Fatalf("SessionFile = %q, want /tmp/fake-session.jsonl", got)
	}

	sendNormalizedPrompt(t, process, "hello")
	events := reader.untilAgentEnd()
	wantTypes := []string{
		protocol.EventMessageStart,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventAgentStart,
		protocol.EventMessageStart,
		protocol.EventThoughtDelta,
		protocol.EventTextDelta,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventToolStart,
		"queue_update",
		protocol.EventToolEnd,
		protocol.EventAgentEnd,
	}
	if got := eventTypes(events); !reflect.DeepEqual(got, wantTypes) {
		t.Fatalf("event types = %v, want %v", got, wantTypes)
	}
	if len(events[4].Extension) == 0 {
		t.Fatal("mapped event is missing preserved extension payload")
	}
	var toolStart protocol.ToolStartPayload
	if err := json.Unmarshal(events[9].Payload, &toolStart); err != nil {
		t.Fatal(err)
	}
	if toolStart.CallID != "call-1" || toolStart.Name != "fake_tool" {
		t.Fatalf("tool.start = %+v", toolStart)
	}
	if len(events[10].Payload) == 0 || len(events[10].Extension) == 0 {
		t.Fatalf("raw unknown event payload/extension empty: %+v", events[10])
	}
	var toolEnd protocol.ToolEndPayload
	if err := json.Unmarshal(events[11].Payload, &toolEnd); err != nil {
		t.Fatal(err)
	}
	if toolEnd.CallID != "call-1" || toolEnd.Status != "ok" || toolEnd.Summary != "tool ok" {
		t.Fatalf("tool.end = %+v", toolEnd)
	}

	sendNormalizedPrompt(t, process, "error")
	errorEvents := reader.untilAgentEnd()
	wantErrorTypes := []string{
		protocol.EventMessageStart,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventAgentStart,
		protocol.EventMessageStart,
		protocol.EventMessageEnd,
		protocol.EventError,
		protocol.EventAgentEnd,
	}
	if got := eventTypes(errorEvents); !reflect.DeepEqual(got, wantErrorTypes) {
		t.Fatalf("error event types = %v, want %v", got, wantErrorTypes)
	}
	var errPayload protocol.ErrorPayload
	if err := json.Unmarshal(errorEvents[6].Payload, &errPayload); err != nil || errPayload.Message != "boom" {
		t.Fatalf("error payload = %+v, err=%v", errPayload, err)
	}
	var agentEnd protocol.AgentEndPayload
	if err := json.Unmarshal(errorEvents[7].Payload, &agentEnd); err != nil || agentEnd.Reason != "error" {
		t.Fatalf("agent.end = %+v, err=%v", agentEnd, err)
	}

	sendNormalizedSteer(t, process, "change course")
	steerEvents := []protocol.Event{reader.next(), reader.next(), reader.next()}
	if got := eventTypes(steerEvents); !reflect.DeepEqual(got, []string{
		protocol.EventMessageStart, protocol.EventTextDelta, protocol.EventMessageEnd,
	}) {
		t.Fatalf("steer event types = %v", got)
	}
	var steerDelta protocol.TextDeltaPayload
	if err := json.Unmarshal(steerEvents[1].Payload, &steerDelta); err != nil || steerDelta.Text != "change course" {
		t.Fatalf("steer delta = %+v, err=%v", steerDelta, err)
	}

	sendNormalizedAbort(t, process)
	abortEvent := reader.next()
	if abortEvent.Type != protocol.EventAgentEnd {
		t.Fatalf("abort event type = %q", abortEvent.Type)
	}
	if err := json.Unmarshal(abortEvent.Payload, &agentEnd); err != nil || agentEnd.Reason != "aborted" {
		t.Fatalf("abort agent.end = %+v, err=%v", agentEnd, err)
	}

	if err := process.Close(); err != nil {
		t.Fatalf("close process: %v", err)
	}
	frame, err := protocol.MarshalCommand(protocol.CommandPrompt, protocol.PromptPayload{Text: "late"})
	if err != nil {
		t.Fatal(err)
	}
	if err := process.Send(context.Background(), frame); err == nil {
		t.Fatal("Send after Close succeeded, want error")
	}
	select {
	case _, ok := <-process.Frames():
		if ok {
			t.Fatal("received unexpected frame after Close")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("frames channel did not close after Close")
	}
	if err := process.Err(); err != nil {
		t.Fatalf("Err after Close = %v, want nil", err)
	}
}

func TestGetStateFailureIsNonFatal(t *testing.T) {
	const sessionID = "sess-fake-pi-get-state-fail"
	process, err := Start(context.Background(), Config{
		Binary:     fakePiWrapper(t),
		SessionID:  sessionID,
		SessionDir: filepath.Join(t.TempDir(), "sessions"),
		Env:        append(fakePiEnv("1.11.0"), "PIXIP_FAKE_GET_STATE_FAIL=1"),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := process.Close(); err != nil {
			t.Errorf("close process: %v", err)
		}
	})

	reader := newFrameReader(t, process.Frames(), sessionID)
	ready := reader.next()
	if ready.Type != protocol.EventSessionReady {
		t.Fatalf("first event = %q, want %q", ready.Type, protocol.EventSessionReady)
	}
	errEvent := reader.next()
	if errEvent.Type != protocol.EventError {
		t.Fatalf("second event = %q, want %q", errEvent.Type, protocol.EventError)
	}
	var errPayload protocol.ErrorPayload
	if err := json.Unmarshal(errEvent.Payload, &errPayload); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(errPayload.Message, "fake get_state failed") {
		t.Fatalf("get_state error = %q", errPayload.Message)
	}
	if got := process.SessionFile(); got != "" {
		t.Fatalf("SessionFile after failed get_state = %q, want empty", got)
	}

	sendNormalizedPrompt(t, process, "hello")
	events := reader.untilAgentEnd()
	if len(events) == 0 || events[len(events)-1].Type != protocol.EventAgentEnd {
		t.Fatalf("session did not continue after get_state failure: %v", eventTypes(events))
	}
}

func TestStartRefusesOldVersion(t *testing.T) {
	t.Setenv("PIXIP_FAKE_PI_VERSION", "1.9.9")
	_, err := Start(context.Background(), Config{
		Binary:    fakePiWrapper(t),
		SessionID: "sess-old",
		Env:       fakePiEnv("1.9.9"),
	})
	if err == nil || !strings.Contains(err.Error(), "below minimum") {
		t.Fatalf("Start old version err=%v, want below minimum", err)
	}
}

type fakeContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type fakeMessage struct {
	Role         string        `json:"role"`
	Content      []fakeContent `json:"content"`
	StopReason   string        `json:"stopReason,omitempty"`
	ErrorMessage string        `json:"errorMessage,omitempty"`
	Timestamp    int64         `json:"timestamp,omitempty"`
}

type fakeRecord struct {
	Type                  string          `json:"type"`
	Message               *fakeMessage    `json:"message,omitempty"`
	AssistantMessageEvent *fakeUpdate     `json:"assistantMessageEvent,omitempty"`
	ToolCallID            string          `json:"toolCallId,omitempty"`
	ToolName              string          `json:"toolName,omitempty"`
	Result                json.RawMessage `json:"result,omitempty"`
	IsError               bool            `json:"isError,omitempty"`
	Aborted               bool            `json:"aborted,omitempty"`
}

type fakeUpdate struct {
	Type  string `json:"type"`
	Delta string `json:"delta"`
}

func fakeWriteJSON[T any](value T) {
	frame, err := json.Marshal(value)
	if err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "marshal fake pi record: %v\n", err)
		os.Exit(2)
	}
	if _, err := fmt.Fprintln(os.Stdout, string(frame)); err != nil {
		os.Exit(2)
	}
}

func TestFakePiProcess(t *testing.T) {
	if os.Getenv("PIXIP_FAKE_PI_PROCESS") != "1" {
		return
	}
	fakePiMain()
	os.Exit(0)
}

func fakePiMain() {
	writeResponse := func(id, command string, data json.RawMessage) {
		fakeWriteJSON(piResponse{ID: id, Type: "response", Command: command, Success: true, Data: data})
	}
	writeRaw := func(line string) {
		if _, err := fmt.Fprintln(os.Stdout, line); err != nil {
			os.Exit(2)
		}
	}

	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 16*1024), 1024*1024)
	for scanner.Scan() {
		var command struct {
			ID      string `json:"id"`
			Type    string `json:"type"`
			Message string `json:"message"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &command); err != nil {
			continue
		}
		switch command.Type {
		case "get_state":
			if os.Getenv("PIXIP_FAKE_GET_STATE_FAIL") == "1" {
				fakeWriteJSON(piResponse{ID: command.ID, Type: "response", Command: "get_state", Success: false, Error: "fake get_state failed"})
				continue
			}
			writeResponse(command.ID, "get_state", json.RawMessage(`{"model":{"id":"fake-model","provider":"fake-provider","label":"Fake Label"},"thinkingLevel":"medium","sessionFile":"/tmp/fake-session.jsonl","sessionId":"fake-session"}`))
		case "prompt":
			writeResponse(command.ID, "prompt", json.RawMessage(`{"disposition":"started"}`))
			if command.Message == "error" {
				writeRaw(`{"type":"agent_start"}`)
				fakeWriteJSON(fakeRecord{Type: "message_start", Message: &fakeMessage{Role: "assistant", Timestamp: 2001}})
				fakeWriteJSON(fakeRecord{Type: "message_end", Message: &fakeMessage{Role: "assistant", StopReason: "error", ErrorMessage: "boom", Timestamp: 2001}})
				writeRaw(`{"type":"agent_settled","aborted":false}`)
				continue
			}
			writeRaw(`{"type":"agent_start"}`)
			writeRaw(`{"type":"turn_start"}`)
			fakeWriteJSON(fakeRecord{Type: "message_start", Message: &fakeMessage{Role: "system"}})
			fakeWriteJSON(fakeRecord{Type: "message_end", Message: &fakeMessage{Role: "system"}})
			fakeWriteJSON(fakeRecord{Type: "message_start", Message: &fakeMessage{Role: "user", Content: []fakeContent{{Type: "text", Text: command.Message}}, Timestamp: 1000}})
			fakeWriteJSON(fakeRecord{Type: "message_end", Message: &fakeMessage{Role: "user", Timestamp: 1000}})
			fakeWriteJSON(fakeRecord{Type: "message_start", Message: &fakeMessage{Role: "assistant", Timestamp: 1001}})
			fakeWriteJSON(fakeRecord{Type: "message_update", AssistantMessageEvent: &fakeUpdate{Type: "thinking_delta", Delta: "think"}})
			fakeWriteJSON(fakeRecord{Type: "message_update", AssistantMessageEvent: &fakeUpdate{Type: "text_delta", Delta: "hello "}})
			fakeWriteJSON(fakeRecord{Type: "message_update", AssistantMessageEvent: &fakeUpdate{Type: "text_delta", Delta: "world"}})
			fakeWriteJSON(fakeRecord{Type: "message_end", Message: &fakeMessage{Role: "assistant", StopReason: "stop", Timestamp: 1001}})
			writeRaw(`{"type":"tool_execution_start","toolCallId":"call-1","toolName":"fake_tool","args":{}}`)
			writeRaw(`{"type":"queue_update","steering":[],"followUp":[]}`)
			writeRaw(`{"type":"tool_execution_end","toolCallId":"call-1","toolName":"fake_tool","result":{"content":[{"type":"text","text":"tool ok"}]},"isError":false}`)
			writeRaw(`{"type":"agent_end","messages":[],"willRetry":false}`)
			writeRaw(`{"type":"agent_settled","aborted":false}`)
		case "steer":
			writeResponse(command.ID, "steer", json.RawMessage(`{"disposition":"queued"}`))
			fakeWriteJSON(fakeRecord{Type: "message_start", Message: &fakeMessage{Role: "user", Content: []fakeContent{{Type: "text", Text: command.Message}}, Timestamp: 3001}})
			fakeWriteJSON(fakeRecord{Type: "message_end", Message: &fakeMessage{Role: "user", Timestamp: 3001}})
		case "abort":
			writeRaw(`{"type":"agent_settled","aborted":true}`)
			writeResponse(command.ID, "abort", json.RawMessage(`{}`))
		}
	}
}
