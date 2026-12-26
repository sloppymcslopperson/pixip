// Package dummy implements a scripting harness driver for development and tests.
package dummy

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

type emitter struct {
	sessionID string
	w         io.Writer

	mu  sync.Mutex
	seq uint64
}

func emit[T any](em *emitter, typ string, payload T) error {
	em.mu.Lock()
	defer em.mu.Unlock()
	em.seq++
	frame, err := protocol.MarshalEvent(em.sessionID, em.seq, typ, payload)
	if err != nil {
		return fmt.Errorf("marshal %s event: %w", typ, err)
	}
	line := append(append([]byte(nil), frame...), '\n')
	n, err := em.w.Write(line)
	if err != nil {
		return fmt.Errorf("write %s event: %w", typ, err)
	}
	if n != len(line) {
		return fmt.Errorf("write %s event: %w", typ, io.ErrShortWrite)
	}
	return nil
}

// Run serves commands from r as a dummy harness driver until r closes or ctx is cancelled.
func Run(ctx context.Context, r io.Reader, w io.Writer, sessionID string, delay time.Duration) error {
	if sessionID == "" {
		return errors.New("session id is empty")
	}
	if delay < 0 {
		return errors.New("delay must be non-negative")
	}
	em := &emitter{sessionID: sessionID, w: w}
	if err := emit(em, protocol.EventSessionReady, protocol.SessionReadyPayload{
		Driver:       "dummy",
		Capabilities: []string{"prompt", "stream"},
	}); err != nil {
		return fmt.Errorf("emit session ready: %w", err)
	}

	turns := make(chan string, 8)
	workerDone := make(chan error, 1)
	go func() {
		workerDone <- runTurns(ctx, em, turns, delay)
	}()

	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 16*1024), 1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		if err := handleCommand(ctx, em, line, turns); err != nil {
			return err
		}
	}
	scanErr := scanner.Err()
	close(turns)
	workErr := <-workerDone
	if scanErr != nil {
		return fmt.Errorf("read driver commands: %w", scanErr)
	}
	if workErr != nil {
		return fmt.Errorf("run dummy turns: %w", workErr)
	}
	return nil
}

func handleCommand(ctx context.Context, em *emitter, line string, turns chan<- string) error {
	var cmd protocol.Command
	if err := json.Unmarshal([]byte(line), &cmd); err != nil {
		return emitError(em, fmt.Sprintf("invalid command JSON: %v", err))
	}
	if cmd.V != protocol.Version {
		return emitError(em, fmt.Sprintf("unsupported protocol version %d", cmd.V))
	}
	switch cmd.Type {
	case protocol.CommandPrompt:
		var payload protocol.PromptPayload
		if err := json.Unmarshal(cmd.Payload, &payload); err != nil {
			return emitError(em, fmt.Sprintf("invalid prompt payload: %v", err))
		}
		if strings.TrimSpace(payload.Text) == "" {
			return emitError(em, "prompt text is empty")
		}
		select {
		case turns <- payload.Text:
			return nil
		case <-ctx.Done():
			return fmt.Errorf("queue prompt: %w", ctx.Err())
		}
	default:
		return emitError(em, fmt.Sprintf("unsupported command %q", cmd.Type))
	}
}

func emitError(em *emitter, message string) error {
	if err := emit(em, protocol.EventError, protocol.ErrorPayload{Message: message}); err != nil {
		return fmt.Errorf("emit error event: %w", err)
	}
	return nil
}

func runTurns(ctx context.Context, em *emitter, turns <-chan string, delay time.Duration) error {
	var turnNumber int
	for prompt := range turns {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("dummy turns: %w", err)
		}
		turnNumber++
		if err := runTurn(ctx, em, prompt, turnNumber, delay); err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				return fmt.Errorf("dummy turn: %w", err)
			}
			return err
		}
	}
	return nil
}

