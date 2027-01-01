package server

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/sloppymcslopperson/pixip/internal/hub"
	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

const (
	defaultPingInterval  = 30 * time.Second
	defaultPingTimeout   = 30 * time.Second
	defaultOverflowGrace = 200 * time.Millisecond
	wsHardReadLimit      = 4 * hub.MaxClientMessageBytes
	attachReadTimeout    = 30 * time.Second
	overflowWriteTimeout = 250 * time.Millisecond
)

var errSubscriberOverflow = errors.New("subscriber queue overflow")

type wsConfig struct {
	registry      *hub.Registry
	tracker       *wsTracker
	pingInterval  time.Duration
	pingTimeout   time.Duration
	overflowGrace time.Duration
}

// wsTracker keeps the live upgraded connections so the dev-only test route can
// force-close them to exercise unexpected-disconnect recovery. Production
// behaviour only records/removes a pointer per connection.
type wsTracker struct {
	mu    sync.Mutex
	conns map[*websocket.Conn]struct{}
}

func newWSTracker() *wsTracker {
	return &wsTracker{conns: make(map[*websocket.Conn]struct{})}
}

func (t *wsTracker) add(conn *websocket.Conn) {
	if t == nil {
		return
	}
	t.mu.Lock()
	t.conns[conn] = struct{}{}
	t.mu.Unlock()
}

func (t *wsTracker) remove(conn *websocket.Conn) {
	if t == nil {
		return
	}
	t.mu.Lock()
	delete(t.conns, conn)
	t.mu.Unlock()
}

func (t *wsTracker) closeAll() int {
	if t == nil {
		return 0
	}
	t.mu.Lock()
	conns := make([]*websocket.Conn, 0, len(t.conns))
	for conn := range t.conns {
		conns = append(conns, conn)
	}
	t.mu.Unlock()
	for _, conn := range conns {
		closeNow(conn)
	}
	return len(conns)
}

func newWSConfig(cfg Config, tracker *wsTracker) wsConfig {
	pingInterval := cfg.PingInterval
	if pingInterval <= 0 {
		pingInterval = defaultPingInterval
	}
	pingTimeout := cfg.PingTimeout
	if pingTimeout <= 0 {
		pingTimeout = defaultPingTimeout
	}
	overflowGrace := cfg.OverflowGrace
	if overflowGrace <= 0 {
		overflowGrace = defaultOverflowGrace
	}
	return wsConfig{
		registry:      cfg.Registry,
		tracker:       tracker,
		pingInterval:  pingInterval,
		pingTimeout:   pingTimeout,
		overflowGrace: overflowGrace,
	}
}

// hijackWriter clears connection deadlines installed by http.Server before
// handing the raw connection to coder/websocket, so ReadTimeout/WriteTimeout
// do not reap long-lived WebSocket connections.
type hijackWriter struct {
	http.ResponseWriter
}

func (w *hijackWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hijacker, ok := w.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, errors.New("response writer does not implement http.Hijacker")
	}
	conn, rw, err := hijacker.Hijack()
	if err != nil {
		return nil, nil, fmt.Errorf("hijack connection: %w", err)
	}
	if err := conn.SetDeadline(time.Time{}); err != nil {
		closeErr := conn.Close()
		return nil, nil, errors.Join(
			fmt.Errorf("clear hijacked connection deadlines: %w", err),
			closeErr,
		)
	}
	return conn, rw, nil
}

func (w *hijackWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func checkOrigin(r *http.Request) error {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return errors.New("missing Origin header")
	}
	u, err := url.Parse(origin)
	if err != nil {
		return fmt.Errorf("parse Origin header: %w", err)
	}
	if u.Scheme == "" || u.Host == "" {
		return errors.New("origin header is not a valid origin URL")
	}
	if !strings.EqualFold(u.Host, r.Host) {
		return fmt.Errorf("origin %q does not match request host %q", u.Host, r.Host)
	}
	return nil
}

