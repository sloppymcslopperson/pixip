package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/hub"
)

type fakeSessionLister struct {
	dir     string
	entries []hub.SessionSummary
	err     error
}

func (l *fakeSessionLister) ListSessions(_ context.Context, dir string) ([]hub.SessionSummary, error) {
	l.dir = dir
	if l.err != nil {
		return nil, l.err
	}
	return l.entries, nil
}

func TestSessionsRouteReturnsTypedNewestFirstListWithLiveMarked(t *testing.T) {
	dir := t.TempDir()
	newest := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	lister := &fakeSessionLister{entries: []hub.SessionSummary{
		{File: "live.jsonl", ID: "id-live", Label: "Live", Mtime: newest, Size: 100},
		{File: "older.jsonl", ID: "id-older", Label: "Older", Mtime: newest.Add(-time.Hour), Size: 40},
	}}
	reg, err := hub.New(context.Background(), hub.Config{
		SessionID:     "sess-sessions-route",
		Process:       newTestDriver(),
		SessionLister: lister,
		SessionsDir:   dir,
		LiveFile:      func() string { return filepath.Join(dir, "live.jsonl") },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close registry: %v", err)
		}
	})

	ts := httptest.NewServer(New(Config{DataDir: t.TempDir(), Registry: reg}))
	t.Cleanup(ts.Close)

	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, ts.URL+"/sessions", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := resp.Body.Close(); err != nil {
			t.Errorf("close response body: %v", err)
		}
	}()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var body sessionsResponse
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if lister.dir != dir {
		t.Fatalf("lister dir = %q, want %q", lister.dir, dir)
	}
	if len(body.Sessions) != 2 {
		t.Fatalf("sessions = %+v, want live and non-live entries", body.Sessions)
	}
	got := body.Sessions[0]
	if got.Session != "live.jsonl" || got.ID != "id-live" || got.Label != "Live" || got.Size != 100 || !got.Mtime.Equal(newest) || !got.Live {
		t.Fatalf("live session = %+v, want live=true", got)
	}
	older := body.Sessions[1]
	if older.Session != "older.jsonl" || older.ID != "id-older" || older.Label != "Older" || older.Size != 40 || !older.Mtime.Equal(newest.Add(-time.Hour)) || older.Live {
		t.Fatalf("session = %+v, want non-live", older)
	}
}

func TestSessionsRouteHandlesEmptyAndErrors(t *testing.T) {
	t.Run("no registry is empty list", func(t *testing.T) {
		handler := New(Config{DataDir: t.TempDir()})
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/sessions", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		var body sessionsResponse
		if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body.Sessions == nil || len(body.Sessions) != 0 {
			t.Fatalf("sessions = %#v, want empty non-nil list", body.Sessions)
		}
	})

	t.Run("lister error is 500", func(t *testing.T) {
		lister := &fakeSessionLister{err: errors.New("boom")}
		reg, err := hub.New(context.Background(), hub.Config{
			SessionID:     "sess-sessions-error",
			Process:       newTestDriver(),
			SessionLister: lister,
			SessionsDir:   t.TempDir(),
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := reg.Close(); err != nil {
				t.Errorf("close registry: %v", err)
			}
		})
		handler := New(Config{DataDir: t.TempDir(), Registry: reg})
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/sessions", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("status = %d, want 500", rec.Code)
		}
	})

	t.Run("authorize seam applies", func(t *testing.T) {
		handler := New(Config{
			DataDir: t.TempDir(),
			Authorize: func(*http.Request) error {
				return errors.New("denied")
			},
		})
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/sessions", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403", rec.Code)
		}
	})
}
