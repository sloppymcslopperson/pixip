// Package hub owns the in-process session registry and event fan-out loop.
//
// It is pure Go with no HTTP knowledge. The registry owns one live driver,
// forwards the driver's normalized event frame bytes verbatim to subscribers,
// passes every frame to the append-only sink off the fan-out loop, and emits
// hub control-plane frames in a separate monotonic sequence space.
package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/driver"
	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

// DefaultQueueSize is the per-subscriber bounded frame queue length.
const DefaultQueueSize = 256

// DefaultReplayLimit is the default maximum number of driver frames replayed
// on attach (matching the prototype transcript window).
const DefaultReplayLimit = 200

// MaxClientMessageBytes bounds one upstream client command frame.
const MaxClientMessageBytes = 1 << 20

// ErrClosed reports that the registry event loop is no longer running.
var ErrClosed = errors.New("hub registry is closed")

// Sink receives every frame on the session stream in wire order. Implementations
// must not re-encode forwarded driver frames.
type Sink interface {
	Append(ctx context.Context, frame []byte) error
}

// SinkFunc adapts a function to Sink.
type SinkFunc func(ctx context.Context, frame []byte) error

// Append calls f.
func (f SinkFunc) Append(ctx context.Context, frame []byte) error {
	return f(ctx, frame)
}

func discardSink() Sink {
	return SinkFunc(func(context.Context, []byte) error { return nil })
}

// ReplayResult is one bounded replay of stored driver frames in order.
type ReplayResult struct {
	Frames    [][]byte
	Truncated bool
	OldestSeq uint64
}

// Replayer reads stored driver frames with seq greater than lastSeenSeq,
// capped to the most recent limit frames (limit <= 0 means no cap).
type Replayer interface {
	Replay(ctx context.Context, sessionID string, lastSeenSeq uint64, limit int) (ReplayResult, error)
}

// SessionMeta mirrors the driver's session metadata probe result.
type SessionMeta struct {
	ID            string
	Name          string
	Cwd           string
	SchemaVersion int
	FirstUserText string
}

// HistoryPage mirrors one newest-first paged window from the driver.
type HistoryPage struct {
	Frames     [][]byte
	NextCursor int64
	HasMore    bool
	Warnings   []string
}

// HistorySource is the driver-owned read-only history reader seam.
type HistorySource interface {
	ReadSessionMeta(ctx context.Context, path string) (SessionMeta, error)
	ReadHistoryPage(ctx context.Context, path, sessionID string, before int64, limit int) (HistoryPage, error)
}

// SessionSummary is one driver-enumerated native session file.
type SessionSummary struct {
	File  string
	ID    string
	Label string
	Mtime time.Time
	Size  int64
	// Live marks the entry whose file is the currently live session's own
	// file. It is listed like any other session but links to the live session
	// screen instead of a read-only attach.
	Live bool
}

// SessionLister is the driver-owned native session enumeration seam.
type SessionLister interface {
	ListSessions(ctx context.Context, dir string) ([]SessionSummary, error)
}

// AttachRejectedError reports a refused attach together with the explanatory
// control frame the WebSocket handler should deliver before closing.
type AttachRejectedError struct {
	Reason string
	Frame  []byte
}

func (e *AttachRejectedError) Error() string {
	return e.Reason
}

// Config configures the single-session hub registry.
type Config struct {
	SessionID     string
	Process       driver.Process
	Sink          Sink
	Replayer      Replayer
	HistorySource HistorySource
	SessionLister SessionLister
	SessionsDir   string
	LiveFile      func() string
	ReplayLimit   int
	QueueSize     int
	Logger        *slog.Logger
}

// Subscription is one attached client's ordered view of the session stream.
// Live frames share a bounded queue; replay frames stream ahead of live frames
// without counting against that bound, and live frames are held until replay
// completes.
type Subscription struct {
	limit    int
	frames   chan []byte
	signal   chan struct{}
	stopCh   chan struct{}
	stopOnce sync.Once

	readOnly *readOnlySession

	mu          sync.Mutex
	pending     []pendingFrame
	held        []pendingFrame
	replaying   bool
	stopped     bool
	livePending int

	overflowSignal chan struct{}
	overflowOnce   sync.Once
	overflowMu     sync.RWMutex
	overflowFrame  []byte

	done     chan struct{}
	doneOnce sync.Once
}

type pendingFrame struct {
	frame []byte
	live  bool
}

func newSubscription(size int, replaying bool) *Subscription {
	s := &Subscription{
		limit:          size,
		frames:         make(chan []byte),
		signal:         make(chan struct{}, 1),
		stopCh:         make(chan struct{}),
		replaying:      replaying,
		overflowSignal: make(chan struct{}),
		done:           make(chan struct{}),
	}
	go s.pump()
	return s
}

// Frames returns the subscriber's ordered frame stream.
func (s *Subscription) Frames() <-chan []byte {
	return s.frames
}

// Overflow is closed when the subscriber's bounded queue overflowed and the
// hub disconnected it. OverflowFrame carries the final control status frame.
func (s *Subscription) Overflow() <-chan struct{} {
	return s.overflowSignal
}

// OverflowFrame returns the final control status frame set at overflow.
func (s *Subscription) OverflowFrame() []byte {
	s.overflowMu.RLock()
	defer s.overflowMu.RUnlock()
	return s.overflowFrame
}

