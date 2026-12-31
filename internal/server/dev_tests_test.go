package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestDevTestsDisabledByDefault(t *testing.T) {
	handler := New(Config{DataDir: "/tmp/pixip-test"})

	for route := range devTestAssets {
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, route, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s status = %d, want 404 when dev tests are off", route, rec.Code)
		}
	}
}

func TestDevTestsServedWhenEnabled(t *testing.T) {
	handler := New(Config{DataDir: "/tmp/pixip-test", DevTests: true})

	for route, asset := range devTestAssets {
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, route, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", route, rec.Code)
		}
		if rec.Body.Len() == 0 {
			t.Fatalf("%s body is empty", route)
		}
		if ct := rec.Header().Get("Content-Type"); ct != asset.contentType {
			t.Fatalf("%s content-type = %q, want %q", route, ct, asset.contentType)
		}
	}

	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/tests/", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	body := rec.Body.String()
	for _, want := range []string{
		`id="braindead_testroot"`,
		`href="/tests/style.css"`,
		`src="/tests/tests.js"`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("test page missing %q: %s", want, body)
		}
	}
}

func TestDevTestsGoThroughAuthorizeSeam(t *testing.T) {
	denied := errors.New("denied")
	handler := New(Config{
		DataDir:  "/tmp/pixip-test",
		DevTests: true,
		Authorize: func(r *http.Request) error {
			if r.Header.Get("X-Test-Auth") != "ok" {
				return denied
			}
			return nil
		},
	})

	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/tests/", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("unauthorized test page status = %d, want 403", rec.Code)
	}

	req = httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/tests/", nil)
	req.Header.Set("X-Test-Auth", "ok")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("authorized test page status = %d, want 200", rec.Code)
	}
}

func TestDevTestAssetsHaveNoExternalURLs(t *testing.T) {
	external := regexp.MustCompile(`(?i)https?://|(?:src|href)\s*=\s*["\x27]//|url\(\s*["\x27]?//|@import\s+["\x27]?//`)
	handler := New(Config{DataDir: "/tmp/pixip-test", DevTests: true})
	for route := range devTestAssets {
		if route == "/tests/vendor/braindead.js" {
			// Vendored library; it is hash-gated and only contains URLs in comments.
			continue
		}
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, route, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if match := external.Find(rec.Body.Bytes()); match != nil {
			t.Errorf("%s contains external reference %q", route, match)
		}
	}
}

func TestDevTestsKillWSEndpoint(t *testing.T) {
	disabled := New(Config{DataDir: "/tmp/pixip-test"})
	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/tests/kill-ws", nil)
	rec := httptest.NewRecorder()
	disabled.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("kill-ws status = %d, want 404 when dev tests are off", rec.Code)
	}

	proc := newTestDriver()
	ts, _ := startHubServer(t, proc, nil, func(cfg *Config) { cfg.DevTests = true })
	conn := mustDialWS(t, ts, ts.URL)
	attachWS(t, conn, 0)

	postReq, err := http.NewRequestWithContext(context.Background(), http.MethodPost, ts.URL+"/tests/kill-ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := ts.Client().Do(postReq)
	if err != nil {
		t.Fatalf("post kill-ws: %v", err)
	}
	if err := resp.Body.Close(); err != nil {
		t.Errorf("close kill-ws response body: %v", err)
	}
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("kill-ws status = %d, want 204", resp.StatusCode)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, _, err := conn.Read(ctx); err == nil {
		t.Fatal("websocket still readable after server-side kill")
	}
}
