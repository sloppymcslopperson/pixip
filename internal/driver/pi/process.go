package pi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/driver"
	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

// Config describes how to start the bundled Pi driver and its Pi child.
type Config struct {
	// Binary is the explicit --pi-binary value. Empty means PATH lookup of pi
	// then pi-bolt.
	Binary string
	// SessionID is the normalized pixip session id stamped on emitted frames.
	SessionID string
	// SessionDir is passed to Pi as --session-dir. When empty, Pi runs with
	// --no-session so it never writes to the user's real session directory.
	SessionDir string
	// Cwd is the working directory for the Pi child.
	Cwd string
	// Args are extra Pi CLI arguments.
	Args []string
	// Env is the child environment. Nil inherits os.Environ().
	Env []string
	// Stderr receives Pi's diagnostic output. Nil discards it.
	Stderr io.Writer
	// CloseGrace is how long Close waits for orderly exit before killing the
	// child. Zero uses two seconds.
	CloseGrace time.Duration
}

type piCommand struct {
	ID                string `json:"id,omitempty"`
	Type              string `json:"type"`
	Message           string `json:"message,omitempty"`
	StreamingBehavior string `json:"streamingBehavior,omitempty"`
}

type piResponse struct {
	ID      string          `json:"id"`
	Type    string          `json:"type"`
	Command string          `json:"command"`
	Success bool            `json:"success"`
	Error   string          `json:"error"`
	Data    json.RawMessage `json:"data"`
}

type piStateModel struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Label    string `json:"label"`
}

type piStateData struct {
	Model         *piStateModel `json:"model"`
	ThinkingLevel *string       `json:"thinkingLevel"`
	SessionFile   string        `json:"sessionFile"`
}

type pendingCommand struct {
	ch      chan piResponse
	kind    string
	message string
}

type emitter struct {
	sessionID string
	write     func([]byte) error

	mu  sync.Mutex
	seq uint64
}

func emit[T any](em *emitter, typ string, payload T, extension json.RawMessage) error {
	em.mu.Lock()
	defer em.mu.Unlock()
	em.seq++
	frame, err := protocol.MarshalEventWithExtension(em.sessionID, em.seq, typ, payload, extension)
	if err != nil {
		return fmt.Errorf("marshal %s event: %w", typ, err)
	}
	if err := em.write(frame); err != nil {
		return fmt.Errorf("write %s event: %w", typ, err)
	}
	return nil
}

// Process is an in-process harness driver implementing driver.Process. It owns
// one real `pi --mode rpc` child and normalizes its events.
var _ driver.Process = (*Process)(nil)

type Process struct {
	binary string
	cmd    *exec.Cmd
	stdin  io.WriteCloser

	frames chan []byte
	stop   chan struct{}
	done   chan struct{}

	ctx    context.Context
	cancel context.CancelFunc
	em     *emitter

	writeMu sync.Mutex

	frameMu      sync.RWMutex
	framesClosed bool

	pendingMu sync.Mutex
	pending   map[string]pendingCommand
	nextID    uint64

	stateMu     sync.Mutex
	closing     bool
	sessionFile string

	closeOnce sync.Once
	closeErr  error
	closeWait time.Duration

	errMu sync.Mutex
	err   error

	// Normalization state is owned by the read loop.
	turnNumber          int
	turnActive          bool
	suppressPromptUser  int
	skipUserMessage     bool
	currentAssistantID  string
	currentUserID       string
	lastStopReason      string
	assistantMsgCounter int
	userMsgCounter      int
}

