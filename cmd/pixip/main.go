// Command pixip runs the pixip daemon.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"log"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/driver"
	"github.com/sloppymcslopperson/pixip/internal/driver/dummy"
	"github.com/sloppymcslopperson/pixip/internal/driver/pi"
	"github.com/sloppymcslopperson/pixip/internal/hub"
	"github.com/sloppymcslopperson/pixip/internal/server"
	"github.com/sloppymcslopperson/pixip/internal/store"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	addr := flag.String("addr", "127.0.0.1:8137", "address to listen on")
	dataDir := flag.String("data-dir", "./tmp/dev", "runtime data directory")
	driverName := flag.String("driver", "pi", "bundled driver to run: pi or dummy")
	piBinary := flag.String("pi-binary", "", "path to pi or pi-bolt binary (default: PATH lookup)")
	replayLimit := flag.Int("replay-limit", hub.DefaultReplayLimit, "maximum stored driver frames replayed on attach")
	devTests := flag.Bool("dev-tests", false, "serve the embedded browser test harness at /tests/ (dev only)")
	flag.Parse()

	if *driverName != "pi" && *driverName != "dummy" {
		return fmt.Errorf("invalid --driver %q: want pi or dummy", *driverName)
	}
	if *replayLimit <= 0 {
		return fmt.Errorf("invalid --replay-limit %d: must be positive", *replayLimit)
	}
	if *piBinary != "" {
		if _, err := pi.ResolveBinary(*piBinary); err != nil {
			return fmt.Errorf("invalid --pi-binary %q: %w", *piBinary, err)
		}
	}

	host, _, err := net.SplitHostPort(*addr)
	if err != nil {
		return fmt.Errorf("invalid --addr %q: %w", *addr, err)
	}
	ip := net.ParseIP(host)
	if host != "localhost" && (ip == nil || !ip.IsLoopback()) {
		log.Printf("warning: binding non-loopback address %s", *addr)
	}

	if err := os.MkdirAll(*dataDir, 0o700); err != nil {
		return fmt.Errorf("create data dir %q: %w", *dataDir, err)
	}

	ctx := context.Background()
	transcriptStore, err := store.Open(ctx, filepath.Join(*dataDir, "pixip.db"), slog.Default())
	if err != nil {
		return fmt.Errorf("open transcript store: %w", err)
	}
	defer func() {
		if err := transcriptStore.Close(); err != nil {
			log.Printf("close transcript store: %v", err)
		}
	}()

	sessionID, err := newSessionID()
	if err != nil {
		return err
	}
	process, err := startDriver(ctx, *driverName, sessionID, *dataDir, *piBinary)
	if err != nil {
		return fmt.Errorf("start %s driver: %w", *driverName, err)
	}

	liveFile := func() string { return "" }
	if piProcess, ok := process.(*pi.Process); ok {
		liveFile = piProcess.SessionFile
	}
	registry, err := hub.New(ctx, hub.Config{
		SessionID:     sessionID,
		Process:       process,
		Sink:          transcriptStore,
		Replayer:      transcriptStore,
		HistorySource: piHistorySource{},
		SessionLister: piHistorySource{},
		SessionsDir:   filepath.Join(*dataDir, "pi-sessions"),
		LiveFile:      liveFile,
		ReplayLimit:   *replayLimit,
	})
	if err != nil {
		closeErr := process.Close()
		return errors.Join(
			fmt.Errorf("create hub registry: %w", err),
			closeErr,
		)
	}
	defer func() {
		if err := registry.Close(); err != nil {
			log.Printf("close hub registry: %v", err)
		}
	}()

	srv := &http.Server{
		Addr: *addr,
		Handler: server.New(server.Config{
			DataDir:  *dataDir,
			Registry: registry,
			DevTests: *devTests,
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	fmt.Printf("pixip listening on http://%s/ (driver=%s session=%s)\n", *addr, *driverName, sessionID)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("serve: %w", err)
	}
	return nil
}

func newSessionID() (string, error) {
	var raw [6]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", fmt.Errorf("generate session id: %w", err)
	}
	return "sess-" + hex.EncodeToString(raw[:]), nil
}

func startDriver(ctx context.Context, name, sessionID, dataDir, piBinary string) (driver.Process, error) {
	switch name {
	case "dummy":
		process, err := dummy.NewProcess(ctx, sessionID, 0)
		if err != nil {
			return nil, fmt.Errorf("start dummy process: %w", err)
		}
		return process, nil
	case "pi":
		process, err := pi.Start(ctx, pi.Config{
			Binary:     piBinary,
			SessionID:  sessionID,
			SessionDir: filepath.Join(dataDir, "pi-sessions"),
		})
		if err != nil {
			return nil, fmt.Errorf("start pi process: %w", err)
		}
		return process, nil
	default:
		return nil, fmt.Errorf("unknown driver %q", name)
	}
}

// piHistorySource adapts the Pi driver's read-only history reader to the hub's
// driver-agnostic HistorySource seam.
type piHistorySource struct{}

func (piHistorySource) ReadSessionMeta(ctx context.Context, path string) (hub.SessionMeta, error) {
	meta, err := pi.ReadSessionMeta(ctx, path)
	if err != nil {
		return hub.SessionMeta{}, fmt.Errorf("read session metadata: %w", err)
	}
	return hub.SessionMeta{
		ID:            meta.ID,
		Name:          meta.Name,
		Cwd:           meta.Cwd,
		SchemaVersion: meta.SchemaVersion,
		FirstUserText: meta.FirstUserText,
	}, nil
}

func (piHistorySource) ListSessions(ctx context.Context, dir string) ([]hub.SessionSummary, error) {
	entries, err := pi.ListSessions(ctx, dir)
	if err != nil {
		return nil, fmt.Errorf("list pi sessions: %w", err)
	}
	summaries := make([]hub.SessionSummary, 0, len(entries))
	for _, entry := range entries {
		summaries = append(summaries, hub.SessionSummary{
			File:  entry.File,
			ID:    entry.ID,
			Label: entry.Label,
			Mtime: entry.Mtime,
			Size:  entry.Size,
		})
	}
	return summaries, nil
}

func (piHistorySource) ReadHistoryPage(
	ctx context.Context,
	path, sessionID string,
	before int64,
	limit int,
) (hub.HistoryPage, error) {
	page, err := pi.ReadHistoryPage(ctx, path, sessionID, before, limit)
	if err != nil {
		return hub.HistoryPage{}, fmt.Errorf("read session history: %w", err)
	}
	return hub.HistoryPage{
		Frames:     page.Frames,
		NextCursor: page.NextCursor,
		HasMore:    page.HasMore,
		Warnings:   page.Warnings,
	}, nil
}
