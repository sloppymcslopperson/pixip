package pi

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const maxSessionList = 100

// SessionSummary is one native session file discovered under a session dir.
type SessionSummary struct {
	File  string
	ID    string
	Label string
	Mtime time.Time
	Size  int64
}

type sessionCandidate struct {
	file  string
	path  string
	mtime time.Time
	size  int64
}

func checkSessionListContext(ctx context.Context) error {
	if ctx == nil {
		return errors.New("context is nil")
	}
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("list sessions: %w", err)
	}
	return nil
}

// ListSessions enumerates native Pi/Pi-Bolt session files directly under dir,
// newest-first, skipping non-session or unreadable/corrupt files. The result
// is a typed driver-agnostic summary capped at 100 entries.
func ListSessions(ctx context.Context, dir string) ([]SessionSummary, error) {
	if err := checkSessionListContext(ctx); err != nil {
		return nil, err
	}
	if dir == "" {
		return []SessionSummary{}, nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []SessionSummary{}, nil
		}
		return nil, fmt.Errorf("read session dir %q: %w", dir, err)
	}

	candidates := make([]sessionCandidate, 0, len(entries))
	for _, entry := range entries {
		if err := checkSessionListContext(ctx); err != nil {
			return nil, err
		}
		name := entry.Name()
		if !entry.Type().IsRegular() || !strings.HasSuffix(name, ".jsonl") {
			continue
		}
		info, infoErr := entry.Info()
		if infoErr != nil {
			continue
		}
		if !info.Mode().IsRegular() {
			continue
		}
		candidates = append(candidates, sessionCandidate{
			file:  name,
			path:  filepath.Join(dir, name),
			mtime: info.ModTime(),
			size:  info.Size(),
		})
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].mtime.Equal(candidates[j].mtime) {
			return candidates[i].file < candidates[j].file
		}
		return candidates[i].mtime.After(candidates[j].mtime)
	})

	summaries := make([]SessionSummary, 0, min(len(candidates), maxSessionList))
	for _, candidate := range candidates {
		if len(summaries) >= maxSessionList {
			break
		}
		if err := checkSessionListContext(ctx); err != nil {
			return nil, err
		}
		meta, metaErr := ReadSessionMeta(ctx, candidate.path)
		if metaErr != nil {
			if ctx.Err() != nil {
				return nil, fmt.Errorf("list sessions: %w", ctx.Err())
			}
			continue
		}
		if strings.TrimSpace(meta.ID) == "" {
			continue
		}
		label := strings.TrimSpace(meta.Name)
		if label == "" {
			label = meta.ID
		}
		summaries = append(summaries, SessionSummary{
			File:  candidate.file,
			ID:    meta.ID,
			Label: truncateRunes(label, maxMetaNameRunes),
			Mtime: candidate.mtime,
			Size:  candidate.size,
		})
	}
	return summaries, nil
}