// Start resolves and version-probes the Pi binary, spawns `pi --mode rpc`, and
// returns a running normalized driver process.
func Start(ctx context.Context, cfg Config) (*Process, error) {
	if ctx == nil {
		return nil, errors.New("context is nil")
	}
	if cfg.SessionID == "" {
		return nil, errors.New("session id is empty")
	}
	if cfg.CloseGrace < 0 {
		return nil, errors.New("close grace must be non-negative")
	}
	binary, err := ResolveBinary(cfg.Binary)
	if err != nil {
		return nil, err
	}
	if _, err := ProbeVersion(ctx, binary); err != nil {
		return nil, err
	}

	args := make([]string, 0, 4+len(cfg.Args))
	args = append(args, "--mode", "rpc")
	if cfg.SessionDir != "" {
		if err := os.MkdirAll(cfg.SessionDir, 0o700); err != nil {
			return nil, fmt.Errorf("create pi session dir %q: %w", cfg.SessionDir, err)
		}
		args = append(args, "--session-dir", cfg.SessionDir)
	} else {
		args = append(args, "--no-session")
	}
	args = append(args, cfg.Args...)

	pctx, cancel := context.WithCancel(ctx)
	// #nosec G204 -- the driver executable and arguments are configured by trusted core.
	cmd := exec.CommandContext(pctx, binary, args...)
	if cfg.Cwd != "" {
		cmd.Dir = cfg.Cwd
	}
	if cfg.Env != nil {
		cmd.Env = cfg.Env
	} else {
		cmd.Env = os.Environ()
	}
	if cfg.Stderr != nil {
		cmd.Stderr = cfg.Stderr
	} else {
		cmd.Stderr = io.Discard
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, fmt.Errorf("open pi stdin: %w", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		closeErr := stdin.Close()
		cancel()
		if closeErr != nil {
			return nil, errors.Join(
				fmt.Errorf("open pi stdout: %w", err),
				fmt.Errorf("close pi stdin: %w", closeErr),
			)
		}
		return nil, fmt.Errorf("open pi stdout: %w", err)
	}
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, fmt.Errorf("start pi %q: %w", binary, err)
	}

	wait := cfg.CloseGrace
	if wait == 0 {
		wait = 2 * time.Second
	}
	p := &Process{
		binary:    binary,
		cmd:       cmd,
		stdin:     stdin,
		frames:    make(chan []byte, 64),
		stop:      make(chan struct{}),
		done:      make(chan struct{}),
		ctx:       pctx,
		cancel:    cancel,
		pending:   make(map[string]pendingCommand),
		closeWait: wait,
	}
	p.em = &emitter{sessionID: cfg.SessionID, write: p.writeFrame}
	if err := emit(p.em, protocol.EventSessionReady, protocol.SessionReadyPayload{
		Driver:       DriverName,
		Capabilities: []string{"prompt", "stream", "abort", "steer"},
	}, nil); err != nil {
		closeErr := stdin.Close()
		cancel()
		waitErr := cmd.Wait()
		return nil, errors.Join(
			fmt.Errorf("emit session ready: %w", err),
			wrapOptional("close pi stdin", closeErr),
			wrapOptional("wait for pi", waitErr),
		)
	}

	if err := p.requestInitialState(); err != nil {
		if emitErr := emit(p.em, protocol.EventError, protocol.ErrorPayload{
			Message: fmt.Sprintf("pi get_state command failed: %v", err),
		}, nil); emitErr != nil {
			closeErr := stdin.Close()
			cancel()
			waitErr := cmd.Wait()
			return nil, errors.Join(
				fmt.Errorf("send initial pi get_state command: %w", err),
				fmt.Errorf("emit get_state error: %w", emitErr),
				wrapOptional("close pi stdin", closeErr),
				wrapOptional("wait for pi", waitErr),
			)
		}
	}

	go p.readLoop(stdout)
	return p, nil
}

// DriverName is the normalized driver name reported in session.ready.
const DriverName = "pi"

func (p *Process) writeFrame(frame []byte) error {
	p.frameMu.RLock()
	defer p.frameMu.RUnlock()
	if p.framesClosed {
		return errors.New("driver frames are closed")
	}
	if err := p.ctx.Err(); err != nil {
		return fmt.Errorf("driver process stopped: %w", err)
	}
	copied := append([]byte(nil), frame...)
	select {
	case p.frames <- copied:
		return nil
	case <-p.stop:
		return errors.New("driver process closed")
	case <-p.ctx.Done():
		return fmt.Errorf("driver process stopped: %w", p.ctx.Err())
	}
}

func (p *Process) closeFrames() {
	p.frameMu.Lock()
	defer p.frameMu.Unlock()
	if p.framesClosed {
		return
	}
	p.framesClosed = true
	close(p.frames)
}

func (p *Process) setErr(err error) {
	if err == nil {
		return
	}
	p.errMu.Lock()
	if p.err == nil {
		p.err = err
	}
	p.errMu.Unlock()
}