// Done is closed when the registry shuts down.
func (s *Subscription) Done() <-chan struct{} {
	return s.done
}

func (s *Subscription) pump() {
	for {
		s.mu.Lock()
		if s.stopped {
			s.mu.Unlock()
			return
		}
		if len(s.pending) == 0 {
			s.mu.Unlock()
			select {
			case <-s.signal:
			case <-s.stopCh:
				return
			case <-s.done:
				return
			}
			continue
		}
		next := s.pending[0]
		copy(s.pending, s.pending[1:])
		s.pending[len(s.pending)-1] = pendingFrame{}
		s.pending = s.pending[:len(s.pending)-1]
		s.mu.Unlock()

		select {
		case s.frames <- next.frame:
			if next.live {
				s.mu.Lock()
				if s.livePending > 0 {
					s.livePending--
				}
				s.mu.Unlock()
			}
		case <-s.stopCh:
			return
		case <-s.done:
			return
		}
	}
}

func (s *Subscription) signalLocked() {
	select {
	case s.signal <- struct{}{}:
	default:
	}
}

// enqueuePre adds a frame ahead of live traffic (attach.ack and replay frames)
// without counting it against the bounded live queue.
func (s *Subscription) enqueuePre(frame []byte) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped {
		return false
	}
	s.pending = append(s.pending, pendingFrame{frame: frame})
	s.signalLocked()
	return true
}

// enqueue adds a live frame subject to the bounded queue. While replay is in
// progress live frames are held and released in order once replay finishes.
func (s *Subscription) enqueue(frame []byte) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped {
		return false
	}
	if s.livePending >= s.limit {
		return false
	}
	s.livePending++
	if s.replaying {
		s.held = append(s.held, pendingFrame{frame: frame, live: true})
		return true
	}
	s.pending = append(s.pending, pendingFrame{frame: frame, live: true})
	s.signalLocked()
	return true
}

func (s *Subscription) finishReplay() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.replaying || s.stopped {
		s.replaying = false
		return
	}
	s.replaying = false
	if len(s.held) > 0 {
		s.pending = append(s.pending, s.held...)
		s.held = nil
		s.signalLocked()
	}
}

func (s *Subscription) stopPump() {
	s.stopOnce.Do(func() {
		s.mu.Lock()
		s.stopped = true
		s.pending = nil
		s.held = nil
		s.livePending = 0
		s.mu.Unlock()
		close(s.stopCh)
	})
}

func (s *Subscription) markOverflow(frame []byte) {
	s.overflowOnce.Do(func() {
		s.overflowMu.Lock()
		s.overflowFrame = frame
		s.overflowMu.Unlock()
		close(s.overflowSignal)
	})
}

func (s *Subscription) closeDone() {
	s.doneOnce.Do(func() {
		close(s.done)
	})
}

type controlRequest struct {
	typ     string
	payload json.RawMessage
	target  *Subscription
	nostore bool
	done    chan error
}

type truncateRequest struct {
	payload json.RawMessage
	reply   chan truncateResult
}

type truncateResult struct {
	frame []byte
	err   error
}

type sinkJobKind int

const (
	sinkAppend sinkJobKind = iota
	sinkReplay
)

type sinkJob struct {
	kind        sinkJobKind
	frame       []byte
	sub         *Subscription
	lastSeenSeq uint64
}

type readOnlySession struct {
	basename  string
	path      string
	sessionID string
}

type readOnlyAttach struct {
	session    readOnlySession
	frames     [][]byte
	nextCursor int64
	hasMore    bool
	warnings   []string
}

type attachRequest struct {
	lastSeenSeq uint64
	readOnly    *readOnlyAttach
	reply       chan attachResult
}

type attachResult struct {
	sub *Subscription
	err error
}

type historyPageRequest struct {
	sub        *Subscription
	sessionID  string
	frames     [][]byte
	nextCursor int64
	hasMore    bool
	warnings   []string
	reply      chan error
}

type attachRejectRequest struct {
	sessionID string
	reason    string
	reply     chan rejectResult
}

type rejectResult struct {
	frame []byte
	err   error
}

type commandRequest struct {
	sub *Subscription
	raw []byte
}

// Registry owns one session and its event stream.
type Registry struct {
	sessionID   string
	proc        driver.Process
	sink        Sink
	replayer    Replayer
	history     HistorySource
	lister      SessionLister
	sessionsDir string
	liveFile    func() string
	replayLimit int
	queueSize   int
	logger      *slog.Logger

	ctx    context.Context
	cancel context.CancelFunc

	controls      chan controlRequest
	attaches      chan attachRequest
	attachRejects chan attachRejectRequest
	historyPages  chan historyPageRequest
	detaches      chan *Subscription
	commands      chan commandRequest
	truncates     chan truncateRequest

	sinkMu      sync.Mutex
	sinkQueue   []sinkJob
	sinkWake    chan struct{}
	sinkClosing bool

	loopDone chan struct{}
	ready    chan struct{}
	workerWG sync.WaitGroup

	closeOnce sync.Once
	closeErr  error

	// Event-loop-owned state.
	subs       map[*Subscription]struct{}
	state      string
	controlSeq uint64
}

