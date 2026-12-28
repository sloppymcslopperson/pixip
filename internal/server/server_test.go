package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

func TestHealthz(t *testing.T) {
	ts := httptest.NewServer(New(Config{DataDir: "/tmp/pixip-test"}))
	defer ts.Close()

	ctx := context.Background()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/healthz", nil)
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
	var body healthResponse
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.Status != "ok" || body.Data != "/tmp/pixip-test" {
		t.Fatalf("body = %+v", body)
	}
}

func TestRootServesEmbeddedPage(t *testing.T) {
	handler := New(Config{DataDir: "/tmp/pixip-test"})

	r := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("root status = %d, want 200", w.Code)
	}
	if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
		t.Fatalf("root content-type = %q, want text/html", ct)
	}
	if !strings.Contains(w.Body.String(), `id="app"`) {
		t.Fatalf("root body missing app mount: %s", w.Body.String())
	}

	for path, asset := range staticAssets {
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", path, rec.Code)
		}
		if rec.Body.Len() == 0 {
			t.Fatalf("%s body is empty", path)
		}
		if ct := rec.Header().Get("Content-Type"); ct != asset.contentType {
			t.Fatalf("%s content-type = %q, want %q", path, ct, asset.contentType)
		}
	}
}

func TestAssetsHaveNoExternalURLs(t *testing.T) {
	external := regexp.MustCompile(`(?i)https?://|(?:src|href)\s*=\s*["\x27]//|url\(\s*["\x27]?//|@import\s+["\x27]?//`)
	for route, asset := range staticAssets {
		data, err := webAssets.ReadFile(asset.file)
		if err != nil {
			t.Fatalf("read asset %s: %v", asset.file, err)
		}
		if match := external.Find(data); match != nil {
			t.Errorf("%s (%s) contains external reference %q", route, asset.file, match)
		}
	}
}

func TestAuthorizeSeamRejectsBeforeRouting(t *testing.T) {
	denied := errors.New("denied")
	handler := New(Config{
		DataDir: "/tmp/pixip-test",
		Authorize: func(r *http.Request) error {
			if r.Header.Get("X-Test-Auth") != "ok" {
				return denied
			}
			return nil
		},
	})

	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("unauthorized status = %d, want 403", rec.Code)
	}

	req = httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/healthz", nil)
	req.Header.Set("X-Test-Auth", "ok")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		body, err := io.ReadAll(rec.Body)
		if err != nil {
			t.Fatalf("read authorized body: %v", err)
		}
		t.Fatalf("authorized status = %d, body=%s", rec.Code, body)
	}
}
