package pi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

const (
	defaultHistoryLimit = 200
	maxHistoryLimit     = 1000
	maxMetaNameRunes    = 80
)

// SessionMeta is the metadata probe result for a native Pi/Pi-Bolt session file.
type SessionMeta struct {
	ID            string
	Name          string
	Cwd           string
	SchemaVersion int
	FirstUserText string
}

// HistoryPage is one newest-first paged window of normalized history frames.
// Frames themselves are ordered oldest-first within the page.
type HistoryPage struct {
	Frames     [][]byte
	NextCursor int64
	HasMore    bool
	Warnings   []string
}

type historyRecord struct {
	Type      string         `json:"type"`
	ID        string         `json:"id"`
	Timestamp string         `json:"timestamp"`
	Version   int            `json:"version"`
	Cwd       string         `json:"cwd"`
	Name      string         `json:"name"`
	Message   historyMessage `json:"message"`
}

type historyMessage struct {
	Role         string          `json:"role"`
	Content      json.RawMessage `json:"content"`
	StopReason   string          `json:"stopReason"`
	ErrorMessage string          `json:"errorMessage"`
	ToolCallID   string          `json:"toolCallId"`
	ToolName     string          `json:"toolName"`
	IsError      bool            `json:"isError"`
}

type assistantBlock struct {
	Type     string          `json:"type"`
	Text     string          `json:"text"`
	Thinking string          `json:"thinking"`
	ID       string          `json:"id"`
	Name     string          `json:"name"`
	Raw      json.RawMessage `json:"-"`
}

type rawContentBlock struct {
	Type string
	Raw  json.RawMessage
}

type historyLineReader struct {
	br  *bufio.Reader
	pos int64
}

func newHistoryLineReader(f *os.File) *historyLineReader {
	return &historyLineReader{br: bufio.NewReaderSize(f, 64*1024)}
}

// next reads one physical line. Bytes are only accumulated when capture is
// true, keeping discarded lines out of memory while scanning for a window.
func (lr *historyLineReader) next(capture bool) (raw []byte, start, length int64, nonEmpty, eof bool, err error) {
	start = lr.pos
	for {
		chunk, readErr := lr.br.ReadSlice('\n')
		if len(chunk) > 0 {
			lr.pos += int64(len(chunk))
			if capture {
				raw = append(raw, chunk...)
			}
			if !nonEmpty {
				for _, b := range chunk {
					if b != ' ' && b != '\t' && b != '\r' && b != '\n' {
						nonEmpty = true
						break
					}
				}
			}
		}
		length = lr.pos - start
		if errors.Is(readErr, bufio.ErrBufferFull) {
			continue
		}
		if errors.Is(readErr, io.EOF) {
			if length == 0 {
				return nil, start, 0, false, true, nil
			}
			return trimHistoryLineEnding(raw), start, length, nonEmpty, true, nil
		}
		if readErr != nil {
			return nil, start, length, nonEmpty, false, fmt.Errorf("read session line at byte %d: %w", start, readErr)
		}
		return trimHistoryLineEnding(raw), start, length, nonEmpty, false, nil
	}
}

func trimHistoryLineEnding(raw []byte) []byte {
	raw = bytes.TrimSuffix(raw, []byte("\n"))
	return bytes.TrimSuffix(raw, []byte("\r"))
}

func checkHistoryContext(ctx context.Context) error {
	if ctx == nil {
		return errors.New("context is nil")
	}
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("history read: %w", err)
	}
	return nil
}

func parseHistoryRecord(raw []byte) (historyRecord, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return historyRecord{}, errors.New("record is not a JSON object")
	}
	var record historyRecord
	if err := json.Unmarshal(trimmed, &record); err != nil {
		return historyRecord{}, fmt.Errorf("decode session record: %w", err)
	}
	return record, nil
}

func readHistoryHeader(lr *historyLineReader, path string) (historyRecord, error) {
	for {
		raw, _, _, nonEmpty, eof, err := lr.next(true)
		if err != nil {
			return historyRecord{}, err
		}
		if nonEmpty {
			record, decodeErr := parseHistoryRecord(raw)
			if decodeErr != nil || record.Type != "session" {
				return historyRecord{}, fmt.Errorf("not a pi session file: %s", path)
			}
			return record, nil
		}
		if eof {
			return historyRecord{}, fmt.Errorf("not a pi session file: %s", path)
		}
	}
}