func runTurn(ctx context.Context, em *emitter, prompt string, turn int, delay time.Duration) error {
	userMsgID := fmt.Sprintf("u-%d", turn)
	assistantMsgID := fmt.Sprintf("a-%d", turn)
	thoughtID := fmt.Sprintf("t-%d", turn)
	callID := fmt.Sprintf("c-%d", turn)

	if err := emit(em, protocol.EventMessageStart, protocol.MessageStartPayload{
		MessageID: userMsgID,
		Role:      "user",
	}); err != nil {
		return err
	}
	if err := emit(em, protocol.EventTextDelta, protocol.TextDeltaPayload{
		MessageID: userMsgID,
		Text:      prompt,
	}); err != nil {
		return err
	}
	if err := emit(em, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: userMsgID}); err != nil {
		return err
	}
	if err := emit(em, protocol.EventAgentStart, protocol.AgentStartPayload{
		TurnID: fmt.Sprintf("turn-%d", turn),
	}); err != nil {
		return err
	}

	thought := "Thinking about the prompt and preparing a deterministic dummy response."
	for _, chunk := range splitChunks(thought) {
		if err := wait(ctx, delay); err != nil {
			return err
		}
		if err := emit(em, protocol.EventThoughtDelta, protocol.ThoughtDeltaPayload{
			MessageID: thoughtID,
			Text:      chunk,
		}); err != nil {
			return err
		}
	}

	if err := emit(em, protocol.EventMessageStart, protocol.MessageStartPayload{
		MessageID: assistantMsgID,
		Role:      "assistant",
	}); err != nil {
		return err
	}
	reply := fmt.Sprintf("You said: %s", prompt)
	for _, chunk := range splitChunks(reply) {
		if err := wait(ctx, delay); err != nil {
			return err
		}
		if err := emit(em, protocol.EventTextDelta, protocol.TextDeltaPayload{
			MessageID: assistantMsgID,
			Text:      chunk,
		}); err != nil {
			return err
		}
	}
	if err := emit(em, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: assistantMsgID}); err != nil {
		return err
	}

	if err := emit(em, protocol.EventToolStart, protocol.ToolStartPayload{
		CallID: callID,
		Name:   "dummy.echo",
		Title:  "Echo prompt length",
	}); err != nil {
		return err
	}
	if err := wait(ctx, delay*2); err != nil {
		return err
	}
	if err := emit(em, protocol.EventToolEnd, protocol.ToolEndPayload{
		CallID:  callID,
		Status:  "ok",
		Summary: fmt.Sprintf("received %d characters", len(prompt)),
	}); err != nil {
		return err
	}

	summaryID := fmt.Sprintf("s-%d", turn)
	if err := emit(em, protocol.EventMessageStart, protocol.MessageStartPayload{
		MessageID: summaryID,
		Role:      "assistant",
	}); err != nil {
		return err
	}
	if err := wait(ctx, delay); err != nil {
		return err
	}
	if err := emit(em, protocol.EventTextDelta, protocol.TextDeltaPayload{
		MessageID: summaryID,
		Text:      "Dummy turn complete.",
	}); err != nil {
		return err
	}
	if err := emit(em, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: summaryID}); err != nil {
		return err
	}
	if err := emit(em, protocol.EventAgentEnd, protocol.AgentEndPayload{Reason: "completed"}); err != nil {
		return err
	}
	return nil
}

func splitChunks(text string) []string {
	parts := strings.SplitAfter(text, " ")
	chunks := make([]string, 0, len(parts))
	for i, part := range parts {
		if i == len(parts)-1 && part == "" {
			continue
		}
		chunks = append(chunks, part)
	}
	return chunks
}

func wait(ctx context.Context, delay time.Duration) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("wait: %w", err)
	}
	if delay <= 0 {
		return nil
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return fmt.Errorf("wait: %w", ctx.Err())
	case <-timer.C:
		return nil
	}
}