// New starts the hub event loop and emits session.started. The registry owns
// the supplied driver process until Close is called.
func New(ctx context.Context, cfg Config) (*Registry, error) {
	if ctx == nil {
		return nil, errors.New("context is nil")
	}
	if cfg.SessionID == "" {
		return nil, errors.New("session id is empty")
	}
	if cfg.Process == nil {
		return nil, errors.New("driver process is nil")
	}
	queueSize := cfg.QueueSize
	if queueSize <= 0 {
		queueSize = DefaultQueueSize
	}
	sink := cfg.Sink
	if sink == nil {
		sink = discardSink()
	}
	replayLimit := cfg.ReplayLimit
	if replayLimit <= 0 {
		replayLimit = DefaultReplayLimit
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}

	rctx, cancel := context.WithCancel(ctx)
	r := &Registry{
		sessionID:     cfg.SessionID,
		proc:          cfg.Process,
		sink:          sink,
		replayer:      cfg.Replayer,
		history:       cfg.HistorySource,
		lister:        cfg.SessionLister,
		sessionsDir:   cfg.SessionsDir,
		liveFile:      cfg.LiveFile,
		replayLimit:   replayLimit,
		queueSize:     queueSize,
		logger:        logger,
		ctx:           rctx,
		cancel:        cancel,
		controls:      make(chan controlRequest),
		attaches:      make(chan attachRequest),
		attachRejects: make(chan attachRejectRequest),
		historyPages:  make(chan historyPageRequest),
		detaches:      make(chan *Subscription, 64),
		commands:      make(chan commandRequest, 64),
		truncates:     make(chan truncateRequest, 16),
		sinkWake:      make(chan struct{}, 1),
		loopDone:      make(chan struct{}),
		ready:         make(chan struct{}),
		subs:          make(map[*Subscription]struct{}),
		state:         protocol.SessionStateRunning,
	}

	r.workerWG.Add(2)
	go r.runCommands()
	go r.runSink()
	go r.run()

	select {
	case <-r.ready:
		return r, nil
	case <-r.loopDone:
		cancel()
		r.workerWG.Wait()
		return nil, errors.New("hub registry stopped during startup")
	case <-ctx.Done():
		cancel()
		<-r.loopDone
		r.workerWG.Wait()
		return nil, fmt.Errorf("start hub registry: %w", ctx.Err())
	}
}

// SessionID returns the hub-generated session identity owned by the registry.
func (r *Registry) SessionID() string {
	return r.sessionID
}

func (r *Registry) run() {
	defer close(r.loopDone)

	startedRaw, err := marshalControlPayload(protocol.SessionStatusPayload{
		State: protocol.SessionStateRunning,
	})
	if err != nil {
		r.logger.Error("marshal session.started payload", "err", err)
	} else if err := r.broadcastLocked(protocol.EventSessionStarted, startedRaw); err != nil {
		r.logger.Error("emit session.started", "err", err)
	}
	close(r.ready)

	driverFrames := r.proc.Frames()
	for {
		select {
		case <-r.ctx.Done():
			r.onShutdownLocked()
			return
		case frame, ok := <-driverFrames:
			if !ok {
				r.onDriverEndedLocked()
				driverFrames = nil
				continue
			}
			r.forwardLocked(frame)
		case req := <-r.controls:
			sessionID := r.sessionID
			if req.target != nil && req.target.readOnly != nil {
				sessionID = req.target.readOnly.sessionID
			}
			frame, err := r.controlFrameForSessionLocked(sessionID, req.typ, req.payload, !req.nostore)
			if err != nil {
				req.done <- err
				continue
			}
			if req.target == nil {
				r.distributeLocked(frame)
			} else {
				r.sendTargetLocked(req.target, frame)
			}
			req.done <- nil
		case req := <-r.attachRejects:
			raw, err := marshalControlPayload(protocol.CommandRejectedPayload{Reason: req.reason})
			if err != nil {
				req.reply <- rejectResult{err: err}
				continue
			}
			frame, frameErr := r.controlFrameForSessionLocked(req.sessionID, protocol.EventCommandRejected, raw, false)
			req.reply <- rejectResult{frame: frame, err: frameErr}
		case req := <-r.historyPages:
			r.handleHistoryPageLocked(req)
		case req := <-r.attaches:
			r.handleAttachLocked(req)
		case req := <-r.truncates:
			frame, err := r.controlFrameLocked(protocol.EventReplayTruncated, req.payload)
			req.reply <- truncateResult{frame: frame, err: err}
		case sub := <-r.detaches:
			delete(r.subs, sub)
			sub.stopPump()
		}
	}
}

func (r *Registry) runCommands() {
	defer r.workerWG.Done()
	for {
		select {
		case <-r.ctx.Done():
			return
		case cmd := <-r.commands:
			if err := r.proc.Send(r.ctx, cmd.raw); err != nil {
				if r.ctx.Err() != nil {
					return
				}
				reason := fmt.Sprintf("driver rejected command: %v", err)
				if rejectErr := r.RejectCommand(r.ctx, cmd.sub, reason); rejectErr != nil {
					r.logger.Error("emit command.rejected after driver send failure", "err", rejectErr)
				}
			}
		}
	}
}