// ReadSessionMeta probes a native Pi/Pi-Bolt session file for its metadata.
func ReadSessionMeta(ctx context.Context, path string) (meta SessionMeta, err error) {
	if err := checkHistoryContext(ctx); err != nil {
		return meta, err
	}
	// #nosec G304 -- the driver reads the caller-supplied session path; path containment belongs to core.
	file, err := os.Open(path)
	if err != nil {
		return meta, fmt.Errorf("open session file %q: %w", path, err)
	}
	defer func() {
		if closeErr := file.Close(); closeErr != nil {
			closeWrapped := fmt.Errorf("close session file %q: %w", path, closeErr)
			if err != nil {
				err = errors.Join(err, closeWrapped)
			} else {
				err = closeWrapped
			}
		}
	}()

	lr := newHistoryLineReader(file)
	header, err := readHistoryHeader(lr, path)
	if err != nil {
		return meta, err
	}
	meta.ID = header.ID
	meta.Cwd = header.Cwd
	meta.SchemaVersion = header.Version

	seenFirstUser := false
	for {
		if err := checkHistoryContext(ctx); err != nil {
			return meta, err
		}
		raw, _, _, nonEmpty, eof, err := lr.next(true)
		if err != nil {
			return meta, err
		}
		if nonEmpty {
			record, decodeErr := parseHistoryRecord(raw)
			if decodeErr != nil {
				// A corrupt trailing line stops the scan at the last good record.
				break
			}
			switch record.Type {
			case "session_info":
				meta.Name = record.Name
			case "message":
				if record.Message.Role == "user" && !seenFirstUser {
					meta.FirstUserText = extractUserText(record.Message.Content)
					seenFirstUser = true
				}
			}
		}
		if eof {
			break
		}
	}
	if strings.TrimSpace(meta.Name) == "" {
		meta.Name = truncateRunes(meta.FirstUserText, maxMetaNameRunes)
	}
	return meta, nil
}

func truncateRunes(text string, maxRunes int) string {
	runes := []rune(text)
	if len(runes) <= maxRunes {
		return text
	}
	return string(runes[:maxRunes])
}

func validateHistoryLimit(limit int) (int, error) {
	if limit == 0 {
		return defaultHistoryLimit, nil
	}
	if limit < 0 || limit > maxHistoryLimit {
		return 0, fmt.Errorf("invalid history limit %d: must be between 1 and %d", limit, maxHistoryLimit)
	}
	return limit, nil
}

// ReadHistoryPage reads one page of normalized history frames from a native
// Pi/Pi-Bolt session file, newest window first.
func ReadHistoryPage(ctx context.Context, path, sessionID string, before int64, limit int) (page HistoryPage, err error) {
	if err := checkHistoryContext(ctx); err != nil {
		return HistoryPage{}, err
	}
	if before < 0 {
		return HistoryPage{}, fmt.Errorf("invalid history cursor %d: must be non-negative", before)
	}
	effectiveLimit, err := validateHistoryLimit(limit)
	if err != nil {
		return HistoryPage{}, err
	}
	// #nosec G304 -- the driver reads the caller-supplied session path; path containment belongs to core.
	file, err := os.Open(path)
	if err != nil {
		return HistoryPage{}, fmt.Errorf("open session file %q: %w", path, err)
	}
	defer func() {
		if closeErr := file.Close(); closeErr != nil {
			closeWrapped := fmt.Errorf("close session file %q: %w", path, closeErr)
			if err != nil {
				err = errors.Join(err, closeWrapped)
			} else {
				err = closeWrapped
			}
		}
	}()

	total, warnings, err := countHistoryRecords(ctx, file, path)
	if err != nil {
		return HistoryPage{}, err
	}
	if before >= total {
		return HistoryPage{NextCursor: 0, HasMore: false, Warnings: warnings}, nil
	}
	count := int64(effectiveLimit)
	remaining := total - before
	if count > remaining {
		count = remaining
	}
	startIndex := total - before - count
	lines, err := readHistoryWindowLines(ctx, file, path, startIndex, count)
	if err != nil {
		return HistoryPage{}, err
	}
	em := &historyEmitter{sessionID: sessionID}
	for _, raw := range lines {
		record, parseErr := parseHistoryRecord(raw)
		if parseErr != nil {
			return HistoryPage{}, fmt.Errorf("parse history record in %q: %w", path, parseErr)
		}
		if emitErr := emitHistoryRecord(ctx, em, record, raw); emitErr != nil {
			return HistoryPage{}, emitErr
		}
	}
	page = HistoryPage{Frames: em.frames, Warnings: warnings}
	if before+count < total {
		page.HasMore = true
		page.NextCursor = before + count
	}
	return page, nil
}

