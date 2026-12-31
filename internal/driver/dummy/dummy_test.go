package dummy

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/driver"
	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

type frameReader struct {
	t         *testing.T
	frames    <-chan []byte
	sessionID string
	lastSeq   uint64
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
	case <-time.After(2 * time.Second):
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

func sendPrompt(t *testing.T, process driver.Process, text string) {
	t.Helper()
	frame, err := protocol.MarshalCommand(protocol.CommandPrompt, protocol.PromptPayload{Text: text})
	if err != nil {
		t.Fatal(err)
	}
	if err := process.Send(context.Background(), frame); err != nil {
		t.Fatalf("send prompt: %v", err)
	}
}

func scriptedTestScript() *Script {
	return &Script{
		Turns: []Turn{
			{
				Actions: []Action{
					{Kind: ActionSay, Text: "hello "},
					{Kind: ActionThink, Text: "hmm"},
					{Kind: ActionToolStart, Name: "shell", Title: "Run"},
					{Kind: ActionSay, Text: "between"},
					{Kind: ActionToolEnd, Status: "error", Summary: "boom"},
					{Kind: ActionError, Message: "warn"},
					{Kind: ActionRaw, Event: "custom.event", Payload: json.RawMessage(`{"k":"v"}`)},
					{Kind: ActionRaw, Event: "custom.empty"},
					{Kind: ActionSleep, Duration: time.Millisecond},
					{Kind: ActionSay, Text: "after error"},
				},
			},
			{
				Actions: []Action{
					{Kind: ActionSay, Text: "before fail"},
					{Kind: ActionFail},
					{Kind: ActionSay, Text: "after fail"},
				},
			},
		},
	}
}

func assertScriptedTurnOne(t *testing.T, events []protocol.Event, prompt string) {
	t.Helper()
	wantTypes := []string{
		protocol.EventMessageStart,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventAgentStart,
		protocol.EventMessageStart,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventThoughtDelta,
		protocol.EventToolStart,
		protocol.EventMessageStart,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventToolEnd,
		protocol.EventError,
		"custom.event",
		"custom.empty",
		protocol.EventMessageStart,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventAgentEnd,
	}
	if got := eventTypes(events); !reflect.DeepEqual(got, wantTypes) {
		t.Fatalf("event types = %v, want %v", got, wantTypes)
	}

	assertMessage := func(event protocol.Event, messageID, role string) {
		t.Helper()
		var payload protocol.MessageStartPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			t.Fatalf("decode message.start: %v", err)
		}
		if payload.MessageID != messageID || payload.Role != role {
			t.Fatalf("message.start = %+v, want id=%s role=%s", payload, messageID, role)
		}
	}
	assertText := func(event protocol.Event, messageID, text string) {
		t.Helper()
		var payload protocol.TextDeltaPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			t.Fatalf("decode text.delta: %v", err)
		}
		if payload.MessageID != messageID || payload.Text != text {
			t.Fatalf("text.delta = %+v, want id=%s text=%q", payload, messageID, text)
		}
	}
	assertMessageEnd := func(event protocol.Event, messageID string) {
		t.Helper()
		var payload protocol.MessageEndPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			t.Fatalf("decode message.end: %v", err)
		}
		if payload.MessageID != messageID {
			t.Fatalf("message.end id = %q, want %q", payload.MessageID, messageID)
		}
	}

	assertMessage(events[0], "u-1", "user")
	assertText(events[1], "u-1", prompt)
	assertMessageEnd(events[2], "u-1")
	var agentStart protocol.AgentStartPayload
	if err := json.Unmarshal(events[3].Payload, &agentStart); err != nil || agentStart.TurnID != "turn-1" {
		t.Fatalf("agent.start = %+v, err=%v", agentStart, err)
	}
	assertMessage(events[4], "a-1-1", "assistant")
	assertText(events[5], "a-1-1", "hello ")
	assertMessageEnd(events[6], "a-1-1")
	var thought protocol.ThoughtDeltaPayload
	if err := json.Unmarshal(events[7].Payload, &thought); err != nil || thought.MessageID != "t-1-2" || thought.Text != "hmm" {
		t.Fatalf("thought.delta = %+v, err=%v", thought, err)
	}
	var toolStart protocol.ToolStartPayload
	if err := json.Unmarshal(events[8].Payload, &toolStart); err != nil {
		t.Fatalf("decode tool.start: %v", err)
	}
	if toolStart != (protocol.ToolStartPayload{CallID: "c-1-3", Name: "shell", Title: "Run"}) {
		t.Fatalf("tool.start = %+v", toolStart)
	}
	assertMessage(events[9], "a-1-4", "assistant")
	assertText(events[10], "a-1-4", "between")
	assertMessageEnd(events[11], "a-1-4")
	var toolEnd protocol.ToolEndPayload
	if err := json.Unmarshal(events[12].Payload, &toolEnd); err != nil {
		t.Fatalf("decode tool.end: %v", err)
	}
	if toolEnd != (protocol.ToolEndPayload{CallID: "c-1-3", Status: "error", Summary: "boom"}) {
		t.Fatalf("tool.end = %+v", toolEnd)
	}
	var errPayload protocol.ErrorPayload
	if err := json.Unmarshal(events[13].Payload, &errPayload); err != nil || errPayload.Message != "warn" {
		t.Fatalf("error payload = %+v, err=%v", errPayload, err)
	}
	if string(events[14].Payload) != `{"k":"v"}` {
		t.Fatalf("custom.event payload = %s, want {\"k\":\"v\"}", events[14].Payload)
	}
	if len(events[15].Payload) != 0 {
		t.Fatalf("custom.empty payload = %s, want empty", events[15].Payload)
	}
	assertMessage(events[16], "a-1-10", "assistant")
	assertText(events[17], "a-1-10", "after error")
	assertMessageEnd(events[18], "a-1-10")
	var agentEnd protocol.AgentEndPayload
	if err := json.Unmarshal(events[19].Payload, &agentEnd); err != nil || agentEnd.Reason != "completed" {
		t.Fatalf("agent.end = %+v, err=%v", agentEnd, err)
	}
}