func (p *Process) failPending() {
	p.pendingMu.Lock()
	for id, entry := range p.pending {
		delete(p.pending, id)
		close(entry.ch)
	}
	p.pendingMu.Unlock()
}

func (p *Process) removePending(id string) {
	p.pendingMu.Lock()
	delete(p.pending, id)
	p.pendingMu.Unlock()
}

func (p *Process) readLoop(stdout io.Reader) {
	defer close(p.done)
	defer p.closeFrames()
	defer p.failPending()

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 16*1024*1024)
	var loopErr error
	for scanner.Scan() {
		line := bytes.TrimSuffix(scanner.Bytes(), []byte("\r"))
		if len(line) == 0 {
			continue
		}
		if err := p.handleRecord(append([]byte(nil), line...)); err != nil {
			loopErr = err
			break
		}
	}
	if err := scanner.Err(); err != nil {
		p.setErr(fmt.Errorf("read pi output: %w", err))
	}
	waitErr := p.cmd.Wait()
	p.stateMu.Lock()
	closing := p.closing
	p.stateMu.Unlock()
	if loopErr != nil && !closing && p.ctx.Err() == nil {
		p.setErr(loopErr)
	}
	if waitErr != nil {
		if !closing {
			p.setErr(fmt.Errorf("pi exited: %w", waitErr))
		}
	} else if !closing {
		p.setErr(errors.New("pi exited unexpectedly"))
	}
}

func (p *Process) handleRecord(raw []byte) error {
	var envelope struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return emit(p.em, protocol.EventError, protocol.ErrorPayload{
			Message: fmt.Sprintf("invalid pi record: %v", err),
		}, raw)
	}
	if envelope.Type == "response" {
		return p.handleResponse(raw)
	}
	return p.handleEvent(envelope.Type, raw)
}

func (p *Process) handleResponse(raw []byte) error {
	var response piResponse
	if err := json.Unmarshal(raw, &response); err != nil {
		return emit(p.em, protocol.EventError, protocol.ErrorPayload{
			Message: fmt.Sprintf("invalid pi response: %v", err),
		}, raw)
	}
	p.pendingMu.Lock()
	entry, ok := p.pending[response.ID]
	if ok {
		delete(p.pending, response.ID)
	}
	p.pendingMu.Unlock()
	if !ok {
		if !response.Success {
			message := response.Error
			if message == "" {
				message = fmt.Sprintf("pi %s command failed", response.Command)
			}
			return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: message}, raw)
		}
		return nil
	}
	if entry.kind == "get_state" {
		return p.handleGetStateResponse(response, raw)
	}
	if response.Success {
		if err := p.handleCommandSuccess(entry, response); err != nil {
			return err
		}
	}
	entry.ch <- response
	close(entry.ch)
	return nil
}

func (p *Process) requestInitialState() error {
	p.pendingMu.Lock()
	p.nextID++
	id := fmt.Sprintf("c%d", p.nextID)
	p.pending[id] = pendingCommand{
		ch:   make(chan piResponse, 1),
		kind: "get_state",
	}
	p.pendingMu.Unlock()
	if err := p.writeCommand(piCommand{ID: id, Type: "get_state"}); err != nil {
		p.removePending(id)
		return err
	}
	return nil
}

func (p *Process) handleGetStateResponse(response piResponse, raw []byte) error {
	if !response.Success {
		message := response.Error
		if message == "" {
			message = fmt.Sprintf("pi %s command failed", response.Command)
		}
		return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: message}, raw)
	}
	var data piStateData
	if len(response.Data) > 0 {
		if err := json.Unmarshal(response.Data, &data); err != nil {
			return emit(p.em, protocol.EventError, protocol.ErrorPayload{
				Message: fmt.Sprintf("invalid pi get_state data: %v", err),
			}, raw)
		}
	}
	p.stateMu.Lock()
	p.sessionFile = data.SessionFile
	p.stateMu.Unlock()
	if data.Model != nil {
		if err := emit(p.em, protocol.EventModelChange, protocol.ModelChangePayload{
			Provider: data.Model.Provider,
			Model:    data.Model.ID,
			Label:    data.Model.Label,
		}, raw); err != nil {
			return err
		}
	}
	if data.ThinkingLevel != nil {
		if err := emit(p.em, protocol.EventThinkingChange, protocol.ThinkingChangePayload{
			Level: *data.ThinkingLevel,
		}, raw); err != nil {
			return err
		}
	}
	return nil
}