func countHistoryRecords(ctx context.Context, file *os.File, path string) (int64, []string, error) {
	lr := newHistoryLineReader(file)
	if _, err := readHistoryHeader(lr, path); err != nil {
		return 0, nil, err
	}
	var count int64
	var lastStart, lastLength int64
	for {
		if err := checkHistoryContext(ctx); err != nil {
			return 0, nil, err
		}
		_, start, length, nonEmpty, eof, err := lr.next(false)
		if err != nil {
			return 0, nil, err
		}
		if nonEmpty {
			count++
			lastStart = start
			lastLength = length
		}
		if eof {
			break
		}
	}
	var warnings []string
	if count > 0 {
		if err := validateHistoryRecordLine(file, lastStart, lastLength); err != nil {
			count--
			warnings = append(warnings, fmt.Sprintf("ignored corrupt trailing line at byte %d", lastStart))
		}
	}
	return count, warnings, nil
}

func validateHistoryRecordLine(file *os.File, start, length int64) error {
	if length <= 0 {
		return errors.New("empty trailing line")
	}
	section := io.NewSectionReader(file, start, length)
	br := bufio.NewReader(section)
	var first byte
	for {
		b, err := br.ReadByte()
		if err != nil {
			if errors.Is(err, io.EOF) {
				return errors.New("empty trailing line")
			}
			return fmt.Errorf("read trailing line: %w", err)
		}
		if b == ' ' || b == '\t' || b == '\r' || b == '\n' {
			continue
		}
		if b != '{' {
			return errors.New("trailing line is not a JSON object")
		}
		first = b
		break
	}
	decoder := json.NewDecoder(io.MultiReader(bytes.NewReader([]byte{first}), br))
	var sink struct{}
	if err := decoder.Decode(&sink); err != nil {
		return fmt.Errorf("decode trailing line: %w", err)
	}
	if err := decoder.Decode(&sink); err == nil {
		return errors.New("trailing line contains multiple JSON values")
	} else if !errors.Is(err, io.EOF) {
		return fmt.Errorf("decode trailing line data: %w", err)
	}
	return nil
}

func readHistoryWindowLines(
	ctx context.Context,
	file *os.File,
	path string,
	startIndex, count int64,
) ([][]byte, error) {
	if count == 0 {
		return nil, nil
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return nil, fmt.Errorf("rewind session file %q: %w", path, err)
	}
	lr := newHistoryLineReader(file)
	if _, err := readHistoryHeader(lr, path); err != nil {
		return nil, err
	}
	endIndex := startIndex + count
	lines := make([][]byte, 0, count)
	var index int64
	for int64(len(lines)) < count {
		if err := checkHistoryContext(ctx); err != nil {
			return nil, err
		}
		capture := index >= startIndex && index < endIndex
		raw, _, _, nonEmpty, eof, err := lr.next(capture)
		if err != nil {
			return nil, err
		}
		if nonEmpty {
			if index >= startIndex && index < endIndex {
				lines = append(lines, raw)
			}
			index++
			if index >= endIndex {
				break
			}
		}
		if eof {
			break
		}
	}
	if int64(len(lines)) != count {
		return nil, fmt.Errorf(
			"history file changed while paging %q: expected %d records, found %d",
			path, count, len(lines),
		)
	}
	return lines, nil
}

type historyEmitter struct {
	sessionID string
	seq       uint64
	frames    [][]byte
}

func (e *historyEmitter) emitFrame(
	ctx context.Context,
	typ string,
	payload json.RawMessage,
	ts time.Time,
	extension json.RawMessage,
) error {
	if err := checkHistoryContext(ctx); err != nil {
		return err
	}
	e.seq++
	event := protocol.Event{
		V:         protocol.Version,
		Type:      typ,
		SessionID: e.sessionID,
		Seq:       e.seq,
		TS:        ts,
		Payload:   payload,
		Extension: extension,
	}
	frame, err := protocol.MarshalEventFrame(event)
	if err != nil {
		return fmt.Errorf("marshal %s event: %w", typ, err)
	}
	e.frames = append(e.frames, frame)
	return nil
}