func (r *Registry) onDriverEndedLocked() {
	r.state = protocol.SessionStateStopped
	if err := r.proc.Err(); err != nil {
		if raw, marshalErr := marshalControlPayload(protocol.ErrorPayload{Message: err.Error()}); marshalErr != nil {
			r.logger.Error("marshal session.error payload", "err", marshalErr)
		} else if emitErr := r.broadcastLocked(protocol.EventSessionError, raw); emitErr != nil {
			r.logger.Error("emit session.error", "err", emitErr)
		}
		if raw, marshalErr := marshalControlPayload(protocol.SessionStatusPayload{
			State:  protocol.SessionStateStopped,
			Reason: "error",
		}); marshalErr != nil {
			r.logger.Error("marshal session.stopped payload", "err", marshalErr)
		} else if emitErr := r.broadcastLocked(protocol.EventSessionStopped, raw); emitErr != nil {
			r.logger.Error("emit session.stopped", "err", emitErr)
		}
		return
	}
	raw, err := marshalControlPayload(protocol.SessionStatusPayload{
		State:  protocol.SessionStateStopped,
		Reason: "driver ended",
	})
	if err != nil {
		r.logger.Error("marshal session.stopped payload", "err", err)
		return
	}
	if emitErr := r.broadcastLocked(protocol.EventSessionStopped, raw); emitErr != nil {
		r.logger.Error("emit session.stopped", "err", emitErr)
	}
}

func (r *Registry) onShutdownLocked() {
	r.state = protocol.SessionStateStopped
	raw, err := marshalControlPayload(protocol.SessionStatusPayload{
		State:  protocol.SessionStateStopped,
		Reason: "shutdown",
	})
	if err != nil {
		r.logger.Error("marshal session.stopped shutdown payload", "err", err)
	} else if emitErr := r.broadcastLocked(protocol.EventSessionStopped, raw); emitErr != nil {
		r.logger.Error("emit session.stopped on shutdown", "err", emitErr)
	}
	for sub := range r.subs {
		sub.closeDone()
		delete(r.subs, sub)
	}
}

func (r *Registry) forwardLocked(frame []byte) {
	r.appendSinkLocked(frame)
	r.distributeLocked(frame)
}

func (r *Registry) appendSinkLocked(frame []byte) {
	r.enqueueSink(sinkJob{kind: sinkAppend, frame: frame})
}

func (r *Registry) enqueueSink(job sinkJob) {
	r.sinkMu.Lock()
	if r.sinkClosing {
		r.sinkMu.Unlock()
		return
	}
	r.sinkQueue = append(r.sinkQueue, job)
	r.sinkMu.Unlock()
	select {
	case r.sinkWake <- struct{}{}:
	default:
	}
}

func (r *Registry) nextSinkJob() (sinkJob, bool) {
	for {
		r.sinkMu.Lock()
		if len(r.sinkQueue) > 0 {
			job := r.sinkQueue[0]
			copy(r.sinkQueue, r.sinkQueue[1:])
			r.sinkQueue[len(r.sinkQueue)-1] = sinkJob{}
			r.sinkQueue = r.sinkQueue[:len(r.sinkQueue)-1]
			r.sinkMu.Unlock()
			return job, true
		}
		closing := r.sinkClosing
		r.sinkMu.Unlock()
		if closing {
			return sinkJob{}, false
		}
		<-r.sinkWake
	}
}

func (r *Registry) closeSinkQueue() {
	r.sinkMu.Lock()
	r.sinkClosing = true
	r.sinkMu.Unlock()
	select {
	case r.sinkWake <- struct{}{}:
	default:
	}
}

func (r *Registry) runSink() {
	defer r.workerWG.Done()
	appendCtx := context.WithoutCancel(r.ctx)
	for {
		job, ok := r.nextSinkJob()
		if !ok {
			return
		}
		switch job.kind {
		case sinkAppend:
			if err := r.sink.Append(appendCtx, job.frame); err != nil {
				r.logger.Error("append hub sink", "err", err)
			}
		case sinkReplay:
			r.runReplayJob(job)
		}
	}
}

func (r *Registry) runReplayJob(job sinkJob) {
	sub := job.sub
	if sub == nil {
		return
	}
	defer sub.finishReplay()
	if r.replayer == nil {
		return
	}
	result, err := r.replayer.Replay(r.ctx, r.sessionID, job.lastSeenSeq, r.replayLimit)
	if err != nil {
		if r.ctx.Err() == nil {
			r.logger.Error("replay stored frames", "err", err)
		}
		return
	}
	if result.Truncated {
		raw, marshalErr := marshalControlPayload(protocol.ReplayTruncatedPayload{OldestSeq: result.OldestSeq})
		if marshalErr != nil {
			r.logger.Error("marshal replay.truncated payload", "err", marshalErr)
		} else {
			req := truncateRequest{
				payload: raw,
				reply:   make(chan truncateResult, 1),
			}
			select {
			case r.truncates <- req:
				select {
				case res := <-req.reply:
					if res.err != nil {
						r.logger.Error("emit replay.truncated", "err", res.err)
					} else if !sub.enqueuePre(res.frame) {
						return
					}
				case <-r.loopDone:
					return
				case <-r.ctx.Done():
					return
				}
			case <-r.loopDone:
				return
			case <-r.ctx.Done():
				return
			}
		}
	}
	for _, frame := range result.Frames {
		if !sub.enqueuePre(frame) {
			return
		}
	}
}

