package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"log/slog"
	"path/filepath"
	"testing"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

func testLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func openTestStore(t *testing.T, path string) *Store {
	t.Helper()
	s, err := Open(context.Background(), path, testLogger())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Errorf("close store: %v", err)
		}
	})
	return s
}

func mustEvent(t *testing.T, sessionID string, seq uint64, typ string, payload any) []byte {
	t.Helper()
	frame, err := protocol.MarshalEvent(sessionID, seq, typ, payload)
	if err != nil {
		t.Fatalf("marshal %s: %v", typ, err)
	}
	return frame
}

type storedTestRow struct {
	ordinal int64
	row     frameRow
}

func readAllRows(t *testing.T, s *Store) []storedTestRow {
	t.Helper()
	rows, err := s.db.QueryContext(context.Background(), `
SELECT ordinal, session_id, seq, ts, type, payload, extension
FROM frames ORDER BY ordinal`)
	if err != nil {
		t.Fatalf("query frames: %v", err)
	}
	defer func() {
		if err := rows.Close(); err != nil {
			t.Errorf("close rows: %v", err)
		}
	}()
	var out []storedTestRow
	for rows.Next() {
		var item storedTestRow
		var seq int64
		var extension sql.NullString
		if err := rows.Scan(
			&item.ordinal,
			&item.row.sessionID,
			&seq,
			&item.row.ts,
			&item.row.typ,
			&item.row.payload,
			&extension,
		); err != nil {
			t.Fatalf("scan row: %v", err)
		}
		item.row.seq = uint64(seq)
		if extension.Valid {
			item.row.extension = extension.String
		}
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate rows: %v", err)
	}
	return out
}

