// Package protocol defines the normalized pixip driver protocol v0.
//
// The transport is newline-delimited JSON. Drivers emit Event frames on stdout;
// core sends Command frames on stdin. Core forwards Event frame bytes verbatim
// to clients and storage without parsing them; this package exists for the
// driver side and for tests/docs of the contract.
package protocol

import (
	"encoding/json"
	"fmt"
	"time"
)

// Version is the protocol envelope version.
const Version = 1

// Event types emitted by drivers.
const (
	EventSessionReady = "session.ready"
	EventAgentStart   = "agent.start"
	EventMessageStart = "message.start"
	EventTextDelta    = "text.delta"
	EventThoughtDelta = "thought.delta"
	EventToolStart    = "tool.start"
	EventToolEnd      = "tool.end"
	EventMessageEnd   = "message.end"
	EventAgentEnd     = "agent.end"
	EventError        = "error"
)

// Command types sent to drivers.
const (
	CommandPrompt = "prompt"
)

// Event is the normalized driver-to-core frame envelope.
type Event struct {
	V         int             `json:"v"`
	Type      string          `json:"type"`
	SessionID string          `json:"session_id"`
	Seq       uint64          `json:"seq"`
	TS        time.Time       `json:"ts"`
	Payload   json.RawMessage `json:"payload,omitempty"`
}

// Command is the core-to-driver frame envelope.
type Command struct {
	V       int             `json:"v"`
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

// SessionReadyPayload is emitted once when the driver is ready.
type SessionReadyPayload struct {
	Driver       string   `json:"driver"`
	Capabilities []string `json:"capabilities"`
}

// AgentStartPayload marks the start of an agent turn.
type AgentStartPayload struct {
	TurnID string `json:"turn_id"`
}

// MessageStartPayload starts a message.
type MessageStartPayload struct {
	MessageID string `json:"message_id"`
	Role      string `json:"role"`
}

// TextDeltaPayload carries a chunk of assistant or user prose.
type TextDeltaPayload struct {
	MessageID string `json:"message_id"`
	Text      string `json:"text"`
}

// ThoughtDeltaPayload carries a chunk of reasoning/thought text.
type ThoughtDeltaPayload struct {
	MessageID string `json:"message_id"`
	Text      string `json:"text"`
}

// MessageEndPayload closes a message.
type MessageEndPayload struct {
	MessageID string `json:"message_id"`
}

// ToolStartPayload starts a tool call.
type ToolStartPayload struct {
	CallID string `json:"call_id"`
	Name   string `json:"name"`
	Title  string `json:"title"`
}

// ToolEndPayload ends a tool call.
type ToolEndPayload struct {
	CallID  string `json:"call_id"`
	Status  string `json:"status"`
	Summary string `json:"summary"`
}

// AgentEndPayload marks the end of an agent turn.
type AgentEndPayload struct {
	Reason string `json:"reason"`
}

// ErrorPayload reports a driver-side error.
type ErrorPayload struct {
	Message string `json:"message"`
}

// PromptPayload is the prompt command payload.
type PromptPayload struct {
	Text string `json:"text"`
}

// MarshalEvent marshals a normalized event frame.
func MarshalEvent[T any](sessionID string, seq uint64, typ string, payload T) ([]byte, error) {
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal %s payload: %w", typ, err)
	}
	frame, err := json.Marshal(Event{
		V:         Version,
		Type:      typ,
		SessionID: sessionID,
		Seq:       seq,
		TS:        time.Now().UTC(),
		Payload:   rawPayload,
	})
	if err != nil {
		return nil, fmt.Errorf("marshal %s event: %w", typ, err)
	}
	return frame, nil
}

// MarshalCommand marshals a command frame.
func MarshalCommand[T any](typ string, payload T) ([]byte, error) {
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal %s command payload: %w", typ, err)
	}
	frame, err := json.Marshal(Command{
		V:       Version,
		Type:    typ,
		Payload: rawPayload,
	})
	if err != nil {
		return nil, fmt.Errorf("marshal %s command: %w", typ, err)
	}
	return frame, nil
}