func (r *Registry) controlFrameLocked(typ string, payload json.RawMessage) ([]byte, error) {
	return r.controlFrameForSessionLocked(r.sessionID, typ, payload, true)
}

func (r *Registry) controlFrameForSessionLocked(
	sessionID, typ string,
	payload json.RawMessage,
	journal bool,
) ([]byte, error) {
	r.controlSeq++
	seq := r.controlSeq
	frame, err := protocol.MarshalEvent(sessionID, seq, typ, payload)
	if err != nil {
		return nil, fmt.Errorf("marshal control frame %s: %w", typ, err)
	}
	if journal {
		r.appendSinkLocked(frame)
	}
	return frame, nil
}

func (r *Registry) broadcastLocked(typ string, raw json.RawMessage) error {
	frame, err := r.controlFrameLocked(typ, raw)
	if err != nil {
		return err
	}
	r.distributeLocked(frame)
	return nil
}

func marshalControlPayload[T any](payload T) (json.RawMessage, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal control payload: %w", err)
	}
	return raw, nil
}

func (r *Registry) distributeLocked(frame []byte) {
	var overflowed []*Subscription
	for sub := range r.subs {
		if sub.readOnly != nil {
			continue
		}
		if !sub.enqueue(frame) {
			overflowed = append(overflowed, sub)
		}
	}
	for _, sub := range overflowed {
		delete(r.subs, sub)
		r.overflowLocked(sub)
	}
}

func (r *Registry) sendTargetLocked(sub *Subscription, frame []byte) {
	if sub == nil {
		return
	}
	if _, ok := r.subs[sub]; !ok {
		return
	}
	if sub.enqueue(frame) {
		return
	}
	delete(r.subs, sub)
	r.overflowLocked(sub)
}

func (r *Registry) overflowLocked(sub *Subscription) {
	sub.stopPump()
	raw, err := marshalControlPayload(protocol.SubscriberOverflowPayload{
		Reason: fmt.Sprintf("subscriber queue exceeded %d frames", r.queueSize),
	})
	if err != nil {
		r.logger.Error("marshal subscriber.overflow payload", "err", err)
		sub.markOverflow(nil)
		return
	}
	frame, err := r.controlFrameLocked(protocol.EventSubscriberOverflow, raw)
	if err != nil {
		r.logger.Error("emit subscriber.overflow", "err", err)
		sub.markOverflow(nil)
		return
	}
	sub.markOverflow(frame)
}

func (r *Registry) handleAttachLocked(req attachRequest) {
	if req.readOnly != nil {
		r.handleReadOnlyAttachLocked(req)
		return
	}
	replaying := r.replayer != nil
	sub := newSubscription(r.queueSize, replaying)
	r.subs[sub] = struct{}{}

	raw, err := marshalControlPayload(protocol.AttachAckPayload{
		SessionID: r.sessionID,
		State:     r.state,
	})
	if err != nil {
		delete(r.subs, sub)
		sub.stopPump()
		req.reply <- attachResult{err: fmt.Errorf("marshal attach.ack payload: %w", err)}
		return
	}
	frame, err := r.controlFrameLocked(protocol.EventAttachAck, raw)
	if err != nil {
		delete(r.subs, sub)
		sub.stopPump()
		req.reply <- attachResult{err: err}
		return
	}
	if replaying {
		if !sub.enqueuePre(frame) {
			delete(r.subs, sub)
			sub.stopPump()
			req.reply <- attachResult{err: errors.New("attach subscriber stopped")}
			return
		}
		r.enqueueSink(sinkJob{kind: sinkReplay, sub: sub, lastSeenSeq: req.lastSeenSeq})
	} else if !sub.enqueue(frame) {
		delete(r.subs, sub)
		sub.stopPump()
		req.reply <- attachResult{err: errors.New("attach queue unexpectedly full")}
		return
	}
	req.reply <- attachResult{sub: sub}
}

func (r *Registry) handleReadOnlyAttachLocked(req attachRequest) {
	sub := newSubscription(r.queueSize, false)
	sub.readOnly = &req.readOnly.session
	r.subs[sub] = struct{}{}

	raw, err := marshalControlPayload(protocol.AttachAckPayload{
		SessionID: req.readOnly.session.sessionID,
		State:     protocol.SessionStateReadOnly,
	})
	if err != nil {
		delete(r.subs, sub)
		sub.stopPump()
		req.reply <- attachResult{err: fmt.Errorf("marshal attach.ack payload: %w", err)}
		return
	}
	ackFrame, err := r.controlFrameForSessionLocked(
		req.readOnly.session.sessionID,
		protocol.EventAttachAck,
		raw,
		false,
	)
	if err != nil {
		delete(r.subs, sub)
		sub.stopPump()
		req.reply <- attachResult{err: err}
		return
	}
	sequence := make([][]byte, 0, len(req.readOnly.frames)+2)
	sequence = append(sequence, ackFrame)
	sequence = append(sequence, req.readOnly.frames...)
	windowFrame, err := r.historyWindowFrameLocked(
		req.readOnly.session.sessionID,
		req.readOnly.nextCursor,
		req.readOnly.hasMore,
		req.readOnly.warnings,
	)
	if err != nil {
		delete(r.subs, sub)
		sub.stopPump()
		req.reply <- attachResult{err: err}
		return
	}
	sequence = append(sequence, windowFrame)
	for _, frame := range sequence {
		if !sub.enqueuePre(frame) {
			delete(r.subs, sub)
			sub.stopPump()
			req.reply <- attachResult{err: errors.New("read-only attach subscriber stopped")}
			return
		}
	}
	req.reply <- attachResult{sub: sub}
}