func (p *Process) handleCommandSuccess(entry pendingCommand, response piResponse) error {
	if entry.kind != protocol.CommandPrompt {
		return nil
	}
	p.turnNumber++
	messageID := fmt.Sprintf("u-%d", p.turnNumber)
	if err := emit(p.em, protocol.EventMessageStart, protocol.MessageStartPayload{
		MessageID: messageID,
		Role:      "user",
	}, nil); err != nil {
		return err
	}
	if err := emit(p.em, protocol.EventTextDelta, protocol.TextDeltaPayload{
		MessageID: messageID,
		Text:      entry.message,
	}, nil); err != nil {
		return err
	}
	if err := emit(p.em, protocol.EventMessageEnd, protocol.MessageEndPayload{
		MessageID: messageID,
	}, nil); err != nil {
		return err
	}
	var data struct {
		Disposition string `json:"disposition"`
	}
	if len(response.Data) > 0 {
		if err := json.Unmarshal(response.Data, &data); err != nil {
			return fmt.Errorf("decode prompt response data: %w", err)
		}
		if data.Disposition == "handled" {
			return nil
		}
	}
	p.suppressPromptUser++
	return nil
}

type piMessage struct {
	Role         string          `json:"role"`
	Content      json.RawMessage `json:"content"`
	StopReason   string          `json:"stopReason"`
	ErrorMessage string          `json:"errorMessage"`
	Timestamp    int64           `json:"timestamp"`
}

func (p *Process) handleEvent(eventType string, raw []byte) error {
	switch eventType {
	case "agent_start":
		return p.handleAgentStart(raw)
	case "agent_settled":
		return p.handleAgentSettled(raw)
	case "message_start":
		return p.handleMessageStart(raw)
	case "message_update":
		return p.handleMessageUpdate(raw)
	case "message_end":
		return p.handleMessageEnd(raw)
	case "tool_execution_start":
		return p.handleToolStart(raw)
	case "tool_execution_end":
		return p.handleToolEnd(raw)
	case "extension_error":
		return p.handleExtensionError(raw)
	case "agent_end", "turn_start", "turn_end":
		// Intermediate Pi lifecycle boundaries are deliberately not surfaced;
		// agent_settled is the normalized turn boundary.
		return nil
	default:
		// Preserve unknown Pi event kinds and their full payloads.
		return emit(p.em, eventType, json.RawMessage(raw), raw)
	}
}

func (p *Process) handleAgentStart(raw []byte) error {
	if p.turnActive {
		return nil
	}
	p.turnActive = true
	p.lastStopReason = ""
	return emit(p.em, protocol.EventAgentStart, protocol.AgentStartPayload{
		TurnID: fmt.Sprintf("turn-%d", p.turnNumber),
	}, raw)
}

func (p *Process) handleAgentSettled(raw []byte) error {
	var event struct {
		Aborted bool `json:"aborted"`
	}
	if err := json.Unmarshal(raw, &event); err != nil {
		return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: fmt.Sprintf("invalid pi agent_settled: %v", err)}, raw)
	}
	reason := "completed"
	switch {
	case event.Aborted:
		reason = "aborted"
	case p.lastStopReason == "error":
		reason = "error"
	}
	if err := emit(p.em, protocol.EventAgentEnd, protocol.AgentEndPayload{Reason: reason}, raw); err != nil {
		return err
	}
	p.turnActive = false
	p.suppressPromptUser = 0
	p.skipUserMessage = false
	p.currentAssistantID = ""
	p.currentUserID = ""
	return nil
}

