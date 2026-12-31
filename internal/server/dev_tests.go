package server

import (
	"log"
	"net/http"

	"github.com/sloppymcslopperson/pixip/web"
)

type devTestAsset struct {
	file        string
	contentType string
}

var devTestAssets = map[string]devTestAsset{
	"/tests/":                    {file: "tests/index.html", contentType: "text/html; charset=utf-8"},
	"/tests/tests.js":            {file: "tests/tests.js", contentType: "text/javascript; charset=utf-8"},
	"/tests/style.css":           {file: "tests/style.css", contentType: "text/css; charset=utf-8"},
	"/tests/vendor/braindead.js": {file: "tests/vendor/braindead.js", contentType: "text/javascript; charset=utf-8"},
}

func registerDevTests(mux *http.ServeMux, tracker *wsTracker) {
	for route, asset := range devTestAssets {
		pattern := "GET " + route
		if route == "/tests/" {
			pattern = "GET /tests/{$}"
		}
		a := asset
		mux.HandleFunc(pattern, func(w http.ResponseWriter, _ *http.Request) {
			data, err := web.Tests.ReadFile(a.file)
			if err != nil {
				log.Printf("read embedded dev test asset %s: %v", a.file, err)
				http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", a.contentType)
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusOK)
			if _, err := w.Write(data); err != nil {
				log.Printf("write embedded dev test asset %s: %v", a.file, err)
			}
		})
	}
	mux.HandleFunc("POST /tests/kill-ws", func(w http.ResponseWriter, _ *http.Request) {
		tracker.closeAll()
		w.WriteHeader(http.StatusNoContent)
	})
}
