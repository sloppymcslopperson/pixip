// Package protocol defines the normalized pixip driver protocol v0.
//
// The transport is newline-delimited JSON. Drivers emit Event frames on stdout;
// core sends Command frames on stdin. Core forwards Event frame bytes verbatim
// to clients on the hot path; the canonical store parses pixip's own envelope
// into typed rows. This package owns the normalized envelope and its canonical
// marshaler for drivers, storage, and tests/docs of the contract.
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
	EventSessionReady   = "session.ready"
	EventAgentStart     = "agent.start"
	EventMessageStart   = "message.start"
	EventTextDelta      = "text.delta"
	EventThoughtDelta   = "thought.delta"
	EventToolStart      = "tool.start"
	EventToolEnd        = "tool.end"
	EventMessageEnd     = "message.end"
	EventAgentEnd       = "agent.end"
	EventModelChange    = "model.change"
	EventThinkingChange = "thinking.change"
	EventError          = "error"
)

// Control-plane event types emitted by the hub. These share the normalized
// Event envelope but use the hub's own monotonic control-plane seq space.
const (
	EventSessionStarted     = "session.started"
	EventSessionStopped     = "session.stopped"
	EventSessionError       = "session.error"
	EventAttachAck          = "attach.ack"
	EventCommandRejected    = "command.rejected"
	EventSubscriberOverflow = "subscriber.overflow"
	EventReplayTruncated    = "replay.truncated"
	EventHistoryWindow      = "history.window"
)

// Control-plane session states carried in attach.ack/status payloads.
const (
	SessionStateRunning  = "running"
	SessionStateStopped  = "stopped"
	SessionStateReadOnly = "readonly"
)

// Command types sent to drivers and/or handled by the hub.
const (
	CommandPrompt        = "prompt"
	CommandAbort         = "abort"
	CommandSteer         = "steer"
	CommandAttach        = "attach"
	CommandHistoryBefore = "history.before"
)

// Event is the normalized driver-to-core frame envelope.
type Event struct {
	V         int             `json:"v"`
	Type      string          `json:"type"`
	SessionID string          `json:"session_id"`
	Seq       uint64          `json:"seq"`
	TS        time.Time       `json:"ts"`
	Payload   json.RawMessage `json:"payload,omitempty"`
	// Extension preserves the driver-native record for forward compatibility
	// when a harness event has fields with no normalized mapping.
	Extension json.RawMessage `json:"extension,omitempty"`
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

// ModelChangePayload reports the active model. Label is the optional
// harness-supplied model label and is omitted when empty.
type ModelChangePayload struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	Label    string `json:"label,omitempty"`
}

// ThinkingChangePayload reports the active thinking/reasoning level.
type ThinkingChangePayload struct {
	Level string `json:"level"`
}

// ErrorPayload reports a driver-side error.
type ErrorPayload struct {
	Message string `json:"message"`
}

// AttachPayload is the WebSocket attach handshake command payload. LastSeenSeq
// is the cumulative ACK of the driver sequence space; the store replays driver
// frames with seq greater than it (zero or absent means full replay, bounded by
// the daemon replay limit).
type AttachPayload struct {
	LastSeenSeq uint64 `json:"last_seen_seq,omitempty"`
	// Session is an optional session-file basename under the configured
	// sessions directory. Absent means the live session.
	Session string `json:"session,omitempty"`
}

// AttachAckPayload acknowledges an attach handshake with the session identity
// and current lifecycle state.
type AttachAckPayload struct {
	SessionID string `json:"session_id"`
	State     string `json:"state"`
}

// SessionStatusPayload carries hub control-plane lifecycle changes.
type SessionStatusPayload struct {
	State   string `json:"state"`
	Reason  string `json:"reason,omitempty"`
	Message string `json:"message,omitempty"`
}

// CommandRejectedPayload explains why a client command was not forwarded.
type CommandRejectedPayload struct {
	Reason string `json:"reason"`
}

// SubscriberOverflowPayload reports a slow subscriber being disconnected.
type SubscriberOverflowPayload struct {
	Reason string `json:"reason"`
}

// ReplayTruncatedPayload tells an attaching client that older history exists
// beyond the replayed window. OldestSeq is the driver seq of the first frame
// actually replayed.
type ReplayTruncatedPayload struct {
	OldestSeq uint64 `json:"oldest_seq"`
}

// HistoryBeforePayload asks a read-only session for the next older history
// window. Session is the attached session-file basename and Cursor is the
// NextCursor returned by the previous window.
type HistoryBeforePayload struct {
	Session string `json:"session"`
	Cursor  int64  `json:"cursor"`
}

// HistoryWindowPayload reports the cursor and whether older history remains
// after a read-only history window. Warnings carries non-fatal reader notes.
type HistoryWindowPayload struct {
	Cursor   int64    `json:"cursor"`
	HasMore  bool     `json:"has_more"`
	Warnings []string `json:"warnings,omitempty"`
}

// PromptPayload is the prompt command payload.
type PromptPayload struct {
	Text string `json:"text"`
}

// SteerPayload is the steer command payload.
type SteerPayload struct {
	Text string `json:"text"`
}

// AbortPayload is the abort command payload.
type AbortPayload struct{}

// MarshalEvent marshals a normalized event frame.
func MarshalEvent[T any](sessionID string, seq uint64, typ string, payload T) ([]byte, error) {
	return MarshalEventWithExtension(sessionID, seq, typ, payload, nil)
}

// MarshalEventFrame marshals an already-decoded normalized event envelope in
// the canonical wire form. Storage uses it to re-serialize typed rows so the
// round-trip is byte-identical to frames produced by the marshalers below.
func MarshalEventFrame(event Event) ([]byte, error) {
	frame, err := json.Marshal(event)
	if err != nil {
		return nil, fmt.Errorf("marshal %s event: %w", event.Type, err)
	}
	return frame, nil
}

// MarshalEventWithExtension marshals a normalized event frame with an opaque
// driver-native extension payload preserved verbatim.
func MarshalEventWithExtension[T any](
	sessionID string,
	seq uint64,
	typ string,
	payload T,
	extension json.RawMessage,
) ([]byte, error) {
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal %s payload: %w", typ, err)
	}
	event := Event{
		V:         Version,
		Type:      typ,
		SessionID: sessionID,
		Seq:       seq,
		TS:        time.Now().UTC(),
		Payload:   rawPayload,
	}
	if len(extension) > 0 {
		event.Extension = extension
	}
	return MarshalEventFrame(event)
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