func assertFailTurnTwo(t *testing.T, events []protocol.Event, prompt string) {
	t.Helper()
	wantTypes := []string{
		protocol.EventMessageStart,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventAgentStart,
		protocol.EventMessageStart,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventAgentEnd,
	}
	if got := eventTypes(events); !reflect.DeepEqual(got, wantTypes) {
		t.Fatalf("event types = %v, want %v", got, wantTypes)
	}
	var userDelta protocol.TextDeltaPayload
	if err := json.Unmarshal(events[1].Payload, &userDelta); err != nil || userDelta.Text != prompt {
		t.Fatalf("user delta = %+v, err=%v", userDelta, err)
	}
	var agentEnd protocol.AgentEndPayload
	if err := json.Unmarshal(events[7].Payload, &agentEnd); err != nil || agentEnd.Reason != "error" {
		t.Fatalf("agent.end = %+v, err=%v", agentEnd, err)
	}
}

func TestInProcessScriptedTurnsAndClose(t *testing.T) {
	const sessionID = "sess-in-process"
	process, err := NewProcess(context.Background(), sessionID, 0, scriptedTestScript())
	if err != nil {
		t.Fatal(err)
	}

	reader := &frameReader{t: t, frames: process.Frames(), sessionID: sessionID}
	ready := reader.next()
	if ready.Type != protocol.EventSessionReady {
		t.Fatalf("first event type = %q, want %q", ready.Type, protocol.EventSessionReady)
	}
	var readyPayload protocol.SessionReadyPayload
	if err := json.Unmarshal(ready.Payload, &readyPayload); err != nil {
		t.Fatal(err)
	}
	if readyPayload.Driver != "dummy" {
		t.Fatalf("ready driver = %q", readyPayload.Driver)
	}

	sendPrompt(t, process, "hello")
	assertScriptedTurnOne(t, reader.untilAgentEnd(), "hello")

	sendPrompt(t, process, "fail this")
	assertFailTurnTwo(t, reader.untilAgentEnd(), "fail this")

	if err := process.Close(); err != nil {
		t.Fatalf("close process: %v", err)
	}
	if err := process.Close(); err != nil {
		t.Fatalf("second close process: %v", err)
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
		t.Fatalf("process Err after Close = %v, want nil", err)
	}
}

func sendSteer(t *testing.T, process driver.Process, text string) {
	t.Helper()
	frame, err := protocol.MarshalCommand(protocol.CommandSteer, protocol.SteerPayload{Text: text})
	if err != nil {
		t.Fatal(err)
	}
	if err := process.Send(context.Background(), frame); err != nil {
		t.Fatalf("send steer: %v", err)
	}
}

