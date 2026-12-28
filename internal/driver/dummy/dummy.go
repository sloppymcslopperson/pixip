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

// Run serves commands from r as a dummy harness driver until r closes or ctx
// is cancelled. An optional script defines the responses per turn; when the
// script is nil or exhausted, the built-in echo turn is used.
func Run(ctx context.Context, r io.Reader, w io.Writer, sessionID string, delay time.Duration, scripts ...*Script) error {
	if sessionID == "" {
		return errors.New("session id is empty")
	}
	if delay < 0 {
		return errors.New("delay must be non-negative")
	}
	if len(scripts) > 1 {
		return errors.New("at most one script may be supplied")
	}
	var script *Script
	if len(scripts) == 1 {
		script = scripts[0]
	}
	if err := script.Validate(); err != nil {
		return fmt.Errorf("validate dummy script: %w", err)
	}

	em := &emitter{
		sessionID: sessionID,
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
		Capabilities: []string{"prompt", "stream"},
	}); err != nil {
		return fmt.Errorf("emit session ready: %w", err)
	}

	turns := make(chan string, 8)
	workerDone := make(chan error, 1)
	engine := &turnEngine{em: em, script: script, delay: delay}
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
		if err := handleCommand(ctx, em, line, turns); err != nil {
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

func handleCommand(ctx context.Context, em *emitter, frame []byte, turns chan<- string) error {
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