func (p *Process) handleMessageStart(raw []byte) error {
	var record struct {
		Message piMessage `json:"message"`
	}
	if err := json.Unmarshal(raw, &record); err != nil {
		return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: fmt.Sprintf("invalid pi message_start: %v", err)}, raw)
	}
	message := record.Message
	switch message.Role {
	case "assistant":
		id := p.nextAssistantID(message.Timestamp)
		p.currentAssistantID = id
		return emit(p.em, protocol.EventMessageStart, protocol.MessageStartPayload{
			MessageID: id,
			Role:      "assistant",
		}, raw)
	case "user":
		if p.suppressPromptUser > 0 {
			p.suppressPromptUser--
			p.skipUserMessage = true
			return nil
		}
		id := p.nextUserID(message.Timestamp)
		p.currentUserID = id
		if err := emit(p.em, protocol.EventMessageStart, protocol.MessageStartPayload{
			MessageID: id,
			Role:      "user",
		}, raw); err != nil {
			return err
		}
		if text := extractUserText(message.Content); text != "" {
			return emit(p.em, protocol.EventTextDelta, protocol.TextDeltaPayload{
				MessageID: id,
				Text:      text,
			}, raw)
		}
		return nil
	default:
		// System and toolResult messages have no normalized transcript message.
		return nil
	}
}

func (p *Process) handleMessageUpdate(raw []byte) error {
	var event struct {
		AssistantMessageEvent struct {
			Type  string `json:"type"`
			Delta string `json:"delta"`
		} `json:"assistantMessageEvent"`
	}
	if err := json.Unmarshal(raw, &event); err != nil {
		return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: fmt.Sprintf("invalid pi message_update: %v", err)}, raw)
	}
	if p.currentAssistantID == "" || event.AssistantMessageEvent.Delta == "" {
		return nil
	}
	switch event.AssistantMessageEvent.Type {
	case "text_delta":
		return emit(p.em, protocol.EventTextDelta, protocol.TextDeltaPayload{
			MessageID: p.currentAssistantID,
			Text:      event.AssistantMessageEvent.Delta,
		}, raw)
	case "thinking_delta":
		return emit(p.em, protocol.EventThoughtDelta, protocol.ThoughtDeltaPayload{
			MessageID: p.currentAssistantID,
			Text:      event.AssistantMessageEvent.Delta,
		}, raw)
	default:
		return nil
	}
}

func (p *Process) handleMessageEnd(raw []byte) error {
	var record struct {
		Message piMessage `json:"message"`
	}
	if err := json.Unmarshal(raw, &record); err != nil {
		return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: fmt.Sprintf("invalid pi message_end: %v", err)}, raw)
	}
	message := record.Message
	switch message.Role {
	case "assistant":
		id := p.currentAssistantID
		if id == "" {
			id = p.nextAssistantID(message.Timestamp)
		}
		if err := emit(p.em, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: id}, raw); err != nil {
			return err
		}
		p.currentAssistantID = ""
		p.lastStopReason = message.StopReason
		if message.StopReason == "error" {
			text := message.ErrorMessage
			if text == "" {
				text = "assistant error"
			}
			return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: text}, raw)
		}
		return nil
	case "user":
		if p.skipUserMessage {
			p.skipUserMessage = false
			return nil
		}
		if p.currentUserID != "" {
			if err := emit(p.em, protocol.EventMessageEnd, protocol.MessageEndPayload{MessageID: p.currentUserID}, raw); err != nil {
				return err
			}
			p.currentUserID = ""
		}
		return nil
	default:
		return nil
	}
}

func (p *Process) handleToolStart(raw []byte) error {
	var event struct {
		ToolCallID string `json:"toolCallId"`
		ToolName   string `json:"toolName"`
	}
	if err := json.Unmarshal(raw, &event); err != nil {
		return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: fmt.Sprintf("invalid pi tool_execution_start: %v", err)}, raw)
	}
	return emit(p.em, protocol.EventToolStart, protocol.ToolStartPayload{
		CallID: event.ToolCallID,
		Name:   event.ToolName,
		Title:  event.ToolName,
	}, raw)
}

func (p *Process) handleToolEnd(raw []byte) error {
	var event struct {
		ToolCallID string          `json:"toolCallId"`
		ToolName   string          `json:"toolName"`
		Result     json.RawMessage `json:"result"`
		IsError    bool            `json:"isError"`
	}
	if err := json.Unmarshal(raw, &event); err != nil {
		return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: fmt.Sprintf("invalid pi tool_execution_end: %v", err)}, raw)
	}
	status := "ok"
	if event.IsError {
		status = "error"
	}
	summary := extractToolResultText(event.Result)
	if summary == "" {
		summary = event.ToolName
	}
	return emit(p.em, protocol.EventToolEnd, protocol.ToolEndPayload{
		CallID:  event.ToolCallID,
		Status:  status,
		Summary: summary,
	}, raw)
}