func TestSchemaVersionPragmasAndAdditiveColumn(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "pixip.db")
	s := openTestStore(t, path)

	var journalMode string
	if err := s.db.QueryRowContext(ctx, `PRAGMA journal_mode`).Scan(&journalMode); err != nil {
		t.Fatalf("read journal_mode: %v", err)
	}
	if journalMode != "wal" {
		t.Fatalf("journal_mode = %q, want wal", journalMode)
	}
	var synchronous int
	if err := s.db.QueryRowContext(ctx, `PRAGMA synchronous`).Scan(&synchronous); err != nil {
		t.Fatalf("read synchronous: %v", err)
	}
	if synchronous != 1 {
		t.Fatalf("synchronous = %d, want 1 (NORMAL)", synchronous)
	}
	var version int
	if err := s.db.QueryRowContext(ctx, `SELECT version FROM schema_version`).Scan(&version); err != nil {
		t.Fatalf("read schema_version: %v", err)
	}
	if version != SchemaVersion {
		t.Fatalf("schema_version = %d, want %d", version, SchemaVersion)
	}

	sessionID := "sess-schema"
	first := mustEvent(t, sessionID, 1, protocol.EventAgentStart, protocol.AgentStartPayload{TurnID: "t1"})
	if err := s.Append(ctx, first); err != nil {
		t.Fatalf("append first frame: %v", err)
	}
	if _, err := s.db.ExecContext(ctx,
		`ALTER TABLE frames ADD COLUMN future_note TEXT NOT NULL DEFAULT 'legacy'`,
	); err != nil {
		t.Fatalf("add additive column: %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	s = openTestStore(t, path)
	second := mustEvent(t, sessionID, 2, protocol.EventAgentEnd, protocol.AgentEndPayload{Reason: "completed"})
	if err := s.Append(ctx, second); err != nil {
		t.Fatalf("append second frame after reopen: %v", err)
	}
	rows, err := s.db.QueryContext(ctx, `SELECT future_note FROM frames ORDER BY ordinal`)
	if err != nil {
		t.Fatalf("query additive column: %v", err)
	}
	defer func() {
		if err := rows.Close(); err != nil {
			t.Errorf("close rows: %v", err)
		}
	}()
	var notes []string
	for rows.Next() {
		var note string
		if err := rows.Scan(&note); err != nil {
			t.Fatalf("scan additive column: %v", err)
		}
		notes = append(notes, note)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate additive column: %v", err)
	}
	if len(notes) != 2 || notes[0] != "legacy" || notes[1] != "legacy" {
		t.Fatalf("additive column defaults = %v, want two legacy values", notes)
	}
}

func TestAppendStoresTypedRowsAndCanonicalRoundTrip(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, filepath.Join(t.TempDir(), "pixip.db"))
	sessionID := "sess-roundtrip"

	extension := json.RawMessage(`{"pi_native":{"kind":"custom","n":7}}`)
	withExt, err := protocol.MarshalEventWithExtension(
		sessionID, 2, "custom.event", json.RawMessage(`{"keep":"spacing"}`), extension,
	)
	if err != nil {
		t.Fatalf("marshal extension frame: %v", err)
	}
	frames := [][]byte{
		mustEvent(t, sessionID, 1, protocol.EventSessionStarted, protocol.SessionStatusPayload{State: protocol.SessionStateRunning}),
		mustEvent(t, sessionID, 0, protocol.EventAttachAck, protocol.AttachAckPayload{SessionID: sessionID, State: protocol.SessionStateRunning}),
		mustEvent(t, sessionID, 1, protocol.EventSessionReady, protocol.SessionReadyPayload{Driver: "dummy"}),
		withExt,
		mustEvent(t, sessionID, 3, protocol.EventTextDelta, protocol.TextDeltaPayload{MessageID: "a-1", Text: "hello"}),
	}
	for _, frame := range frames {
		if err := s.Append(ctx, frame); err != nil {
			t.Fatalf("append frame: %v", err)
		}
	}

	rows := readAllRows(t, s)
	if len(rows) != len(frames) {
		t.Fatalf("stored row count = %d, want %d", len(rows), len(frames))
	}
	for i, frame := range frames {
		var event protocol.Event
		if err := json.Unmarshal(frame, &event); err != nil {
			t.Fatalf("decode original frame %d: %v", i, err)
		}
		row := rows[i]
		if row.ordinal != int64(i+1) {
			t.Fatalf("row %d ordinal = %d, want %d", i, row.ordinal, i+1)
		}
		if row.row.sessionID != event.SessionID || row.row.seq != event.Seq || row.row.typ != event.Type {
			t.Fatalf("row %d typed columns = %+v, want session=%s seq=%d type=%s",
				i, row.row, event.SessionID, event.Seq, event.Type)
		}
		if row.row.ts != event.TS.Format("2006-01-02T15:04:05.999999999Z07:00") {
			t.Fatalf("row %d ts = %q, want canonical RFC3339Nano", i, row.row.ts)
		}
		if row.row.payload != string(event.Payload) {
			t.Fatalf("row %d payload = %q, want %q", i, row.row.payload, string(event.Payload))
		}
		if row.row.extension != string(event.Extension) {
			t.Fatalf("row %d extension = %q, want %q", i, row.row.extension, string(event.Extension))
		}
		roundTripped, err := marshalStoredRow(row.row)
		if err != nil {
			t.Fatalf("reserialize row %d: %v", i, err)
		}
		if !bytes.Equal(roundTripped, frame) {
			t.Fatalf("round-trip row %d mismatch:\n got: %s\nwant: %s", i, roundTripped, frame)
		}
	}
}

