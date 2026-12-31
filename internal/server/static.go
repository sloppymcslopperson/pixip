package server

import (
	"embed"
	"log"
	"net/http"
)

//go:embed web
var webAssets embed.FS

type staticAsset struct {
	file        string
	contentType string
}

var staticAssets = map[string]staticAsset{
	"/":                   {file: "web/index.html", contentType: "text/html; charset=utf-8"},
	"/app.js":             {file: "web/app.js", contentType: "text/javascript; charset=utf-8"},
	"/app.css":            {file: "web/app.css", contentType: "text/css; charset=utf-8"},
	"/composer.js":        {file: "web/composer.js", contentType: "text/javascript; charset=utf-8"},
	"/markdown.js":        {file: "web/markdown.js", contentType: "text/javascript; charset=utf-8"},
	"/render.js":          {file: "web/render.js", contentType: "text/javascript; charset=utf-8"},
	"/shell.js":           {file: "web/shell.js", contentType: "text/javascript; charset=utf-8"},
	"/state.js":           {file: "web/state.js", contentType: "text/javascript; charset=utf-8"},
	"/ws.js":              {file: "web/ws.js", contentType: "text/javascript; charset=utf-8"},
	"/vendor/lit-html.js": {file: "web/vendor/lit-html.js", contentType: "text/javascript; charset=utf-8"},
	"/vendor/marked.js":   {file: "web/vendor/marked.js", contentType: "text/javascript; charset=utf-8"},
}

func registerStatic(mux *http.ServeMux) {
	for route, asset := range staticAssets {
		pattern := "GET " + route
		if route == "/" {
			pattern = "GET /{$}"
		}
		mux.HandleFunc(pattern, func(w http.ResponseWriter, _ *http.Request) {
			data, err := webAssets.ReadFile(asset.file)
			if err != nil {
				log.Printf("read embedded asset %s: %v", asset.file, err)
				http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", asset.contentType)
			w.Header().Set("Cache-Control", "no-cache")
			w.WriteHeader(http.StatusOK)
			if _, err := w.Write(data); err != nil {
				log.Printf("write embedded asset %s: %v", asset.file, err)
			}
		})
	}
}
