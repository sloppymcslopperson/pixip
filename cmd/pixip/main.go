// Command pixip runs the pixip daemon.
package main

import (
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/server"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8137", "address to listen on")
	dataDir := flag.String("data-dir", "./tmp/dev", "runtime data directory")
	flag.Parse()

	host, _, err := net.SplitHostPort(*addr)
	if err != nil {
		log.Fatalf("invalid --addr %q: %v", *addr, err)
	}
	ip := net.ParseIP(host)
	if host != "localhost" && (ip == nil || !ip.IsLoopback()) {
		log.Printf("warning: binding non-loopback address %s", *addr)
	}

	if err := os.MkdirAll(*dataDir, 0o700); err != nil {
		log.Fatalf("create data dir %q: %v", *dataDir, err)
	}

	srv := &http.Server{
		Addr:              *addr,
		Handler:           server.New(*dataDir),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	fmt.Printf("pixip listening on http://%s/\n", *addr)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("serve: %v", err)
	}
}
