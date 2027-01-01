// Package server provides the pixip HTTP server.
package server

import (
	"encoding/json"
	"log"
	"net/http"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/hub"
)

type healthResponse struct {
	Status string `json:"status"`
	Data   string `json:"data"`
}

// Config configures the HTTP server and its WebSocket endpoint.
type Config struct {
	DataDir  string
	Registry *hub.Registry

	// DevTests enables the browser test harness at /tests/ and its embedded
	// assets. It is off by default and must not be reachable in production
	// unless explicitly enabled.
	DevTests bool

	// Authorize is the documented extension point for user-supplied
	// authentication and CSRF checks. It runs before every route, including
	// the /ws upgrade; a non-nil error rejects the request with 403. Nil means
	// the current open/no-auth state, never a reason to bypass Origin checking
	// on WebSocket upgrades.
	Authorize func(*http.Request) error

	// PingInterval and PingTimeout control WebSocket keepalive. Zero uses 30s
	// for both, so a missed pong closes the socket after two intervals.
	PingInterval time.Duration
	PingTimeout  time.Duration

	// OverflowGrace is how long an overflowed subscriber gets to write its
	// final control status frame before its blocked connection is force-closed.
	OverflowGrace time.Duration
}

// New returns the HTTP handler for the pixip hub.
func New(cfg Config) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, healthResponse{
			Status: "ok",
			Data:   cfg.DataDir,
		})
	})
	registerStatic(mux)
	registerSessions(mux, cfg.Registry)
	tracker := newWSTracker()
	if cfg.DevTests {
		registerDevTests(mux, tracker)
	}
	mux.HandleFunc("GET /ws", handleWS(newWSConfig(cfg, tracker)))

	var handler http.Handler = mux
	if cfg.Authorize != nil {
		authorize := cfg.Authorize
		handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if err := authorize(r); err != nil {
				http.Error(w, http.StatusText(http.StatusForbidden), http.StatusForbidden)
				return
			}
			mux.ServeHTTP(w, r)
		})
	}
	return handler
}

func writeJSON[T any](w http.ResponseWriter, status int, v T) {
	body, err := json.Marshal(v)
	if err != nil {
		log.Printf("encode JSON response: %v", err)
		http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
		return
	}
	body = append(body, '\n')
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if _, err := w.Write(body); err != nil {
		log.Printf("write JSON response: %v", err)
	}
}
