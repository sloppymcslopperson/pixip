package pi

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeSessionFileAt(t *testing.T, dir, name, id, text string, mtime time.Time) string {
	t.Helper()
	path := filepath.Join(dir, name)
	content := fmt.Sprintf(
		"%s\n%s\n",
		fmt.Sprintf(`{"type":"session","version":3,"id":%q,"timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`, id),
		fmt.Sprintf(`{"type":"message","id":"u1","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":%q}}`, text),
	)
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestListSessionsNewestFirstWithLabels(t *testing.T) {
	dir := t.TempDir()
	base := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)

	writeSessionFileAt(t, dir, "old.jsonl", "id-old", "older text", base.Add(-2*time.Hour))
	midPath := writeSessionFileAt(t, dir, "mid.jsonl", "id-mid", "middle text", base.Add(-time.Hour))
	pinnedPath := filepath.Join(dir, "new.jsonl")
	pinned := `{"type":"session","version":4,"id":"id-new","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}` + "\n" +
		`{"type":"session_info","id":"si1","timestamp":"2026-01-01T00:00:02.000Z","name":"Pinned Title"}` + "\n"
	if err := os.WriteFile(pinnedPath, []byte(pinned), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(pinnedPath, base, base); err != nil {
		t.Fatal(err)
	}
	midInfo, err := os.Stat(midPath)
	if err != nil {
		t.Fatal(err)
	}

	entries, err := ListSessions(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 3 {
		t.Fatalf("entries = %d, want 3: %+v", len(entries), entries)
	}
	wantFiles := []string{"new.jsonl", "mid.jsonl", "old.jsonl"}
	wantIDs := []string{"id-new", "id-mid", "id-old"}
	wantLabels := []string{"Pinned Title", "middle text", "older text"}
	for i := range entries {
		if entries[i].File != wantFiles[i] || entries[i].ID != wantIDs[i] || entries[i].Label != wantLabels[i] {
			t.Fatalf("entry %d = %+v, want file=%s id=%s label=%s", i, entries[i], wantFiles[i], wantIDs[i], wantLabels[i])
		}
		if entries[i].Size <= 0 {
			t.Fatalf("entry %d size = %d, want positive", i, entries[i].Size)
		}
	}
	if !entries[1].Mtime.Equal(midInfo.ModTime()) || entries[1].Size != midInfo.Size() {
		t.Fatalf("mid entry metadata = %+v, want mtime=%v size=%d", entries[1], midInfo.ModTime(), midInfo.Size())
	}
}

func TestListSessionsSkipsNonSessionsAndCorruptFiles(t *testing.T) {
	dir := t.TempDir()
	base := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	writeSessionFileAt(t, dir, "good.jsonl", "id-good", "good", base)
	if err := os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("not a session"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "notes.json"), []byte(`{"type":"session","id":"x"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "corrupt.jsonl"), []byte("not json\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "empty.jsonl"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "dir.jsonl"), 0o700); err != nil {
		t.Fatal(err)
	}
	if os.Geteuid() != 0 {
		unreadable := writeSessionFileAt(t, dir, "unreadable.jsonl", "id-unreadable", "secret", base.Add(time.Minute))
		if err := os.Chmod(unreadable, 0o000); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := os.Chmod(unreadable, 0o600); err != nil {
				t.Errorf("restore unreadable file mode: %v", err)
			}
		})
	}

	entries, err := ListSessions(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].File != "good.jsonl" || entries[0].ID != "id-good" {
		t.Fatalf("entries = %+v, want only good.jsonl", entries)
	}
}

func TestListSessionsEmptyAndMissingDirs(t *testing.T) {
	for name, dir := range map[string]string{
		"empty":   t.TempDir(),
		"missing": filepath.Join(t.TempDir(), "absent"),
		"blank":   "",
	} {
		t.Run(name, func(t *testing.T) {
			entries, err := ListSessions(context.Background(), dir)
			if err != nil {
				t.Fatalf("ListSessions returned error: %v", err)
			}
			if entries == nil || len(entries) != 0 {
				t.Fatalf("entries = %#v, want empty non-nil slice", entries)
			}
		})
	}
}

func TestListSessionsCapsNewestAt100(t *testing.T) {
	dir := t.TempDir()
	base := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	for i := 0; i < 105; i++ {
		mtime := base.Add(time.Duration(i) * time.Minute)
		writeSessionFileAt(t, dir, fmt.Sprintf("session-%03d.jsonl", i), fmt.Sprintf("id-%03d", i), fmt.Sprintf("text %03d", i), mtime)
	}

	entries, err := ListSessions(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 100 {
		t.Fatalf("entries = %d, want 100", len(entries))
	}
	if entries[0].File != "session-104.jsonl" || entries[99].File != "session-005.jsonl" {
		t.Fatalf("first=%s last=%s, want session-104.jsonl .. session-005.jsonl", entries[0].File, entries[99].File)
	}
}

func TestListSessionsPropagatesContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := ListSessions(ctx, t.TempDir()); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
}
