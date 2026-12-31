package pi

import (
	"bytes"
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

type scriptedToolCall struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
}

type scriptedResponse struct {
	Text      []string           `json:"text,omitempty"`
	Thinking  []string           `json:"thinking,omitempty"`
	ToolCalls []scriptedToolCall `json:"toolCalls,omitempty"`
	Error     string             `json:"error,omitempty"`
	DelayMs   int                `json:"delayMs,omitempty"`
}

func requireRealPi(t *testing.T) string {
	t.Helper()
	binary, err := ResolveBinary("")
	if err != nil {
		t.Skipf("real pi integration skipped: %v", err)
	}
	if _, err := ProbeVersion(context.Background(), binary); err != nil {
		t.Skipf("real pi integration skipped: %v", err)
	}
	return binary
}

func startRealPi(t *testing.T, script []scriptedResponse, extraArgs ...string) (*Process, string) {
	t.Helper()
	binary := requireRealPi(t)
	scriptJSON, err := json.Marshal(script)
	if err != nil {
		t.Fatal(err)
	}
	extPath, err := filepath.Abs(filepath.Join("testdata", "scripted-model.ts"))
	if err != nil {
		t.Fatal(err)
	}
	tmp := t.TempDir()
	args := []string{
		"--agent-dir", filepath.Join(tmp, "agent"),
		"--no-extensions",
		"-e", extPath,
		"--provider", "pixip-scripted",
		"--model", "scripted-1",
		"--offline",
		"--no-skills",
		"--no-prompt-templates",
		"--no-context-files",
		"--no-themes",
	}
	args = append(args, extraArgs...)
	var stderr bytes.Buffer
	sessionID := "sess-real-pi"
	env := append(os.Environ(), "PIXIP_PI_SCRIPT="+string(scriptJSON))
	process, err := Start(context.Background(), Config{
		Binary:     binary,
		SessionID:  sessionID,
		SessionDir: filepath.Join(tmp, "sessions"),
		Cwd:        tmp,
		Args:       args,
		Env:        env,
		Stderr:     &stderr,
	})
	if err != nil {
		t.Fatalf("start real pi (stderr=%s): %v", stderr.String(), err)
	}
	t.Cleanup(func() {
		if err := process.Close(); err != nil {
			t.Errorf("close real pi: %v (stderr=%s)", err, stderr.String())
		}
	})
	return process, sessionID
}

