// Command pixip runs the pixip daemon.
package main

import (
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"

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
		Addr:    *addr,
		Handler: server.New(*dataDir),
	}
	fmt.Printf("pixip listening on http://%s/\n", *addr)
	log.Fatal(srv.ListenAndServe())
}