func TestDummyCapabilitiesControlSteerSupport(t *testing.T) {
	t.Run("advertises steer and runs steered input", func(t *testing.T) {
		const sessionID = "sess-dummy-steer"
		process, err := NewProcessWithConfig(context.Background(), Config{
			SessionID:    sessionID,
			Capabilities: []string{"prompt", "stream", "steer"},
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := process.Close(); err != nil {
				t.Errorf("close process: %v", err)
			}
		})

		reader := &frameReader{t: t, frames: process.Frames(), sessionID: sessionID}
		ready := reader.next()
		if ready.Type != protocol.EventSessionReady {
			t.Fatalf("first event type = %q, want %q", ready.Type, protocol.EventSessionReady)
		}
		var readyPayload protocol.SessionReadyPayload
		if err := json.Unmarshal(ready.Payload, &readyPayload); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(readyPayload.Capabilities, []string{"prompt", "stream", "steer"}) {
			t.Fatalf("ready capabilities = %v, want steer advertised", readyPayload.Capabilities)
		}

		sendSteer(t, process, "change course")
		events := reader.untilAgentEnd()
		if len(events) == 0 {
			t.Fatal("steer produced no turn events")
		}
		var userStart, userDelta string
		var assistantDeltas []string
		for _, event := range events {
			switch event.Type {
			case protocol.EventMessageStart:
				var payload protocol.MessageStartPayload
				if err := json.Unmarshal(event.Payload, &payload); err != nil {
					t.Fatal(err)
				}
				if payload.Role == "user" {
					userStart = payload.MessageID
				}
			case protocol.EventTextDelta:
				var payload protocol.TextDeltaPayload
				if err := json.Unmarshal(event.Payload, &payload); err != nil {
					t.Fatal(err)
				}
				if payload.MessageID == userStart {
					userDelta = payload.Text
				}
				if strings.HasPrefix(payload.MessageID, "a-") {
					assistantDeltas = append(assistantDeltas, payload.Text)
				}
			}
		}
		if userDelta != "change course" {
			t.Fatalf("steered user text = %q, want change course", userDelta)
		}
		if !strings.Contains(strings.Join(assistantDeltas, "|"), "You said: change course") {
			t.Fatalf("steered assistant deltas = %v", assistantDeltas)
		}
	})

	t.Run("omitting steer rejects steer commands", func(t *testing.T) {
		const sessionID = "sess-dummy-no-steer"
		process, err := NewProcessWithConfig(context.Background(), Config{
			SessionID:    sessionID,
			Capabilities: []string{"prompt", "stream"},
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := process.Close(); err != nil {
				t.Errorf("close process: %v", err)
			}
		})

		reader := &frameReader{t: t, frames: process.Frames(), sessionID: sessionID}
		ready := reader.next()
		if ready.Type != protocol.EventSessionReady {
			t.Fatalf("first event type = %q, want %q", ready.Type, protocol.EventSessionReady)
		}
		var readyPayload protocol.SessionReadyPayload
		if err := json.Unmarshal(ready.Payload, &readyPayload); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(readyPayload.Capabilities, []string{"prompt", "stream"}) {
			t.Fatalf("ready capabilities = %v, want steer omitted", readyPayload.Capabilities)
		}

		sendSteer(t, process, "not supported")
		event := reader.next()
		if event.Type != protocol.EventError {
			t.Fatalf("steer without capability event type = %q, want %q", event.Type, protocol.EventError)
		}
		var payload protocol.ErrorPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(payload.Message, "unsupported command") {
			t.Fatalf("steer without capability error = %q", payload.Message)
		}
	})
}

func TestProcessEchoFallbackAfterScriptExhaustion(t *testing.T) {
	const sessionID = "sess-fallback"
	script := &Script{Turns: []Turn{{Actions: []Action{{Kind: ActionSay, Text: "scripted response"}}}}}
	process, err := NewProcess(context.Background(), sessionID, 0, script)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := process.Close(); err != nil {
			t.Errorf("close process: %v", err)
		}
	})
	reader := &frameReader{t: t, frames: process.Frames(), sessionID: sessionID}
	if ready := reader.next(); ready.Type != protocol.EventSessionReady {
		t.Fatalf("first event type = %q", ready.Type)
	}

	sendPrompt(t, process, "first")
	firstEvents := reader.untilAgentEnd()
	foundScripted := false
	for _, event := range firstEvents {
		if event.Type != protocol.EventTextDelta {
			continue
		}
		var payload protocol.TextDeltaPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			t.Fatal(err)
		}
		if payload.MessageID == "a-1-1" && payload.Text == "scripted response" {
			foundScripted = true
		}
	}
	if !foundScripted {
		t.Fatal("first turn did not contain scripted response")
	}

	sendPrompt(t, process, "second")
	secondEvents := reader.untilAgentEnd()
	var texts []string
	var toolNames []string
	for _, event := range secondEvents {
		switch event.Type {
		case protocol.EventTextDelta:
			var payload protocol.TextDeltaPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				t.Fatal(err)
			}
			texts = append(texts, payload.Text)
		case protocol.EventToolStart:
			var payload protocol.ToolStartPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				t.Fatal(err)
			}
			toolNames = append(toolNames, payload.Name)
		}
	}
	joined := strings.Join(texts, "|")
	if !strings.Contains(joined, "You said: second") || !strings.Contains(joined, "Dummy turn complete.") {
		t.Fatalf("echo fallback texts = %q", joined)
	}
	if len(toolNames) != 1 || toolNames[0] != "dummy.echo" {
		t.Fatalf("echo fallback tool names = %v", toolNames)
	}
}