func TestReplayFilterOrderAndLimit(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, filepath.Join(t.TempDir(), "pixip.db"))
	sessionID := "sess-replay"

	control := func(typ string) []byte {
		return mustEvent(t, sessionID, 1, typ, protocol.SessionStatusPayload{State: protocol.SessionStateRunning})
	}
	driverFrames := make(map[uint64][]byte)
	for seq := uint64(1); seq <= 6; seq++ {
		driverFrames[seq] = mustEvent(t, sessionID, seq, protocol.EventTextDelta, protocol.TextDeltaPayload{
			MessageID: "m1",
			Text:      "chunk",
		})
	}
	appendOrder := [][]byte{
		control(protocol.EventSessionStarted),
		driverFrames[1],
		driverFrames[2],
		control(protocol.EventAttachAck),
		driverFrames[3],
		driverFrames[4],
		control(protocol.EventCommandRejected),
		driverFrames[5],
		driverFrames[6],
	}
	for _, frame := range appendOrder {
		if err := s.Append(ctx, frame); err != nil {
			t.Fatalf("append frame: %v", err)
		}
	}

	checkReplay := func(name string, lastSeen uint64, limit int, wantSeqs []uint64, wantTruncated bool, wantOldest uint64) {
		t.Helper()
		result, err := s.Replay(ctx, sessionID, lastSeen, limit)
		if err != nil {
			t.Fatalf("%s: replay: %v", name, err)
		}
		if result.Truncated != wantTruncated {
			t.Fatalf("%s: truncated = %v, want %v", name, result.Truncated, wantTruncated)
		}
		if result.OldestSeq != wantOldest {
			t.Fatalf("%s: oldest_seq = %d, want %d", name, result.OldestSeq, wantOldest)
		}
		if len(result.Frames) != len(wantSeqs) {
			t.Fatalf("%s: frame count = %d, want %d", name, len(result.Frames), len(wantSeqs))
		}
		for i, wantSeq := range wantSeqs {
			if !bytes.Equal(result.Frames[i], driverFrames[wantSeq]) {
				t.Fatalf("%s: frame %d not byte-identical for seq %d", name, i, wantSeq)
			}
		}
	}

	checkReplay("after seq 2 all", 2, 0, []uint64{3, 4, 5, 6}, false, 0)
	checkReplay("after seq 2 limit 2", 2, 2, []uint64{5, 6}, true, 5)
	checkReplay("after seq 2 limit 4 exact", 2, 4, []uint64{3, 4, 5, 6}, false, 0)
	checkReplay("fresh attach limit 3", 0, 3, []uint64{4, 5, 6}, true, 4)
	checkReplay("up to date", 6, 200, nil, false, 0)
	checkReplay("beyond max", 99, 200, nil, false, 0)
	checkReplay("fresh attach all", 0, 0, []uint64{1, 2, 3, 4, 5, 6}, false, 0)
}

func TestUnparsedFramePreservedAndExcludedFromReplay(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, filepath.Join(t.TempDir(), "pixip.db"))
	raw := []byte(`{"v":1,"type":`)
	if err := s.Append(ctx, raw); err != nil {
		t.Fatalf("append malformed frame: %v", err)
	}
	rows := readAllRows(t, s)
	if len(rows) != 1 {
		t.Fatalf("row count = %d, want 1", len(rows))
	}
	if rows[0].row.typ != unparsedEventType {
		t.Fatalf("malformed frame type = %q, want %q", rows[0].row.typ, unparsedEventType)
	}
	if rows[0].row.payload != string(raw) {
		t.Fatalf("malformed frame payload = %q, want raw frame", rows[0].row.payload)
	}
	result, err := s.Replay(ctx, "", 0, 0)
	if err != nil {
		t.Fatalf("replay: %v", err)
	}
	if len(result.Frames) != 0 {
		t.Fatalf("replay returned %d unparsed frames, want 0", len(result.Frames))
	}
}

func TestPersistenceAcrossReopen(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "pixip.db")
	sessionID := "sess-reopen"
	first := mustEvent(t, sessionID, 1, protocol.EventAgentStart, protocol.AgentStartPayload{TurnID: "t1"})
	second := mustEvent(t, sessionID, 2, protocol.EventAgentEnd, protocol.AgentEndPayload{Reason: "completed"})

	s, err := Open(ctx, path, testLogger())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	if err := s.Append(ctx, first); err != nil {
		t.Fatalf("append first: %v", err)
	}
	if err := s.Append(ctx, second); err != nil {
		t.Fatalf("append second: %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	reopened, err := Open(ctx, path, testLogger())
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer func() {
		if err := reopened.Close(); err != nil {
			t.Errorf("close reopened store: %v", err)
		}
	}()
	result, err := reopened.Replay(ctx, sessionID, 0, 0)
	if err != nil {
		t.Fatalf("replay after reopen: %v", err)
	}
	if len(result.Frames) != 2 {
		t.Fatalf("replayed %d frames after reopen, want 2", len(result.Frames))
	}
	if !bytes.Equal(result.Frames[0], first) || !bytes.Equal(result.Frames[1], second) {
		t.Fatalf("replayed frames after reopen are not byte-identical")
	}
}