func readReady(t *testing.T, reader *frameReader) {
	t.Helper()
	ready := reader.next()
	if ready.Type != protocol.EventSessionReady {
		t.Fatalf("first event = %q, want %q", ready.Type, protocol.EventSessionReady)
	}
	var payload protocol.SessionReadyPayload
	if err := json.Unmarshal(ready.Payload, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Driver != DriverName {
		t.Fatalf("ready driver = %q, want %q", payload.Driver, DriverName)
	}
	if !hasCapability(payload.Capabilities, "steer") {
		t.Fatalf("ready capabilities = %v, want steer advertised", payload.Capabilities)
	}
	modelEvent := reader.next()
	if modelEvent.Type != protocol.EventModelChange {
		t.Fatalf("event after session.ready = %q, want %q", modelEvent.Type, protocol.EventModelChange)
	}
	var modelPayload protocol.ModelChangePayload
	if err := json.Unmarshal(modelEvent.Payload, &modelPayload); err != nil {
		t.Fatal(err)
	}
	if modelPayload.Provider != "pixip-scripted" || modelPayload.Model != "scripted-1" {
		t.Fatalf("model.change = %+v, want pixip-scripted/scripted-1", modelPayload)
	}
	if len(modelEvent.Extension) == 0 {
		t.Fatal("model.change missing preserved pi extension payload")
	}
	thinkingEvent := reader.next()
	if thinkingEvent.Type != protocol.EventThinkingChange {
		t.Fatalf("event after model.change = %q, want %q", thinkingEvent.Type, protocol.EventThinkingChange)
	}
	var thinkingPayload protocol.ThinkingChangePayload
	if err := json.Unmarshal(thinkingEvent.Payload, &thinkingPayload); err != nil {
		t.Fatal(err)
	}
	if thinkingPayload.Level == "" {
		t.Fatal("thinking.change level is empty")
	}
	if len(thinkingEvent.Extension) == 0 {
		t.Fatal("thinking.change missing preserved pi extension payload")
	}
}

func TestRealPiPromptTextAndThought(t *testing.T) {
	script := []scriptedResponse{{
		Thinking: []string{"think "},
		Text:     []string{"Hello ", "world"},
	}}
	process, sessionID := startRealPi(t, script, "--no-tools")
	reader := newFrameReader(t, process.Frames(), sessionID)
	readReady(t, reader)

	sendNormalizedPrompt(t, process, "hi there")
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
		protocol.EventAgentEnd,
	}
	if got := eventTypes(events); !reflect.DeepEqual(got, wantTypes) {
		t.Fatalf("event types = %v, want %v", got, wantTypes)
	}
	var userStart protocol.MessageStartPayload
	if err := json.Unmarshal(events[0].Payload, &userStart); err != nil {
		t.Fatal(err)
	}
	if userStart.Role != "user" || userStart.MessageID != "u-1" {
		t.Fatalf("user message.start = %+v", userStart)
	}
	var userDelta protocol.TextDeltaPayload
	if err := json.Unmarshal(events[1].Payload, &userDelta); err != nil || userDelta.Text != "hi there" {
		t.Fatalf("user text.delta = %+v, err=%v", userDelta, err)
	}
	if len(events[3].Extension) == 0 {
		t.Fatal("agent.start missing preserved pi extension payload")
	}
	var agentStart protocol.AgentStartPayload
	if err := json.Unmarshal(events[3].Payload, &agentStart); err != nil || agentStart.TurnID != "turn-1" {
		t.Fatalf("agent.start = %+v, err=%v", agentStart, err)
	}
	var thought protocol.ThoughtDeltaPayload
	if err := json.Unmarshal(events[5].Payload, &thought); err != nil || thought.Text != "think " {
		t.Fatalf("thought.delta = %+v, err=%v", thought, err)
	}
	var text1, text2 protocol.TextDeltaPayload
	if err := json.Unmarshal(events[6].Payload, &text1); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(events[7].Payload, &text2); err != nil {
		t.Fatal(err)
	}
	if text1.Text != "Hello " || text2.Text != "world" || text1.MessageID != text2.MessageID {
		t.Fatalf("text deltas = %+v %+v", text1, text2)
	}
	if strings.HasPrefix(text1.MessageID, "u-") || !strings.HasPrefix(text1.MessageID, "a-") {
		t.Fatalf("assistant message id = %q", text1.MessageID)
	}
	var agentEnd protocol.AgentEndPayload
	if err := json.Unmarshal(events[9].Payload, &agentEnd); err != nil || agentEnd.Reason != "completed" {
		t.Fatalf("agent.end = %+v, err=%v", agentEnd, err)
	}
}

