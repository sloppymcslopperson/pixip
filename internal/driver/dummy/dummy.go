// Package dummy implements a scripting harness driver for development and tests.
package dummy

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

// Config describes one dummy driver session created at startup.
type Config struct {
	SessionID    string
	Delay        time.Duration
	Capabilities []string
	Script       *Script
}

var defaultCapabilities = []string{"prompt", "stream"}

func resolveCapabilities(caps []string) []string {
	if caps == nil {
		return append([]string(nil), defaultCapabilities...)
	}
	return append([]string(nil), caps...)
}

func singleScript(scripts []*Script) (*Script, error) {
	if len(scripts) > 1 {
		return nil, errors.New("at most one script may be supplied")
	}
	if len(scripts) == 1 {
		return scripts[0], nil
	}
	return nil, nil
}

// Run serves commands from r as a dummy harness driver until r closes or ctx
// is cancelled. An optional script defines the responses per turn; when the
// script is nil or exhausted, the built-in echo turn is used.
func Run(ctx context.Context, r io.Reader, w io.Writer, sessionID string, delay time.Duration, scripts ...*Script) error {
	script, err := singleScript(scripts)
	if err != nil {
		return err
	}
	return RunWithConfig(ctx, r, w, Config{
		SessionID: sessionID,
		Delay:     delay,
		Script:    script,
	})
}

// RunWithConfig serves commands from r using an explicit dummy session config,
// including the capabilities advertised in session.ready.
func RunWithConfig(ctx context.Context, r io.Reader, w io.Writer, cfg Config) error {
	if cfg.SessionID == "" {
		return errors.New("session id is empty")
	}
	if cfg.Delay < 0 {
		return errors.New("delay must be non-negative")
	}
	if err := cfg.Script.Validate(); err != nil {
		return fmt.Errorf("validate dummy script: %w", err)
	}
	capabilities := resolveCapabilities(cfg.Capabilities)

	em := &emitter{
		sessionID: cfg.SessionID,
		write: func(frame []byte) error {
			line := make([]byte, 0, len(frame)+1)
			line = append(line, frame...)
			line = append(line, '\n')
			n, err := w.Write(line)
			if err != nil {
				return fmt.Errorf("write frame: %w", err)
			}
			if n != len(line) {
				return fmt.Errorf("write frame: %w", io.ErrShortWrite)
			}
			return nil
		},
	}
	if err := emit(em, protocol.EventSessionReady, protocol.SessionReadyPayload{
		Driver:       "dummy",
		Capabilities: capabilities,
	}); err != nil {
		return fmt.Errorf("emit session ready: %w", err)
	}

	turns := make(chan string, 8)
	workerDone := make(chan error, 1)
	engine := &turnEngine{em: em, script: cfg.Script, delay: cfg.Delay}
	go func() {
		workerDone <- engine.run(ctx, turns)
	}()

	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 16*1024), 1024*1024)
	var readErr error
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		if err := handleCommand(ctx, em, line, turns, capabilities); err != nil {
			readErr = err
			break
		}
	}
	if err := scanner.Err(); err != nil && readErr == nil {
		readErr = fmt.Errorf("read driver commands: %w", err)
	}
	close(turns)
	workErr := <-workerDone
	if readErr != nil {
		return readErr
	}
	if workErr != nil {
		return fmt.Errorf("run dummy turns: %w", workErr)
	}
	return nil
}

func handleCommand(ctx context.Context, em *emitter, frame []byte, turns chan<- string, capabilities []string) error {
	var cmd protocol.Command
	if err := json.Unmarshal(frame, &cmd); err != nil {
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
		return enqueueTurn(ctx, turns, payload.Text)
	case protocol.CommandSteer:
		if !hasCapability(capabilities, "steer") {
			return emitError(em, fmt.Sprintf("unsupported command %q", cmd.Type))
		}
		var payload protocol.SteerPayload
		if err := json.Unmarshal(cmd.Payload, &payload); err != nil {
			return emitError(em, fmt.Sprintf("invalid steer payload: %v", err))
		}
		if strings.TrimSpace(payload.Text) == "" {
			return emitError(em, "steer text is empty")
		}
		return enqueueTurn(ctx, turns, payload.Text)
	default:
		return emitError(em, fmt.Sprintf("unsupported command %q", cmd.Type))
	}
}

func enqueueTurn(ctx context.Context, turns chan<- string, text string) error {
	select {
	case turns <- text:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("queue turn: %w", ctx.Err())
	}
}

func hasCapability(capabilities []string, want string) bool {
	for _, capability := range capabilities {
		if capability == want {
			return true
		}
	}
	return false
}