func handleWS(cfg wsConfig) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := checkOrigin(r); err != nil {
			log.Printf("websocket upgrade rejected: %v", err)
			http.Error(w, http.StatusText(http.StatusForbidden), http.StatusForbidden)
			return
		}
		if cfg.registry == nil {
			http.Error(w, "no session registry", http.StatusServiceUnavailable)
			return
		}

		conn, err := websocket.Accept(&hijackWriter{ResponseWriter: w}, r, nil)
		if err != nil {
			log.Printf("accept websocket: %v", err)
			return
		}
		conn.SetReadLimit(wsHardReadLimit)
		cfg.tracker.add(conn)
		defer cfg.tracker.remove(conn)

		attachCtx, cancelAttach := context.WithTimeout(r.Context(), attachReadTimeout)
		lastSeenSeq, sessionFile, err := readAttach(attachCtx, conn)
		cancelAttach()
		if err != nil {
			log.Printf("websocket attach rejected: %v", err)
			closeNow(conn)
			return
		}

		sub, err := cfg.registry.Attach(r.Context(), lastSeenSeq, sessionFile)
		if err != nil {
			var rejected *hub.AttachRejectedError
			if errors.As(err, &rejected) && len(rejected.Frame) > 0 {
				writeCtx, cancelWrite := context.WithTimeout(r.Context(), attachReadTimeout)
				if writeErr := conn.Write(writeCtx, websocket.MessageText, rejected.Frame); writeErr != nil {
					log.Printf("write attach rejection frame: %v", writeErr)
				}
				cancelWrite()
			}
			log.Printf("attach websocket subscriber: %v", err)
			closeNow(conn)
			return
		}
		defer cfg.registry.Detach(context.WithoutCancel(r.Context()), sub)

		connCtx, cancel := context.WithCancel(r.Context())
		defer cancel()

		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			err := writePump(connCtx, conn, sub, cfg.overflowGrace)
			if err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, errSubscriberOverflow) {
				log.Printf("websocket writer: %v", err)
			}
			cancel()
			closeNow(conn)
		}()
		go func() {
			defer wg.Done()
			err := pingLoop(connCtx, conn, cfg.pingInterval, cfg.pingTimeout)
			if err != nil && !errors.Is(err, context.Canceled) {
				log.Printf("websocket ping: %v", err)
			}
			cancel()
			closeNow(conn)
		}()

		readErr := readCommands(connCtx, conn, cfg.registry, sub)
		if readErr != nil && !errors.Is(readErr, context.Canceled) && !isNormalClose(readErr) {
			log.Printf("websocket reader: %v", readErr)
		}
		cancel()
		closeNow(conn)
		wg.Wait()
	}
}

func readAttach(ctx context.Context, conn *websocket.Conn) (uint64, string, error) {
	typ, data, err := conn.Read(ctx)
	if err != nil {
		return 0, "", fmt.Errorf("read attach frame: %w", err)
	}
	if typ != websocket.MessageText {
		return 0, "", errors.New("attach frame must be a text message")
	}
	if len(data) > hub.MaxClientMessageBytes {
		return 0, "", fmt.Errorf("attach frame exceeds %d bytes", hub.MaxClientMessageBytes)
	}
	var cmd protocol.Command
	if err := json.Unmarshal(data, &cmd); err != nil {
		return 0, "", fmt.Errorf("decode attach frame: %w", err)
	}
	if cmd.V != protocol.Version {
		return 0, "", fmt.Errorf("unsupported protocol version %d", cmd.V)
	}
	if cmd.Type != protocol.CommandAttach {
		return 0, "", fmt.Errorf("first frame type = %q, want %q", cmd.Type, protocol.CommandAttach)
	}
	var payload protocol.AttachPayload
	if len(cmd.Payload) > 0 && string(cmd.Payload) != "null" {
		if err := json.Unmarshal(cmd.Payload, &payload); err != nil {
			return 0, "", fmt.Errorf("decode attach payload: %w", err)
		}
	}
	return payload.LastSeenSeq, payload.Session, nil
}

