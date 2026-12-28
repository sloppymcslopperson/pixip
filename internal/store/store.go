// Package store is pixip's canonical transcript store. It persists every
// normalized frame on the session stream as typed rows in one SQLite database
// under --data-dir and serves bounded replay reads for session attach.
package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite" // pure-Go SQLite driver, owner-approved dependency

	"github.com/sloppymcslopperson/pixip/internal/hub"
	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

// SchemaVersion is the stamped schema version of the store database.
const SchemaVersion = 1

const unparsedEventType = "unparsed"

const createSchemaVersionTable = `
CREATE TABLE IF NOT EXISTS schema_version (
	version INTEGER NOT NULL
)`

const createSessionsTable = `
CREATE TABLE IF NOT EXISTS sessions (
	id TEXT PRIMARY KEY,
	created_at TEXT NOT NULL DEFAULT ''
)`

// Frames uses the rowid as the journal's arrival ordinal. Columns are typed and
// additive-first: future columns must carry defaults so old rows behave as if
// they always had those values.
const createFramesTable = `
CREATE TABLE IF NOT EXISTS frames (
	ordinal INTEGER PRIMARY KEY,
	session_id TEXT NOT NULL,
	seq INTEGER NOT NULL DEFAULT 0,
	ts TEXT NOT NULL DEFAULT '',
	type TEXT NOT NULL,
	payload TEXT NOT NULL DEFAULT '',
	extension TEXT
)`

const createFramesIndex = `
CREATE INDEX IF NOT EXISTS idx_frames_session_seq
ON frames (session_id, seq)`

const replayFilter = `type NOT IN (
	'session.started',
	'session.stopped',
	'session.error',
	'attach.ack',
	'command.rejected',
	'subscriber.overflow',
	'replay.truncated',
	'unparsed'
)`

const replaySelectBase = `
SELECT session_id, seq, ts, type, payload, extension
FROM frames
WHERE session_id = ? AND seq > ? AND ` + replayFilter + `
ORDER BY ordinal DESC`

// Store is the SQLite-backed canonical transcript store.
type Store struct {
	db     *sql.DB
	logger *slog.Logger
}

// Open opens or creates the single pixip database at path, stamps the schema
// version on first creation, and configures SQLite WAL + synchronous=NORMAL.
func Open(ctx context.Context, path string, logger *slog.Logger) (*Store, error) {
	if ctx == nil {
		return nil, errors.New("context is nil")
	}
	if path == "" {
		return nil, errors.New("store path is empty")
	}
	if logger == nil {
		logger = slog.Default()
	}
	absPath, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("resolve store path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o700); err != nil {
		return nil, fmt.Errorf("create store directory: %w", err)
	}

	u := url.URL{Scheme: "file", Path: absPath}
	q := u.Query()
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "foreign_keys(ON)")
	u.RawQuery = q.Encode()

	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, fmt.Errorf("open sqlite store: %w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	s := &Store{db: db, logger: logger}
	if err := s.initSchema(ctx); err != nil {
		closeErr := db.Close()
		return nil, errors.Join(err, closeErr)
	}
	return s, nil
}

func (s *Store) initSchema(ctx context.Context) error {
	statements := []string{
		createSchemaVersionTable,
		createSessionsTable,
		createFramesTable,
		createFramesIndex,
	}
	for _, statement := range statements {
		if _, err := s.db.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("initialize store schema: %w", err)
		}
	}

	var count int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM schema_version`).Scan(&count); err != nil {
		return fmt.Errorf("read schema version count: %w", err)
	}
	if count == 0 {
		if _, err := s.db.ExecContext(ctx, `INSERT INTO schema_version (version) VALUES (?)`, SchemaVersion); err != nil {
			return fmt.Errorf("stamp schema version: %w", err)
		}
		return nil
	}
	var version int
	row := s.db.QueryRowContext(ctx, `SELECT version FROM schema_version ORDER BY rowid LIMIT 1`)
	if err := row.Scan(&version); err != nil {
		return fmt.Errorf("read schema version: %w", err)
	}
	if version != SchemaVersion {
		return fmt.Errorf("unsupported store schema version %d (want %d)", version, SchemaVersion)
	}
	return nil
}

type frameRow struct {
	sessionID string
	seq       uint64
	ts        string
	typ       string
	payload   string
	extension string
}

func parseFrame(frame []byte) (frameRow, error) {
	var event protocol.Event
	if err := json.Unmarshal(frame, &event); err != nil {
		return frameRow{}, fmt.Errorf("decode normalized event envelope: %w", err)
	}
	if event.Type == "" {
		return frameRow{}, errors.New("normalized event envelope has empty type")
	}
	ts := ""
	if !event.TS.IsZero() {
		ts = event.TS.Format(time.RFC3339Nano)
	}
	return frameRow{
		sessionID: event.SessionID,
		seq:       event.Seq,
		ts:        ts,
		typ:       event.Type,
		payload:   string(event.Payload),
		extension: string(event.Extension),
	}, nil
}

// Append parses one normalized frame and inserts it as a typed row. Frames that
// fail envelope parsing are logged and preserved as an unparsed row so every
// frame on the stream is still stored.
func (s *Store) Append(ctx context.Context, frame []byte) error {
	if ctx == nil {
		return errors.New("context is nil")
	}
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("append frame: %w", err)
	}
	row, err := parseFrame(frame)
	if err != nil {
		s.logger.Error("parse normalized frame for store; preserving unparsed", "err", err)
		row = frameRow{
			typ:     unparsedEventType,
			payload: string(frame),
		}
	}
	if err := s.insertRow(ctx, row); err != nil {
		return err
	}
	return nil
}

func (s *Store) insertRow(ctx context.Context, row frameRow) error {
	if row.seq > math.MaxInt64 {
		return fmt.Errorf("frame seq %d exceeds SQLite integer range", row.seq)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin store append: %w", err)
	}
	committed := false
	defer func() {
		if !committed {
			if rollbackErr := tx.Rollback(); rollbackErr != nil && !errors.Is(rollbackErr, sql.ErrTxDone) {
				s.logger.Error("rollback store append", "err", rollbackErr)
			}
		}
	}()

	createdAt := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err := tx.ExecContext(ctx,
		`INSERT OR IGNORE INTO sessions (id, created_at) VALUES (?, ?)`,
		row.sessionID, createdAt,
	); err != nil {
		return fmt.Errorf("upsert store session: %w", err)
	}
	extension := sql.NullString{String: row.extension, Valid: row.extension != ""}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO frames (session_id, seq, ts, type, payload, extension) VALUES (?, ?, ?, ?, ?, ?)`,
		row.sessionID, row.seq, row.ts, row.typ, row.payload, extension,
	); err != nil {
		return fmt.Errorf("insert store frame: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit store append: %w", err)
	}
	committed = true
	return nil
}

