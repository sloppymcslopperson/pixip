package server

import (
	"log"
	"net/http"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/hub"
)

type sessionListItem struct {
	Session string    `json:"session"`
	ID      string    `json:"id"`
	Label   string    `json:"label"`
	Mtime   time.Time `json:"mtime"`
	Size    int64     `json:"size"`
	Live    bool      `json:"live"`
}

type sessionsResponse struct {
	Sessions []sessionListItem `json:"sessions"`
}

func registerSessions(mux *http.ServeMux, registry *hub.Registry) {
	mux.HandleFunc("GET /sessions", func(w http.ResponseWriter, r *http.Request) {
		response := sessionsResponse{Sessions: []sessionListItem{}}
		if registry != nil {
			entries, err := registry.ListSessions(r.Context())
			if err != nil {
				log.Printf("list sessions: %v", err)
				http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
				return
			}
			response.Sessions = make([]sessionListItem, 0, len(entries))
			for _, entry := range entries {
				response.Sessions = append(response.Sessions, sessionListItem{
					Session: entry.File,
					ID:      entry.ID,
					Label:   entry.Label,
					Mtime:   entry.Mtime,
					Size:    entry.Size,
					Live:    entry.Live,
				})
			}
		}
		writeJSON(w, http.StatusOK, response)
	})
}