func (p *Process) handleExtensionError(raw []byte) error {
	var event struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(raw, &event); err != nil {
		return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: fmt.Sprintf("invalid pi extension_error: %v", err)}, raw)
	}
	message := event.Error
	if message == "" {
		message = "pi extension error"
	}
	return emit(p.em, protocol.EventError, protocol.ErrorPayload{Message: message}, raw)
}

func wrapOptional(context string, err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("%s: %w", context, err)
}

func (p *Process) nextAssistantID(timestamp int64) string {
	p.assistantMsgCounter++
	if timestamp > 0 {
		return fmt.Sprintf("a-%d-%d", p.turnNumber, timestamp)
	}
	return fmt.Sprintf("a-%d-%d", p.turnNumber, p.assistantMsgCounter)
}

func (p *Process) nextUserID(timestamp int64) string {
	p.userMsgCounter++
	if timestamp > 0 {
		return fmt.Sprintf("u-%d-%d", p.turnNumber, timestamp)
	}
	return fmt.Sprintf("u-%d-s%d", p.turnNumber, p.userMsgCounter)
}

func extractUserText(content json.RawMessage) string {
	if len(content) == 0 {
		return ""
	}
	switch content[0] {
	case '"':
		var text string
		if err := json.Unmarshal(content, &text); err == nil {
			return text
		}
	case '[':
		var blocks []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		}
		if err := json.Unmarshal(content, &blocks); err == nil {
			var builder strings.Builder
			for _, block := range blocks {
				if block.Type == "text" && block.Text != "" {
					builder.WriteString(block.Text)
				}
			}
			return builder.String()
		}
	}
	return ""
}

func extractToolResultText(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var result struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if err := json.Unmarshal(raw, &result); err == nil {
		var parts []string
		for _, block := range result.Content {
			if block.Type == "text" && block.Text != "" {
				parts = append(parts, block.Text)
			}
		}
		if len(parts) > 0 {
			return truncateSummary(strings.Join(parts, "\n"), 200)
		}
	}
	var text string
	if err := json.Unmarshal(raw, &text); err == nil {
		return truncateSummary(text, 200)
	}
	return truncateSummary(string(raw), 200)
}

func truncateSummary(text string, maxRunes int) string {
	runes := []rune(text)
	if len(runes) <= maxRunes {
		return text
	}
	return string(runes[:maxRunes]) + "..."
}

func (p *Process) writeCommand(command piCommand) error {
	frame, err := json.Marshal(command)
	if err != nil {
		return fmt.Errorf("marshal pi %s command: %w", command.Type, err)
	}
	frame = append(frame, '\n')
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	select {
	case <-p.stop:
		return errors.New("driver process is closed")
	default:
	}
	if err := p.ctx.Err(); err != nil {
		return fmt.Errorf("driver process stopped: %w", err)
	}
	n, err := p.stdin.Write(frame)
	if err != nil {
		return fmt.Errorf("write pi %s command: %w", command.Type, err)
	}
	if n != len(frame) {
		return fmt.Errorf("write pi %s command: %w", command.Type, io.ErrShortWrite)
	}
	return nil
}

func parseNormalizedCommand(frame []byte) (string, string, error) {
	var command protocol.Command
	if err := json.Unmarshal(frame, &command); err != nil {
		return "", "", fmt.Errorf("decode command: %w", err)
	}
	if command.V != protocol.Version {
		return "", "", fmt.Errorf("unsupported protocol version %d", command.V)
	}
	switch command.Type {
	case protocol.CommandPrompt:
		var payload protocol.PromptPayload
		if err := json.Unmarshal(command.Payload, &payload); err != nil {
			return "", "", fmt.Errorf("decode prompt payload: %w", err)
		}
		if strings.TrimSpace(payload.Text) == "" {
			return "", "", errors.New("prompt text is empty")
		}
		return protocol.CommandPrompt, payload.Text, nil
	case protocol.CommandSteer:
		var payload protocol.SteerPayload
		if err := json.Unmarshal(command.Payload, &payload); err != nil {
			return "", "", fmt.Errorf("decode steer payload: %w", err)
		}
		if strings.TrimSpace(payload.Text) == "" {
			return "", "", errors.New("steer text is empty")
		}
		return protocol.CommandSteer, payload.Text, nil
	case protocol.CommandAbort:
		return protocol.CommandAbort, "", nil
	default:
		return "", "", fmt.Errorf("unsupported command %q", command.Type)
	}
}