func readCommands(ctx context.Context, conn *websocket.Conn, registry *hub.Registry, sub *hub.Subscription) error {
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			return fmt.Errorf("read client command: %w", err)
		}
		if typ != websocket.MessageText {
			if rejectErr := registry.RejectCommand(ctx, sub, "client command must be a text message"); rejectErr != nil {
				return fmt.Errorf("reject binary command: %w", rejectErr)
			}
			continue
		}
		if len(data) > hub.MaxClientMessageBytes {
			reason := fmt.Sprintf("message exceeds %d bytes", hub.MaxClientMessageBytes)
			if rejectErr := registry.RejectCommand(ctx, sub, reason); rejectErr != nil {
				return fmt.Errorf("reject oversized command: %w", rejectErr)
			}
			continue
		}
		if err := registry.HandleClientCommand(ctx, sub, data); err != nil {
			if ctx.Err() != nil {
				return fmt.Errorf("handle client command: %w", ctx.Err())
			}
			return fmt.Errorf("handle client command: %w", err)
		}
	}
}

func writePump(ctx context.Context, conn *websocket.Conn, sub *hub.Subscription, overflowGrace time.Duration) error {
	writerDone := make(chan struct{})
	defer close(writerDone)
	go func() {
		select {
		case <-sub.Overflow():
			timer := time.NewTimer(overflowGrace)
			defer timer.Stop()
			select {
			case <-timer.C:
				closeNow(conn)
			case <-writerDone:
			}
		case <-ctx.Done():
		}
	}()

	overflow := sub.Overflow()
	for {
		// Prefer the overflow close frame over remaining queued frames.
		select {
		case <-overflow:
			return writeOverflowFrame(ctx, conn, sub)
		default:
		}

		select {
		case <-ctx.Done():
			return fmt.Errorf("websocket write pump: %w", ctx.Err())
		case <-sub.Done():
			return nil
		case <-overflow:
			return writeOverflowFrame(ctx, conn, sub)
		case frame, ok := <-sub.Frames():
			if !ok {
				return nil
			}
			if err := conn.Write(ctx, websocket.MessageText, frame); err != nil {
				select {
				case <-overflow:
					if overflowErr := writeOverflowFrame(ctx, conn, sub); overflowErr != nil {
						return overflowErr
					}
					return errSubscriberOverflow
				default:
				}
				return fmt.Errorf("write event frame: %w", err)
			}
		}
	}
}

func writeOverflowFrame(ctx context.Context, conn *websocket.Conn, sub *hub.Subscription) error {
	frame := sub.OverflowFrame()
	if len(frame) == 0 {
		return errSubscriberOverflow
	}
	writeCtx, cancel := context.WithTimeout(ctx, overflowWriteTimeout)
	defer cancel()
	if err := conn.Write(writeCtx, websocket.MessageText, frame); err != nil {
		return fmt.Errorf("write overflow status frame: %w", err)
	}
	return errSubscriberOverflow
}

func pingLoop(ctx context.Context, conn *websocket.Conn, interval, timeout time.Duration) error {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return fmt.Errorf("websocket ping loop: %w", ctx.Err())
		case <-ticker.C:
			pingCtx, cancel := context.WithTimeout(ctx, timeout)
			err := conn.Ping(pingCtx)
			cancel()
			if err != nil {
				return fmt.Errorf("ping websocket: %w", err)
			}
		}
	}
}

func closeNow(conn *websocket.Conn) {
	if err := conn.CloseNow(); err != nil && !errors.Is(err, net.ErrClosed) {
		log.Printf("force close websocket: %v", err)
	}
}

func isNormalClose(err error) bool {
	if errors.Is(err, net.ErrClosed) {
		return true
	}
	status := websocket.CloseStatus(err)
	return status == websocket.StatusNormalClosure || status == websocket.StatusGoingAway
}