func (r *Registry) handleHistoryPageLocked(req historyPageRequest) {
	if _, ok := r.subs[req.sub]; !ok {
		req.reply <- errors.New("subscription is no longer attached")
		return
	}
	for _, frame := range req.frames {
		if !req.sub.enqueuePre(frame) {
			req.reply <- errors.New("history subscriber stopped")
			return
		}
	}
	windowFrame, err := r.historyWindowFrameLocked(
		req.sessionID,
		req.nextCursor,
		req.hasMore,
		req.warnings,
	)
	if err != nil {
		req.reply <- err
		return
	}
	if !req.sub.enqueuePre(windowFrame) {
		req.reply <- errors.New("history subscriber stopped")
		return
	}
	req.reply <- nil
}

func (r *Registry) historyWindowFrameLocked(
	sessionID string,
	cursor int64,
	hasMore bool,
	warnings []string,
) ([]byte, error) {
	raw, err := marshalControlPayload(protocol.HistoryWindowPayload{
		Cursor:   cursor,
		HasMore:  hasMore,
		Warnings: warnings,
	})
	if err != nil {
		return nil, err
	}
	return r.controlFrameForSessionLocked(sessionID, protocol.EventHistoryWindow, raw, false)
}

func validateSessionBasename(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "", errors.New("session file name is empty")
	}
	if trimmed == "." || trimmed == ".." {
		return "", fmt.Errorf("invalid session file name %q", trimmed)
	}
	if strings.ContainsAny(trimmed, "/\\\x00") {
		return "", fmt.Errorf("invalid session file name %q: must be a plain basename", trimmed)
	}
	if filepath.Base(trimmed) != trimmed {
		return "", fmt.Errorf("invalid session file name %q: must be a plain basename", trimmed)
	}
	return trimmed, nil
}

func (r *Registry) attachRejection(ctx context.Context, sessionID, reason string) error {
	req := attachRejectRequest{
		sessionID: sessionID,
		reason:    reason,
		reply:     make(chan rejectResult, 1),
	}
	select {
	case r.attachRejects <- req:
	case <-r.loopDone:
		return ErrClosed
	case <-ctx.Done():
		return fmt.Errorf("reject attach: %w", ctx.Err())
	}
	select {
	case res := <-req.reply:
		if res.err != nil {
			return &AttachRejectedError{Reason: reason}
		}
		return &AttachRejectedError{Reason: reason, Frame: res.frame}
	case <-r.loopDone:
		return ErrClosed
	case <-ctx.Done():
		return fmt.Errorf("reject attach: %w", ctx.Err())
	}
}

func (r *Registry) attachReadOnly(ctx context.Context, sessionFile string) (*Subscription, error) {
	basename, err := validateSessionBasename(sessionFile)
	if err != nil {
		return nil, r.attachRejection(ctx, r.sessionID, err.Error())
	}
	if r.history == nil || r.sessionsDir == "" {
		return nil, r.attachRejection(ctx, r.sessionID, "read-only history is not configured")
	}
	path := filepath.Clean(filepath.Join(r.sessionsDir, basename))
	meta, err := r.history.ReadSessionMeta(ctx, path)
	if err != nil {
		return nil, r.attachRejection(ctx, r.sessionID, fmt.Sprintf("cannot read session %q: %v", basename, err))
	}
	if meta.ID == "" {
		return nil, r.attachRejection(ctx, r.sessionID, fmt.Sprintf("session file %q has no session id", basename))
	}
	if r.liveFile != nil {
		if live := r.liveFile(); live != "" && path == live {
			return nil, r.attachRejection(ctx, meta.ID, fmt.Sprintf("session file %q is the live session and cannot be opened read-only", basename))
		}
	}
	page, err := r.history.ReadHistoryPage(ctx, path, meta.ID, 0, 0)
	if err != nil {
		return nil, r.attachRejection(ctx, meta.ID, fmt.Sprintf("read history for %q: %v", basename, err))
	}
	req := attachRequest{
		readOnly: &readOnlyAttach{
			session: readOnlySession{
				basename:  basename,
				path:      path,
				sessionID: meta.ID,
			},
			frames:     page.Frames,
			nextCursor: page.NextCursor,
			hasMore:    page.HasMore,
			warnings:   page.Warnings,
		},
		reply: make(chan attachResult, 1),
	}
	select {
	case r.attaches <- req:
	case <-r.loopDone:
		return nil, ErrClosed
	case <-ctx.Done():
		return nil, fmt.Errorf("attach read-only subscriber: %w", ctx.Err())
	}
	select {
	case res := <-req.reply:
		if res.err != nil {
			return nil, res.err
		}
		return res.sub, nil
	case <-r.loopDone:
		return nil, ErrClosed
	case <-ctx.Done():
		return nil, fmt.Errorf("attach read-only subscriber: %w", ctx.Err())
	}
}