func (p *Process) command(ctx context.Context, kind string, message string) (piResponse, error) {
	if err := ctx.Err(); err != nil {
		return piResponse{}, fmt.Errorf("send pi %s command: %w", kind, err)
	}
	p.stateMu.Lock()
	closing := p.closing
	p.stateMu.Unlock()
	if closing {
		return piResponse{}, errors.New("send pi command: driver process is closed")
	}
	select {
	case <-p.done:
		return piResponse{}, errors.New("send pi command: pi process has exited")
	default:
	}
	p.pendingMu.Lock()
	p.nextID++
	id := fmt.Sprintf("c%d", p.nextID)
	entry := pendingCommand{ch: make(chan piResponse, 1), kind: kind, message: message}
	p.pending[id] = entry
	p.pendingMu.Unlock()

	command := piCommand{ID: id, Type: kind, Message: message}
	if err := p.writeCommand(command); err != nil {
		p.removePending(id)
		return piResponse{}, err
	}
	select {
	case response, ok := <-entry.ch:
		if !ok {
			if err := p.Err(); err != nil {
				return piResponse{}, fmt.Errorf("pi %s command: %w", kind, err)
			}
			return piResponse{}, fmt.Errorf("pi %s command: pi exited", kind)
		}
		if !response.Success {
			detail := response.Error
			if detail == "" {
				detail = "command failed"
			}
			return response, fmt.Errorf("pi %s command: %s", kind, detail)
		}
		return response, nil
	case <-ctx.Done():
		p.removePending(id)
		return piResponse{}, fmt.Errorf("pi %s command: %w", kind, ctx.Err())
	case <-p.stop:
		p.removePending(id)
		return piResponse{}, errors.New("pi command: driver process is closed")
	case <-p.done:
		p.removePending(id)
		return piResponse{}, errors.New("pi command: pi process has exited")
	}
}

// Frames returns raw normalized event frame bytes emitted by the driver.
func (p *Process) Frames() <-chan []byte {
	return p.frames
}

// Send translates one normalized command frame to the Pi dialect, writes it to
// the child, and waits for the correlated Pi response.
func (p *Process) Send(ctx context.Context, frame []byte) error {
	kind, message, err := parseNormalizedCommand(frame)
	if err != nil {
		return fmt.Errorf("send driver command: %w", err)
	}
	if _, err := p.command(ctx, kind, message); err != nil {
		return fmt.Errorf("send driver command: %w", err)
	}
	return nil
}

// Close requests an orderly Pi shutdown via stdin EOF, escalating to a kill
// after the configured grace period, and closes the frames channel.
func (p *Process) Close() error {
	p.closeOnce.Do(func() {
		p.stateMu.Lock()
		p.closing = true
		p.stateMu.Unlock()
		close(p.stop)

		var errs []error
		if err := p.stdin.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
			errs = append(errs, fmt.Errorf("close pi stdin: %w", err))
		}
		timer := time.NewTimer(p.closeWait)
		defer timer.Stop()
		select {
		case <-p.done:
		case <-timer.C:
			p.cancel()
			if p.cmd.Process != nil {
				if err := p.cmd.Process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
					errs = append(errs, fmt.Errorf("kill pi process: %w", err))
				}
			}
			<-p.done
		}
		p.cancel()
		p.closeErr = errors.Join(errs...)
	})
	return p.closeErr
}

// SessionFile returns the Pi session file path last reported by get_state, or
// the empty string before get_state has answered.
func (p *Process) SessionFile() string {
	p.stateMu.Lock()
	defer p.stateMu.Unlock()
	return p.sessionFile
}

// Err returns the child read/exit error after Frames is closed, if any.
func (p *Process) Err() error {
	p.errMu.Lock()
	defer p.errMu.Unlock()
	return p.err
}