func TestScriptJSONRoundTripAndUnknownKindRejection(t *testing.T) {
	script := &Script{Turns: []Turn{{
		Actions: []Action{
			{Kind: ActionSay, Text: "hi"},
			{Kind: ActionThink, Text: "thought"},
			{Kind: ActionToolStart, Name: "tool", Title: "Title"},
			{Kind: ActionToolEnd, CallID: "c-1-3", Status: "ok", Summary: "done"},
			{Kind: ActionError, Message: "oops"},
			{Kind: ActionFail},
			{Kind: ActionRaw, Event: "custom.event", Payload: json.RawMessage(`{"a":1}`)},
			{Kind: ActionSleep, Duration: 5 * time.Millisecond},
		},
	}}}
	data, err := json.Marshal(script)
	if err != nil {
		t.Fatal(err)
	}
	var decoded Script
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(script, &decoded) {
		t.Fatalf("round-trip script = %+v, want %+v", decoded, script)
	}

	var bad Script
	err = json.Unmarshal([]byte(`{"turns":[{"actions":[{"kind":"not-an-action"}]}]}`), &bad)
	if err == nil {
		t.Fatal("unmarshal unknown action kind succeeded, want error")
	}
	if !strings.Contains(err.Error(), "unknown action kind") {
		t.Fatalf("unknown kind error = %v", err)
	}
	if _, err := NewProcess(context.Background(), "sess-bad", 0, &Script{Turns: []Turn{{Actions: []Action{{Kind: "bogus"}}}}}); err == nil {
		t.Fatal("NewProcess accepted unknown action kind")
	}
}

func TestDummyHelperProcess(t *testing.T) {
	if os.Getenv("PIXIP_DUMMY_HELPER") != "1" {
		return
	}
	sessionID := os.Getenv("PIXIP_DUMMY_SESSION_ID")
	var script *Script
	if raw := os.Getenv("PIXIP_DUMMY_SCRIPT"); raw != "" {
		var decoded Script
		if err := json.Unmarshal([]byte(raw), &decoded); err != nil {
			fmt.Fprintf(os.Stderr, "decode helper script: %v\n", err)
			os.Exit(2)
		}
		script = &decoded
	}
	delayMS, err := strconv.Atoi(os.Getenv("PIXIP_DUMMY_DELAY_MS"))
	if err != nil {
		delayMS = 0
	}
	if err := Run(context.Background(), os.Stdin, os.Stdout, sessionID, time.Duration(delayMS)*time.Millisecond, script); err != nil {
		fmt.Fprintf(os.Stderr, "run dummy: %v\n", err)
		os.Exit(1)
	}
	os.Exit(0)
}

func TestSubprocessDriverPath(t *testing.T) {
	const sessionID = "sess-subprocess"
	scriptJSON, err := json.Marshal(scriptedTestScript())
	if err != nil {
		t.Fatal(err)
	}
	var stderr bytes.Buffer
	env := append(os.Environ(),
		"PIXIP_DUMMY_HELPER=1",
		"PIXIP_DUMMY_SESSION_ID="+sessionID,
		"PIXIP_DUMMY_SCRIPT="+string(scriptJSON),
		"PIXIP_DUMMY_DELAY_MS=0",
	)
	process, err := driver.Start(context.Background(), driver.Config{
		Path:   os.Args[0],
		Args:   []string{"-test.run=^TestDummyHelperProcess$"},
		Env:    env,
		Stderr: &stderr,
	})
	if err != nil {
		t.Fatal(err)
	}

	reader := &frameReader{t: t, frames: process.Frames(), sessionID: sessionID}
	ready := reader.next()
	if ready.Type != protocol.EventSessionReady {
		t.Fatalf("first event type = %q", ready.Type)
	}
	sendPrompt(t, process, "hello subprocess")
	assertScriptedTurnOne(t, reader.untilAgentEnd(), "hello subprocess")

	sendPrompt(t, process, "fail subprocess")
	assertFailTurnTwo(t, reader.untilAgentEnd(), "fail subprocess")

	if err := process.Close(); err != nil {
		t.Fatalf("close subprocess: %v", err)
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
		t.Fatalf("frames channel did not close after Close; stderr=%s", stderr.String())
	}
	if err := process.Err(); err != nil {
		t.Fatalf("subprocess Err after Close = %v, want nil; stderr=%s", err, stderr.String())
	}
}