func (r *Registry) serveHistoryPage(ctx context.Context, sub *Subscription, sessionID string, page HistoryPage) error {
	req := historyPageRequest{
		sub:        sub,
		sessionID:  sessionID,
		frames:     page.Frames,
		nextCursor: page.NextCursor,
		hasMore:    page.HasMore,
		warnings:   page.Warnings,
		reply:      make(chan error, 1),
	}
	select {
	case r.historyPages <- req:
	case <-r.loopDone:
		return ErrClosed
	case <-ctx.Done():
		return fmt.Errorf("serve history page: %w", ctx.Err())
	}
	select {
	case err := <-req.reply:
		return err
	case <-r.loopDone:
		return ErrClosed
	case <-ctx.Done():
		return fmt.Errorf("serve history page: %w", ctx.Err())
	}
}

// ListSessions returns the driver-enumerated native session files under the
// configured sessions directory, newest-first. The currently live session's
// own file is listed with Live set so clients link it to the live session
// screen rather than a read-only attach.
func (r *Registry) ListSessions(ctx context.Context) ([]SessionSummary, error) {
	if r.lister == nil || r.sessionsDir == "" {
		return []SessionSummary{}, nil
	}
	entries, err := r.lister.ListSessions(ctx, r.sessionsDir)
	if err != nil {
		return nil, fmt.Errorf("list sessions: %w", err)
	}
	live := ""
	if r.liveFile != nil {
		if path := r.liveFile(); path != "" {
			live = filepath.Clean(path)
		}
	}
	filtered := make([]SessionSummary, 0, len(entries))
	for _, entry := range entries {
		basename, err := validateSessionBasename(entry.File)
		if err != nil {
			continue
		}
		path := filepath.Clean(filepath.Join(r.sessionsDir, basename))
		entry.File = basename
		entry.Live = live != "" && path == live
		filtered = append(filtered, entry)
	}
	return filtered, nil
}

// Attach registers a subscriber and queues its attach.ack control frame,
// followed by any replay of stored driver frames with seq greater than
// lastSeenSeq before live frames continue. A non-empty sessionFile selects a
// read-only attach to that basename under the configured sessions directory.
func (r *Registry) Attach(ctx context.Context, lastSeenSeq uint64, sessionFile string) (*Subscription, error) {
	if sessionFile != "" {
		return r.attachReadOnly(ctx, sessionFile)
	}
	req := attachRequest{
		lastSeenSeq: lastSeenSeq,
		reply:       make(chan attachResult, 1),
	}
	select {
	case r.attaches <- req:
	case <-r.loopDone:
		return nil, ErrClosed
	case <-ctx.Done():
		return nil, fmt.Errorf("attach subscriber: %w", ctx.Err())
	}
	select {
	case res := <-req.reply:
		if res.err != nil {
			return nil, res.err
		}
		return res.sub, nil
	case <-r.loopDone:
		return nil, ErrClosed
	case <-ctx.Done():
		return nil, fmt.Errorf("attach subscriber: %w", ctx.Err())
	}
}

// Detach removes a subscriber from the fan-out loop.
func (r *Registry) Detach(ctx context.Context, sub *Subscription) {
	if sub == nil {
		return
	}
	select {
	case r.detaches <- sub:
	case <-r.loopDone:
	case <-ctx.Done():
	}
}

func (r *Registry) emitControl(ctx context.Context, typ string, payload json.RawMessage, target *Subscription) error {
	return r.emitControlWithStore(ctx, typ, payload, target, true)
}

func (r *Registry) emitControlUnstored(ctx context.Context, typ string, payload json.RawMessage, target *Subscription) error {
	return r.emitControlWithStore(ctx, typ, payload, target, false)
}

func (r *Registry) emitControlWithStore(
	ctx context.Context,
	typ string,
	payload json.RawMessage,
	target *Subscription,
	store bool,
) error {
	req := controlRequest{
		typ:     typ,
		payload: payload,
		target:  target,
		nostore: !store,
		done:    make(chan error, 1),
	}
	select {
	case r.controls <- req:
	case <-r.loopDone:
		return ErrClosed
	case <-ctx.Done():
		return fmt.Errorf("emit control frame %s: %w", typ, ctx.Err())
	}
	select {
	case err := <-req.done:
		return err
	case <-r.loopDone:
		return ErrClosed
	case <-ctx.Done():
		return fmt.Errorf("emit control frame %s: %w", typ, ctx.Err())
	}
}

// RejectCommand emits a targeted command.rejected control frame and journals
// it through the sink. It never forwards anything to the driver.
func (r *Registry) RejectCommand(ctx context.Context, sub *Subscription, reason string) error {
	raw, err := marshalControlPayload(protocol.CommandRejectedPayload{Reason: reason})
	if err != nil {
		return err
	}
	var emitErr error
	if sub != nil && sub.readOnly != nil {
		emitErr = r.emitControlUnstored(ctx, protocol.EventCommandRejected, raw, sub)
	} else {
		emitErr = r.emitControl(ctx, protocol.EventCommandRejected, raw, sub)
	}
	if emitErr != nil {
		return fmt.Errorf("emit command.rejected: %w", emitErr)
	}
	return nil
}