func marshalStoredRow(row frameRow) ([]byte, error) {
	var ts time.Time
	if row.ts != "" {
		parsed, err := time.Parse(time.RFC3339Nano, row.ts)
		if err != nil {
			return nil, fmt.Errorf("parse stored frame timestamp: %w", err)
		}
		ts = parsed
	}
	event := protocol.Event{
		V:         protocol.Version,
		Type:      row.typ,
		SessionID: row.sessionID,
		Seq:       row.seq,
		TS:        ts,
	}
	if row.payload != "" {
		event.Payload = json.RawMessage(row.payload)
	}
	if row.extension != "" {
		event.Extension = json.RawMessage(row.extension)
	}
	frame, err := protocol.MarshalEventFrame(event)
	if err != nil {
		return nil, fmt.Errorf("marshal stored frame: %w", err)
	}
	return frame, nil
}

// Replay returns stored driver frames with seq greater than lastSeenSeq, most
// recent limit frames only (limit <= 0 means no cap), in arrival order. Control
// frames and unparsed rows are excluded.
func (s *Store) Replay(
	ctx context.Context,
	sessionID string,
	lastSeenSeq uint64,
	limit int,
) (result hub.ReplayResult, retErr error) {
	if ctx == nil {
		return hub.ReplayResult{}, errors.New("context is nil")
	}
	if lastSeenSeq > math.MaxInt64 {
		return hub.ReplayResult{}, nil
	}
	query := replaySelectBase
	args := []any{sessionID, lastSeenSeq}
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit+1)
	}

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return hub.ReplayResult{}, fmt.Errorf("query replay frames: %w", err)
	}
	defer func() {
		if closeErr := rows.Close(); closeErr != nil && retErr == nil {
			retErr = fmt.Errorf("close replay rows: %w", closeErr)
		}
	}()

	var scanned []frameRow
	for rows.Next() {
		var row frameRow
		var seq int64
		var extension sql.NullString
		if scanErr := rows.Scan(&row.sessionID, &seq, &row.ts, &row.typ, &row.payload, &extension); scanErr != nil {
			return hub.ReplayResult{}, fmt.Errorf("scan replay frame: %w", scanErr)
		}
		if seq < 0 {
			return hub.ReplayResult{}, fmt.Errorf("stored frame seq is negative: %d", seq)
		}
		row.seq = uint64(seq)
		if extension.Valid {
			row.extension = extension.String
		}
		scanned = append(scanned, row)
	}
	if rowErr := rows.Err(); rowErr != nil {
		return hub.ReplayResult{}, fmt.Errorf("iterate replay frames: %w", rowErr)
	}

	truncated := false
	if limit > 0 && len(scanned) > limit {
		truncated = true
		scanned = scanned[:limit]
	}
	result.Truncated = truncated
	if truncated && len(scanned) > 0 {
		result.OldestSeq = scanned[len(scanned)-1].seq
	}
	result.Frames = make([][]byte, 0, len(scanned))
	for i := len(scanned) - 1; i >= 0; i-- {
		frame, marshalErr := marshalStoredRow(scanned[i])
		if marshalErr != nil {
			return hub.ReplayResult{}, marshalErr
		}
		result.Frames = append(result.Frames, frame)
	}
	return result, nil
}

// Close closes the underlying database, flushing WAL state through SQLite.
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	if err := s.db.Close(); err != nil {
		return fmt.Errorf("close store: %w", err)
	}
	return nil
}
