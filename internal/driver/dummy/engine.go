package dummy

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

type emitter struct {
	sessionID string
	write     func([]byte) error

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
	if err := em.write(frame); err != nil {
		return fmt.Errorf("write %s event: %w", typ, err)
	}
	return nil
}

func emitRaw(em *emitter, typ string, payload json.RawMessage) error {
	em.mu.Lock()
	defer em.mu.Unlock()
	em.seq++
	var frame []byte
	var err error
	if len(payload) == 0 {
		frame, err = json.Marshal(protocol.Event{
			V:         protocol.Version,
			Type:      typ,
			SessionID: em.sessionID,
			Seq:       em.seq,
			TS:        time.Now().UTC(),
		})
		if err != nil {
			return fmt.Errorf("marshal raw %s event: %w", typ, err)
		}
	} else {
		frame, err = protocol.MarshalEvent(em.sessionID, em.seq, typ, payload)
		if err != nil {
			return fmt.Errorf("marshal raw %s event: %w", typ, err)
		}
	}
	if err := em.write(frame); err != nil {
		return fmt.Errorf("write %s event: %w", typ, err)
	}
	return nil
}

func emitError(em *emitter, message string) error {
	if err := emit(em, protocol.EventError, protocol.ErrorPayload{Message: message}); err != nil {
		return fmt.Errorf("emit error event: %w", err)
	}
	return nil
}

type turnEngine struct {
	em     *emitter
	script *Script
	delay  time.Duration
}

func (e *turnEngine) run(ctx context.Context, prompts <-chan string) error {
	var turn int
	for {
		select {
		case <-ctx.Done():
			return fmt.Errorf("dummy turns: %w", ctx.Err())
		case prompt, ok := <-prompts:
			if !ok {
				return nil
			}
			if err := ctx.Err(); err != nil {
				return fmt.Errorf("dummy turns: %w", err)
			}
			turn++
			if err := e.runTurn(ctx, prompt, turn); err != nil {
				return fmt.Errorf("dummy turn %d: %w", turn, err)
			}
		}
	}
}

func (e *turnEngine) actionsFor(prompt string, turn int) []Action {
	if e.script != nil && turn <= len(e.script.Turns) {
		return e.script.Turns[turn-1].Actions
	}
	return echoActions(prompt)
}

func echoActions(prompt string) []Action {
	return []Action{
		{
			Kind: ActionThink,
			Text: "Thinking about the prompt and preparing a deterministic dummy response.",
		},
		{
			Kind: ActionSay,
			Text: fmt.Sprintf("You said: %s", prompt),
		},
		{
			Kind:  ActionToolStart,
			Name:  "dummy.echo",
			Title: "Echo prompt length",
		},
		{
			Kind:    ActionToolEnd,
			Status:  "ok",
			Summary: fmt.Sprintf("received %d characters", len(prompt)),
		},
		{
			Kind: ActionSay,
			Text: "Dummy turn complete.",
		},
	}
}

func (e *turnEngine) runTurn(ctx context.Context, prompt string, turn int) error {
	userMsgID := fmt.Sprintf("u-%d", turn)
	if err := emit(e.em, protocol.EventMessageStart, protocol.MessageStartPayload{
		MessageID: userMsgID,
		Role:      "user",
	}); err != nil {
		return err
	}
	if err := emit(e.em, protocol.EventTextDelta, protocol.TextDeltaPayload{
		MessageID: userMsgID,
		Text:      prompt,
	}); err != nil {
		return err
	}
	if err := emit(e.em, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: userMsgID}); err != nil {
		return err
	}
	if err := emit(e.em, protocol.EventAgentStart, protocol.AgentStartPayload{
		TurnID: fmt.Sprintf("turn-%d", turn),
	}); err != nil {
		return err
	}

	actions := e.actionsFor(prompt, turn)
	lastCallID := ""
	failed := false
	for actionIndex, action := range actions {
		index := actionIndex + 1
		switch action.Kind {
		case ActionSay:
			messageID := fmt.Sprintf("a-%d-%d", turn, index)
			if err := emit(e.em, protocol.EventMessageStart, protocol.MessageStartPayload{
				MessageID: messageID,
				Role:      "assistant",
			}); err != nil {
				return err
			}
			if err := wait(ctx, e.delay); err != nil {
				return err
			}
			if err := emit(e.em, protocol.EventTextDelta, protocol.TextDeltaPayload{
				MessageID: messageID,
				Text:      action.Text,
			}); err != nil {
				return err
			}
			if err := emit(e.em, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: messageID}); err != nil {
				return err
			}
		case ActionThink:
			if err := wait(ctx, e.delay); err != nil {
				return err
			}
			if err := emit(e.em, protocol.EventThoughtDelta, protocol.ThoughtDeltaPayload{
				MessageID: fmt.Sprintf("t-%d-%d", turn, index),
				Text:      action.Text,
			}); err != nil {
				return err
			}
		case ActionToolStart:
			callID := fmt.Sprintf("c-%d-%d", turn, index)
			lastCallID = callID
			if err := emit(e.em, protocol.EventToolStart, protocol.ToolStartPayload{
				CallID: callID,
				Name:   action.Name,
				Title:  action.Title,
			}); err != nil {
				return err
			}
		case ActionToolEnd:
			callID := action.CallID
			if callID == "" {
				callID = lastCallID
			}
			if callID == "" {
				callID = fmt.Sprintf("c-%d-%d", turn, index)
			}
			status := action.Status
			if status == "" {
				status = "ok"
			}
			if err := emit(e.em, protocol.EventToolEnd, protocol.ToolEndPayload{
				CallID:  callID,
				Status:  status,
				Summary: action.Summary,
			}); err != nil {
				return err
			}
		case ActionError:
			if err := emit(e.em, protocol.EventError, protocol.ErrorPayload{Message: action.Message}); err != nil {
				return err
			}
		case ActionFail:
			if err := emit(e.em, protocol.EventAgentEnd, protocol.AgentEndPayload{Reason: "error"}); err != nil {
				return err
			}
			failed = true
		case ActionRaw:
			if strings.HasSuffix(action.Event, ".delta") {
				if err := wait(ctx, e.delay); err != nil {
					return err
				}
			}
			if err := emitRaw(e.em, action.Event, action.Payload); err != nil {
				return err
			}
		case ActionSleep:
			if err := wait(ctx, action.Duration); err != nil {
				return err
			}
		default:
			return fmt.Errorf("unsupported action kind %q", action.Kind)
		}
		if failed {
			break
		}
	}

	if failed {
		return nil
	}
	return emit(e.em, protocol.EventAgentEnd, protocol.AgentEndPayload{Reason: "completed"})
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