func TestRealPiSteerMidRun(t *testing.T) {
	script := []scriptedResponse{
		{Text: []string{"one ", "two ", "three", "four"}, DelayMs: 250},
		{Text: []string{"steered reply"}},
	}
	process, sessionID := startRealPi(t, script, "--no-tools")
	reader := newFrameReader(t, process.Frames(), sessionID)
	readReady(t, reader)

	sendNormalizedPrompt(t, process, "start")
	var events []protocol.Event
	sentSteer := false
	for {
		event := reader.next()
		events = append(events, event)
		if !sentSteer && event.Type == protocol.EventTextDelta {
			var delta protocol.TextDeltaPayload
			if err := json.Unmarshal(event.Payload, &delta); err == nil && delta.Text == "one " {
				sendNormalizedSteer(t, process, "change course")
				sentSteer = true
			}
		}
		if event.Type == protocol.EventAgentEnd {
			break
		}
	}
	if !sentSteer {
		t.Fatal("never observed first streamed delta to trigger steer")
	}

	var sawQueueUpdate bool
	var sawSteeredReply bool
	var steerUserStartIndex = -1
	var firstAssistantEndIndex = -1
	for index, event := range events {
		switch event.Type {
		case "queue_update":
			sawQueueUpdate = true
			if len(event.Extension) == 0 {
				t.Fatal("queue_update missing extension payload")
			}
		case protocol.EventTextDelta:
			var delta protocol.TextDeltaPayload
			if err := json.Unmarshal(event.Payload, &delta); err != nil {
				t.Fatal(err)
			}
			if delta.Text == "steered reply" {
				sawSteeredReply = true
			}
		case protocol.EventMessageStart:
			var payload protocol.MessageStartPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				t.Fatal(err)
			}
			if payload.Role == "user" && payload.MessageID != "u-1" {
				steerUserStartIndex = index
			}
		case protocol.EventMessageEnd:
			var payload protocol.MessageEndPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				t.Fatal(err)
			}
			if firstAssistantEndIndex == -1 && strings.HasPrefix(payload.MessageID, "a-") {
				firstAssistantEndIndex = index
			}
		}
	}
	if !sawQueueUpdate {
		t.Fatal("steer path did not preserve pi queue_update event")
	}
	if !sawSteeredReply {
		t.Fatal("steer path did not produce steered reply")
	}
	if steerUserStartIndex == -1 {
		t.Fatal("steer user message was not normalized")
	}
	if firstAssistantEndIndex == -1 || firstAssistantEndIndex >= steerUserStartIndex {
		t.Fatalf("steer user start index %d not after first assistant end %d", steerUserStartIndex, firstAssistantEndIndex)
	}
	sawSteerText := false
	for _, event := range events {
		if event.Type != protocol.EventTextDelta {
			continue
		}
		var delta protocol.TextDeltaPayload
		if err := json.Unmarshal(event.Payload, &delta); err != nil {
			t.Fatal(err)
		}
		if delta.Text == "change course" && delta.MessageID != "u-1" {
			sawSteerText = true
		}
	}
	if !sawSteerText {
		t.Fatal("steer text delta missing")
	}
}

func TestRealPiAbortMidRun(t *testing.T) {
	script := []scriptedResponse{{
		Text:    []string{"a ", "b ", "c ", "d ", "e ", "f ", "g ", "h"},
		DelayMs: 200,
	}}
	process, sessionID := startRealPi(t, script, "--no-tools")
	reader := newFrameReader(t, process.Frames(), sessionID)
	readReady(t, reader)

	sendNormalizedPrompt(t, process, "go")
	var events []protocol.Event
	triggered := false
	for {
		event := reader.next()
		events = append(events, event)
		if !triggered && event.Type == protocol.EventTextDelta {
			var delta protocol.TextDeltaPayload
			if err := json.Unmarshal(event.Payload, &delta); err == nil && delta.Text == "a " {
				triggered = true
				abortFrame, err := protocol.MarshalCommand(protocol.CommandAbort, protocol.AbortPayload{})
				if err != nil {
					t.Fatal(err)
				}
				abortDone := make(chan error, 1)
				go func() {
					abortDone <- process.Send(context.Background(), abortFrame)
				}()
				defer func() {
					select {
					case err := <-abortDone:
						if err != nil {
							t.Errorf("abort Send error: %v", err)
						}
					case <-time.After(5 * time.Second):
						t.Error("abort Send did not return")
					}
				}()
			}
		}
		if event.Type == protocol.EventAgentEnd {
			break
		}
	}
	if !triggered {
		t.Fatal("never observed first streamed delta to trigger abort")
	}
	last := events[len(events)-1]
	var agentEnd protocol.AgentEndPayload
	if err := json.Unmarshal(last.Payload, &agentEnd); err != nil || agentEnd.Reason != "aborted" {
		t.Fatalf("agent.end = %+v, err=%v", agentEnd, err)
	}
	for _, event := range events {
		if event.Type == protocol.EventError {
			t.Fatalf("unexpected error event on abort: %+v", event)
		}
	}
}