func emitHistoryTyped[T any](
	ctx context.Context,
	em *historyEmitter,
	typ string,
	payload T,
	ts time.Time,
	extension json.RawMessage,
) error {
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("marshal %s payload: %w", typ, err)
	}
	return em.emitFrame(ctx, typ, rawPayload, ts, extension)
}

func emitHistoryRaw(
	ctx context.Context,
	em *historyEmitter,
	typ string,
	payload json.RawMessage,
	ts time.Time,
	extension json.RawMessage,
) error {
	return em.emitFrame(ctx, typ, payload, ts, extension)
}

func parseHistoryTimestamp(value string) time.Time {
	if value == "" {
		return time.Time{}
	}
	ts, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return time.Time{}
	}
	return ts
}

func emitHistoryRecord(ctx context.Context, em *historyEmitter, record historyRecord, raw []byte) error {
	ts := parseHistoryTimestamp(record.Timestamp)
	extension := json.RawMessage(raw)
	if record.Type == "message" {
		return emitHistoryMessage(ctx, em, record, extension, ts)
	}
	return emitHistoryRaw(ctx, em, record.Type, extension, ts, extension)
}

func emitHistoryMessage(
	ctx context.Context,
	em *historyEmitter,
	record historyRecord,
	extension json.RawMessage,
	ts time.Time,
) error {
	message := record.Message
	switch message.Role {
	case "user":
		return emitHistoryUser(ctx, em, record, extension, ts)
	case "assistant":
		return emitHistoryAssistant(ctx, em, record, extension, ts)
	case "toolResult":
		status := "ok"
		if message.IsError {
			status = "error"
		}
		summary := historyToolResultSummary(message.Content, message.ToolName)
		return emitHistoryTyped(ctx, em, protocol.EventToolEnd, protocol.ToolEndPayload{
			CallID:  message.ToolCallID,
			Status:  status,
			Summary: summary,
		}, ts, extension)
	case "system":
		return nil
	default:
		return emitHistoryRaw(ctx, em, record.Type, extension, ts, extension)
	}
}

func emitHistoryUser(
	ctx context.Context,
	em *historyEmitter,
	record historyRecord,
	extension json.RawMessage,
	ts time.Time,
) error {
	messageID := "u-" + record.ID
	if err := emitHistoryTyped(ctx, em, protocol.EventMessageStart, protocol.MessageStartPayload{
		MessageID: messageID,
		Role:      "user",
	}, ts, extension); err != nil {
		return err
	}
	if text := extractUserText(record.Message.Content); text != "" {
		if err := emitHistoryTyped(ctx, em, protocol.EventTextDelta, protocol.TextDeltaPayload{
			MessageID: messageID,
			Text:      text,
		}, ts, extension); err != nil {
			return err
		}
	}
	if err := emitHistoryTyped(ctx, em, protocol.EventMessageEnd, protocol.MessageEndPayload{
		MessageID: messageID,
	}, ts, extension); err != nil {
		return err
	}
	blocks, err := decodeRawContentBlocks(record.Message.Content)
	if err == nil {
		for _, block := range blocks {
			if block.Type == "text" || block.Type == "image" || block.Type == "" {
				continue
			}
			if err := emitHistoryRaw(ctx, em, block.Type, block.Raw, ts, extension); err != nil {
				return err
			}
		}
	}
	return nil
}

