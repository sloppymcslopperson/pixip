package dummy

import (
	"encoding/json"
	"fmt"
	"time"
)

// ActionKind identifies one scripted turn action.
type ActionKind string

// Scripted action kinds.
const (
	ActionSay       ActionKind = "say"
	ActionThink     ActionKind = "think"
	ActionToolStart ActionKind = "tool.start"
	ActionToolEnd   ActionKind = "tool.end"
	ActionError     ActionKind = "error"
	ActionFail      ActionKind = "fail"
	ActionRaw       ActionKind = "raw"
	ActionSleep     ActionKind = "sleep"
)

// Script is an ordered list of turns. Each received prompt consumes the next
// turn; prompts after the script is exhausted use the built-in echo turn.
type Script struct {
	Turns []Turn `json:"turns"`
}

// Turn is the ordered list of actions for one prompt.
type Turn struct {
	Actions []Action `json:"actions"`
}

// Action is one scripted action within a turn.
type Action struct {
	Kind     ActionKind      `json:"kind"`
	Text     string          `json:"text,omitempty"`
	Name     string          `json:"name,omitempty"`
	Title    string          `json:"title,omitempty"`
	Status   string          `json:"status,omitempty"`
	Summary  string          `json:"summary,omitempty"`
	Message  string          `json:"message,omitempty"`
	Event    string          `json:"event,omitempty"`
	Payload  json.RawMessage `json:"payload,omitempty"`
	CallID   string          `json:"call_id,omitempty"`
	Duration time.Duration   `json:"duration,omitempty"`
}

// UnmarshalJSON decodes an action and rejects unknown action kinds.
func (a *Action) UnmarshalJSON(data []byte) error {
	type actionAlias Action
	var decoded actionAlias
	if err := json.Unmarshal(data, &decoded); err != nil {
		return fmt.Errorf("decode action: %w", err)
	}
	if !validActionKind(decoded.Kind) {
		return fmt.Errorf("unknown action kind %q", decoded.Kind)
	}
	*a = Action(decoded)
	return nil
}

// Validate checks that every action in the script has a known kind and valid
// required fields.
func (s *Script) Validate() error {
	if s == nil {
		return nil
	}
	for turnIndex := range s.Turns {
		for actionIndex := range s.Turns[turnIndex].Actions {
			action := &s.Turns[turnIndex].Actions[actionIndex]
			if !validActionKind(action.Kind) {
				return fmt.Errorf("turn %d action %d: unknown action kind %q", turnIndex+1, actionIndex+1, action.Kind)
			}
			if action.Kind == ActionRaw && action.Event == "" {
				return fmt.Errorf("turn %d action %d: raw action has empty event kind", turnIndex+1, actionIndex+1)
			}
			if action.Kind == ActionSleep && action.Duration < 0 {
				return fmt.Errorf("turn %d action %d: sleep duration must be non-negative", turnIndex+1, actionIndex+1)
			}
		}
	}
	return nil
}

func validActionKind(kind ActionKind) bool {
	switch kind {
	case ActionSay, ActionThink, ActionToolStart, ActionToolEnd, ActionError, ActionFail, ActionRaw, ActionSleep:
		return true
	default:
		return false
	}
}