func TestRealPiToolEvents(t *testing.T) {
	toolDir := t.TempDir()
	toolFile := filepath.Join(toolDir, "tool.txt")
	if err := os.WriteFile(toolFile, []byte("hello tool file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	pathJSON, err := json.Marshal(toolFile)
	if err != nil {
		t.Fatal(err)
	}
	args := json.RawMessage(fmt.Sprintf(`{"path":%s}`, pathJSON))
	script := []scriptedResponse{
		{ToolCalls: []scriptedToolCall{{ID: "call_read_1", Name: "read", Arguments: args}}},
		{Text: []string{"tool done"}},
	}
	process, sessionID := startRealPi(t, script)
	reader := newFrameReader(t, process.Frames(), sessionID)
	readReady(t, reader)

	sendNormalizedPrompt(t, process, "read the file")
	events := reader.untilAgentEnd()
	var toolStart *protocol.ToolStartPayload
	var toolEnd *protocol.ToolEndPayload
	foundToolDone := false
	for _, event := range events {
		switch event.Type {
		case protocol.EventToolStart:
			var payload protocol.ToolStartPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				t.Fatal(err)
			}
			copyPayload := payload
			toolStart = &copyPayload
		case protocol.EventToolEnd:
			var payload protocol.ToolEndPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				t.Fatal(err)
			}
			copyPayload := payload
			toolEnd = &copyPayload
		case protocol.EventTextDelta:
			var payload protocol.TextDeltaPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				t.Fatal(err)
			}
			if payload.Text == "tool done" {
				foundToolDone = true
			}
		}
	}
	if toolStart == nil || toolStart.CallID != "call_read_1" || toolStart.Name != "read" {
		t.Fatalf("tool.start = %+v", toolStart)
	}
	if toolEnd == nil || toolEnd.CallID != "call_read_1" || toolEnd.Status != "ok" || !strings.Contains(toolEnd.Summary, "hello tool file") {
		t.Fatalf("tool.end = %+v", toolEnd)
	}
	if !foundToolDone {
		t.Fatal("final assistant text after tool missing")
	}
	last := events[len(events)-1]
	var agentEnd protocol.AgentEndPayload
	if err := json.Unmarshal(last.Payload, &agentEnd); err != nil || agentEnd.Reason != "completed" {
		t.Fatalf("agent.end = %+v, err=%v", agentEnd, err)
	}
}

func TestRealPiProviderError(t *testing.T) {
	script := []scriptedResponse{{Error: "boom"}}
	process, sessionID := startRealPi(t, script, "--no-tools")
	reader := newFrameReader(t, process.Frames(), sessionID)
	readReady(t, reader)

	sendNormalizedPrompt(t, process, "fail")
	events := reader.untilAgentEnd()
	var errorMessage string
	var agentEnd protocol.AgentEndPayload
	for _, event := range events {
		switch event.Type {
		case protocol.EventError:
			var payload protocol.ErrorPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				t.Fatal(err)
			}
			errorMessage = payload.Message
		case protocol.EventAgentEnd:
			if err := json.Unmarshal(event.Payload, &agentEnd); err != nil {
				t.Fatal(err)
			}
		}
	}
	if errorMessage != "boom" {
		t.Fatalf("error message = %q, want boom", errorMessage)
	}
	if agentEnd.Reason != "error" {
		t.Fatalf("agent.end reason = %q, want error", agentEnd.Reason)
	}
}
