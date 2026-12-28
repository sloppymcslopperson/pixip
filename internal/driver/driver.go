// Package driver starts and communicates with harness driver child processes.
package driver

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"
)

// Process is a running driver child.
type Process interface {
	Frames() <-chan []byte
	Send(ctx context.Context, frame []byte) error
	Close() error
	Err() error
}

// Config describes how to start a driver process.
type Config struct {
	Path   string
	Args   []string
	Env    []string
	Stderr io.Writer
}

// Proc is a child-process driver.
type Proc struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	frames  chan []byte
	done    chan struct{}
	writeMu sync.Mutex

	closeOnce sync.Once
	closeErr  error
	closeMu   sync.Mutex

	errMu sync.Mutex
	err   error
}

// Start launches a driver process and begins reading its event frames.
func Start(ctx context.Context, cfg Config) (*Proc, error) {
	if cfg.Path == "" {
		return nil, errors.New("driver executable path is empty")
	}
	// #nosec G204 -- the driver executable and arguments are configured by trusted core.
	cmd := exec.CommandContext(ctx, cfg.Path, cfg.Args...)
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
		return nil, fmt.Errorf("open driver stdin: %w", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("open driver stdout: %w", err)
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start driver %q: %w", cfg.Path, err)
	}
	proc := &Proc{
		cmd:    cmd,
		stdin:  stdin,
		frames: make(chan []byte, 64),
		done:   make(chan struct{}),
	}
	go proc.readLoop(stdout)
	return proc, nil
}

// Frames returns raw event frame bytes emitted by the driver.
func (p *Proc) Frames() <-chan []byte {
	return p.frames
}

// Send writes one newline-terminated command frame to the driver.
func (p *Proc) Send(ctx context.Context, frame []byte) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("send driver command: %w", err)
	}
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	select {
	case <-p.done:
		return errors.New("send driver command: driver process is closed")
	default:
	}
	line := make([]byte, 0, len(frame)+1)
	line = append(line, frame...)
	line = append(line, '\n')
	n, err := p.stdin.Write(line)
	if err != nil {
		return fmt.Errorf("write driver command: %w", err)
	}
	if n != len(line) {
		return fmt.Errorf("write driver command: %w", io.ErrShortWrite)
	}
	return nil
}

// Close stops the driver process.
func (p *Proc) Close() error {
	p.closeOnce.Do(func() {
		close(p.done)
		var errs []error
		if err := p.stdin.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
			errs = append(errs, fmt.Errorf("close driver stdin: %w", err))
		}
		if p.cmd.Process != nil {
			if err := p.cmd.Process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
				errs = append(errs, fmt.Errorf("kill driver process: %w", err))
			}
		}
		p.closeMu.Lock()
		p.closeErr = errors.Join(errs...)
		p.closeMu.Unlock()
	})
	p.closeMu.Lock()
	defer p.closeMu.Unlock()
	return p.closeErr
}

// Err returns the driver read/exit error after Frames is closed, if any.
func (p *Proc) Err() error {
	p.errMu.Lock()
	defer p.errMu.Unlock()
	return p.err
}

func (p *Proc) setErr(err error) {
	if err == nil {
		return
	}
	p.errMu.Lock()
	if p.err == nil {
		p.err = err
	}
	p.errMu.Unlock()
}

func (p *Proc) readLoop(stdout io.Reader) {
	defer close(p.frames)

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 16*1024*1024)
	for scanner.Scan() {
		frame := append([]byte(nil), scanner.Bytes()...)
		select {
		case p.frames <- frame:
		case <-p.done:
			return
		}
	}
	if err := scanner.Err(); err != nil {
		p.setErr(fmt.Errorf("read driver output: %w", err))
	}
	if err := p.cmd.Wait(); err != nil {
		select {
		case <-p.done:
			// Expected during Close.
		default:
			p.setErr(fmt.Errorf("driver exited: %w", err))
		}
	}
}