func emitHistoryAssistant(
	ctx context.Context,
	em *historyEmitter,
	record historyRecord,
	extension json.RawMessage,
	ts time.Time,
) error {
	blocks, err := decodeAssistantBlocks(record.Message.Content)
	if err != nil {
		return err
	}
	messageID := "a-" + record.ID
	if err := emitHistoryTyped(ctx, em, protocol.EventMessageStart, protocol.MessageStartPayload{
		MessageID: messageID,
		Role:      "assistant",
	}, ts, extension); err != nil {
		return err
	}
	var toolCalls []assistantBlock
	for _, block := range blocks {
		switch block.Type {
		case "thinking":
			if err := emitHistoryTyped(ctx, em, protocol.EventThoughtDelta, protocol.ThoughtDeltaPayload{
				MessageID: messageID,
				Text:      block.Thinking,
			}, ts, extension); err != nil {
				return err
			}
		case "text":
			if err := emitHistoryTyped(ctx, em, protocol.EventTextDelta, protocol.TextDeltaPayload{
				MessageID: messageID,
				Text:      block.Text,
			}, ts, extension); err != nil {
				return err
			}
		case "image":
			// Image blocks are skipped in v0; assets belong to R5.
		case "toolCall":
			toolCalls = append(toolCalls, block)
		default:
			eventType := block.Type
			if eventType == "" {
				eventType = record.Type
			}
			if err := emitHistoryRaw(ctx, em, eventType, block.Raw, ts, extension); err != nil {
				return err
			}
		}
	}
	if err := emitHistoryTyped(ctx, em, protocol.EventMessageEnd, protocol.MessageEndPayload{
		MessageID: messageID,
	}, ts, extension); err != nil {
		return err
	}
	if record.Message.StopReason == "error" {
		message := record.Message.ErrorMessage
		if message == "" {
			message = "assistant error"
		}
		if err := emitHistoryTyped(ctx, em, protocol.EventError, protocol.ErrorPayload{
			Message: message,
		}, ts, extension); err != nil {
			return err
		}
	}
	for _, call := range toolCalls {
		if err := emitHistoryTyped(ctx, em, protocol.EventToolStart, protocol.ToolStartPayload{
			CallID: call.ID,
			Name:   call.Name,
			Title:  call.Name,
		}, ts, extension); err != nil {
			return err
		}
	}
	return nil
}

func decodeAssistantBlocks(content json.RawMessage) ([]assistantBlock, error) {
	trimmed := bytes.TrimSpace(content)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil, nil
	}
	switch trimmed[0] {
	case '"':
		var text string
		if err := json.Unmarshal(trimmed, &text); err != nil {
			return nil, fmt.Errorf("decode assistant content string: %w", err)
		}
		return []assistantBlock{{Type: "text", Text: text, Raw: json.RawMessage(trimmed)}}, nil
	case '[':
		var rawBlocks []json.RawMessage
		if err := json.Unmarshal(trimmed, &rawBlocks); err != nil {
			return nil, fmt.Errorf("decode assistant content blocks: %w", err)
		}
		blocks := make([]assistantBlock, 0, len(rawBlocks))
		for _, rawBlock := range rawBlocks {
			var block assistantBlock
			if err := json.Unmarshal(rawBlock, &block); err != nil {
				return nil, fmt.Errorf("decode assistant content block: %w", err)
			}
			block.Raw = rawBlock
			blocks = append(blocks, block)
		}
		return blocks, nil
	default:
		return nil, errors.New("assistant content is not an array or string")
	}
}

func decodeRawContentBlocks(content json.RawMessage) ([]rawContentBlock, error) {
	trimmed := bytes.TrimSpace(content)
	if len(trimmed) == 0 || trimmed[0] != '[' {
		return nil, nil
	}
	var rawBlocks []json.RawMessage
	if err := json.Unmarshal(trimmed, &rawBlocks); err != nil {
		return nil, fmt.Errorf("decode content blocks: %w", err)
	}
	blocks := make([]rawContentBlock, 0, len(rawBlocks))
	for _, rawBlock := range rawBlocks {
		var typed struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(rawBlock, &typed); err != nil {
			return nil, fmt.Errorf("decode content block type: %w", err)
		}
		blocks = append(blocks, rawContentBlock{Type: typed.Type, Raw: rawBlock})
	}
	return blocks, nil
}

func historyToolResultSummary(content json.RawMessage, toolName string) string {
	trimmed := bytes.TrimSpace(content)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return toolName
	}
	raw := trimmed
	if trimmed[0] == '[' {
		var blocks []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		}
		if err := json.Unmarshal(trimmed, &blocks); err == nil {
			hasText := false
			for _, block := range blocks {
				if block.Type == "text" && block.Text != "" {
					hasText = true
					break
				}
			}
			if !hasText {
				return toolName
			}
		}
		wrapped, err := json.Marshal(struct {
			Content json.RawMessage `json:"content"`
		}{Content: trimmed})
		if err == nil {
			raw = wrapped
		}
	}
	summary := extractToolResultText(raw)
	if summary == "" {
		summary = toolName
	}
	return summary
}
