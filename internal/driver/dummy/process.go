package dummy

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

// Process is an in-process dummy driver implementing the hub-facing
// driver.Process seam. It shares the scripting and turn engine with Run.
type Process struct {
	frames       chan []byte
	prompts      chan string
	capabilities []string

	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}
	em     *emitter

	frameMu      sync.RWMutex
	framesClosed bool

	stateMu sync.Mutex
	closed  bool

	closeOnce sync.Once
	closeErr  error

	errMu sync.Mutex
	err   error
}

// NewProcess starts an in-process dummy driver. An optional script defines the
// responses per turn; when nil or exhausted, the built-in echo turn is used.
func NewProcess(ctx context.Context, sessionID string, delay time.Duration, scripts ...*Script) (*Process, error) {
	script, err := singleScript(scripts)
	if err != nil {
		return nil, err
	}
	return NewProcessWithConfig(ctx, Config{
		SessionID: sessionID,
		Delay:     delay,
		Script:    script,
	})
}

// NewProcessWithConfig starts an in-process dummy driver with an explicit
// session config, including the capabilities advertised in session.ready.
func NewProcessWithConfig(ctx context.Context, cfg Config) (*Process, error) {
	if ctx == nil {
		return nil, errors.New("context is nil")
	}
	if cfg.SessionID == "" {
		return nil, errors.New("session id is empty")
	}
	if cfg.Delay < 0 {
		return nil, errors.New("delay must be non-negative")
	}
	if err := cfg.Script.Validate(); err != nil {
		return nil, fmt.Errorf("validate dummy script: %w", err)
	}
	capabilities := resolveCapabilities(cfg.Capabilities)

	pctx, cancel := context.WithCancel(ctx)
	p := &Process{
		frames:       make(chan []byte, 64),
		prompts:      make(chan string, 8),
		capabilities: capabilities,
		ctx:          pctx,
		cancel:       cancel,
		done:         make(chan struct{}),
	}
	p.em = &emitter{sessionID: cfg.SessionID, write: p.writeFrame}
	engine := &turnEngine{em: p.em, script: cfg.Script, delay: cfg.Delay}

	go func() {
		defer close(p.done)
		defer p.closeFrames()
		defer p.cancel()
		if err := emit(p.em, protocol.EventSessionReady, protocol.SessionReadyPayload{
			Driver:       "dummy",
			Capabilities: capabilities,
		}); err != nil {
			p.recordError(err)
			return
		}
		if err := engine.run(pctx, p.prompts); err != nil {
			p.recordError(err)
		}
	}()

	return p, nil
}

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

func (p *Process) recordError(err error) {
	if err == nil {
		return
	}
	p.stateMu.Lock()
	closed := p.closed
	p.stateMu.Unlock()
	if closed {
		return
	}
	p.errMu.Lock()
	if p.err == nil {
		p.err = err
	}
	p.errMu.Unlock()
}

// Frames returns raw event frame bytes emitted by the driver.
func (p *Process) Frames() <-chan []byte {
	return p.frames
}

// Send delivers one command frame to the driver.
func (p *Process) Send(ctx context.Context, frame []byte) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("send driver command: %w", err)
	}
	p.stateMu.Lock()
	closed := p.closed
	p.stateMu.Unlock()
	if closed {
		return errors.New("send driver command: driver process is closed")
	}
	if err := p.ctx.Err(); err != nil {
		return fmt.Errorf("send driver command: %w", err)
	}

	sendCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(p.ctx, cancel)
	defer stop()
	if err := handleCommand(sendCtx, p.em, frame, p.prompts, p.capabilities); err != nil {
		return fmt.Errorf("handle driver command: %w", err)
	}
	return nil
}

// Close stops the in-process driver and closes its frames channel.
func (p *Process) Close() error {
	p.closeOnce.Do(func() {
		p.stateMu.Lock()
		p.closed = true
		p.stateMu.Unlock()
		p.cancel()
		<-p.done
	})
	return p.closeErr
}

// Err returns the driver error after Frames is closed, if any.
func (p *Process) Err() error {
	p.errMu.Lock()
	defer p.errMu.Unlock()
	return p.err
}