func (r *Registry) rejectReadOnlyCommand(ctx context.Context, sub *Subscription, reason string) error {
	return r.RejectCommand(ctx, sub, reason)
}

func (r *Registry) handleHistoryBefore(ctx context.Context, sub *Subscription, raw json.RawMessage) error {
	if sub == nil || sub.readOnly == nil {
		return r.RejectCommand(ctx, sub, "history.before requires a read-only session")
	}
	var payload protocol.HistoryBeforePayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		return r.rejectReadOnlyCommand(ctx, sub, fmt.Sprintf("invalid history.before payload: %v", err))
	}
	basename, err := validateSessionBasename(payload.Session)
	if err != nil {
		return r.rejectReadOnlyCommand(ctx, sub, err.Error())
	}
	if basename != sub.readOnly.basename {
		return r.rejectReadOnlyCommand(ctx, sub, "history.before session does not match attached session")
	}
	if payload.Cursor < 0 {
		return r.rejectReadOnlyCommand(ctx, sub, fmt.Sprintf("invalid history cursor %d", payload.Cursor))
	}
	if r.history == nil {
		return r.rejectReadOnlyCommand(ctx, sub, "read-only history is not configured")
	}
	page, err := r.history.ReadHistoryPage(ctx, sub.readOnly.path, sub.readOnly.sessionID, payload.Cursor, 0)
	if err != nil {
		return r.rejectReadOnlyCommand(ctx, sub, fmt.Sprintf("read history page: %v", err))
	}
	if err := r.serveHistoryPage(ctx, sub, sub.readOnly.sessionID, page); err != nil {
		return fmt.Errorf("serve history page: %w", err)
	}
	return nil
}

// HandleClientCommand validates one upstream client command and either rejects
// it with command.rejected or queues its original bytes for the single writer
// that calls driver.Process.Send.
func (r *Registry) HandleClientCommand(ctx context.Context, sub *Subscription, raw []byte) error {
	if len(raw) > MaxClientMessageBytes {
		return r.RejectCommand(ctx, sub, fmt.Sprintf("message exceeds %d bytes", MaxClientMessageBytes))
	}
	var cmd protocol.Command
	if err := json.Unmarshal(raw, &cmd); err != nil {
		return r.RejectCommand(ctx, sub, fmt.Sprintf("invalid command JSON: %v", err))
	}
	if cmd.V != protocol.Version {
		return r.RejectCommand(ctx, sub, fmt.Sprintf("unsupported protocol version %d", cmd.V))
	}
	if cmd.Type == protocol.CommandHistoryBefore {
		return r.handleHistoryBefore(ctx, sub, cmd.Payload)
	}
	if sub != nil && sub.readOnly != nil {
		return r.rejectReadOnlyCommand(ctx, sub, "session is read-only")
	}
	switch cmd.Type {
	case protocol.CommandPrompt:
		var payload protocol.PromptPayload
		if err := json.Unmarshal(cmd.Payload, &payload); err != nil {
			return r.RejectCommand(ctx, sub, fmt.Sprintf("invalid prompt payload: %v", err))
		}
		if strings.TrimSpace(payload.Text) == "" {
			return r.RejectCommand(ctx, sub, "prompt text is empty")
		}
		if len(payload.Text) > MaxClientMessageBytes {
			return r.RejectCommand(ctx, sub, fmt.Sprintf("prompt text exceeds %d bytes", MaxClientMessageBytes))
		}
	case protocol.CommandSteer:
		var payload protocol.SteerPayload
		if err := json.Unmarshal(cmd.Payload, &payload); err != nil {
			return r.RejectCommand(ctx, sub, fmt.Sprintf("invalid steer payload: %v", err))
		}
		if strings.TrimSpace(payload.Text) == "" {
			return r.RejectCommand(ctx, sub, "steer text is empty")
		}
		if len(payload.Text) > MaxClientMessageBytes {
			return r.RejectCommand(ctx, sub, fmt.Sprintf("steer text exceeds %d bytes", MaxClientMessageBytes))
		}
	case protocol.CommandAbort:
		if len(cmd.Payload) > 0 && string(cmd.Payload) != "null" {
			var payload protocol.AbortPayload
			if err := json.Unmarshal(cmd.Payload, &payload); err != nil {
				return r.RejectCommand(ctx, sub, fmt.Sprintf("invalid abort payload: %v", err))
			}
		}
	default:
		return r.RejectCommand(ctx, sub, fmt.Sprintf("unsupported command type %q", cmd.Type))
	}

	select {
	case r.commands <- commandRequest{sub: sub, raw: raw}:
		return nil
	case <-r.loopDone:
		return ErrClosed
	case <-ctx.Done():
		return fmt.Errorf("queue client command: %w", ctx.Err())
	}
}

// Close shuts down the event loop, stops the command writer, and closes the
// owned driver process.
func (r *Registry) Close() error {
	r.closeOnce.Do(func() {
		r.cancel()
		<-r.loopDone
		r.closeSinkQueue()
		r.workerWG.Wait()
		if err := r.proc.Close(); err != nil {
			r.closeErr = fmt.Errorf("close hub driver: %w", err)
		}
	})
	return r.closeErr
}
