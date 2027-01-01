package pi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/protocol"
)

func writeSessionLines(t *testing.T, lines ...string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "session.jsonl")
	content := strings.Join(lines, "\n")
	if len(lines) > 0 {
		content += "\n"
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func decodeHistoryFrames(t *testing.T, frames [][]byte) []protocol.Event {
	t.Helper()
	events := make([]protocol.Event, 0, len(frames))
	for index, frame := range frames {
		var event protocol.Event
		if err := json.Unmarshal(frame, &event); err != nil {
			t.Fatalf("decode history frame %d: %v", index, err)
		}
		events = append(events, event)
	}
	return events
}

func TestReadSessionMeta(t *testing.T) {
	t.Run("prefers session_info name and reads header", func(t *testing.T) {
		path := writeSessionLines(t,
			`{"type":"session","version":4,"id":"file-id-1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work/project"}`,
			`{"type":"message","id":"u1","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":[{"type":"text","text":"first user text"}]}}`,
			`{"type":"session_info","id":"si1","timestamp":"2026-01-01T00:00:02.000Z","name":"Pinned Title"}`,
		)
		meta, err := ReadSessionMeta(context.Background(), path)
		if err != nil {
			t.Fatal(err)
		}
		if meta.ID != "file-id-1" || meta.Cwd != "/work/project" || meta.SchemaVersion != 4 {
			t.Fatalf("meta header = %+v", meta)
		}
		if meta.Name != "Pinned Title" {
			t.Fatalf("meta.Name = %q, want Pinned Title", meta.Name)
		}
		if meta.FirstUserText != "first user text" {
			t.Fatalf("meta.FirstUserText = %q", meta.FirstUserText)
		}
	})

	t.Run("falls back to first user text truncated to 80 runes", func(t *testing.T) {
		longText := strings.Repeat("é", 90)
		path := writeSessionLines(t,
			`{"type":"session","version":3,"id":"file-id-2","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`,
			fmt.Sprintf(`{"type":"message","id":"u1","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":%q}}`, longText),
			`{"type":"message","id":"u2","timestamp":"2026-01-01T00:00:02.000Z","message":{"role":"user","content":[{"type":"text","text":"second"}]}}`,
		)
		meta, err := ReadSessionMeta(context.Background(), path)
		if err != nil {
			t.Fatal(err)
		}
		wantName := strings.Repeat("é", 80)
		if meta.Name != wantName {
			t.Fatalf("meta.Name = %q, want 80-rune prefix", meta.Name)
		}
		if meta.FirstUserText != longText {
			t.Fatalf("meta.FirstUserText = %q, want full first text", meta.FirstUserText)
		}
	})

	t.Run("header-only file is valid and minimal", func(t *testing.T) {
		path := writeSessionLines(t,
			`{"type":"session","version":3,"id":"header-only","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`,
		)
		meta, err := ReadSessionMeta(context.Background(), path)
		if err != nil {
			t.Fatal(err)
		}
		if meta.ID != "header-only" || meta.SchemaVersion != 3 || meta.Name != "" || meta.FirstUserText != "" {
			t.Fatalf("meta = %+v", meta)
		}
		page, err := ReadHistoryPage(context.Background(), path, "client-session", 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(page.Frames) != 0 || page.HasMore || page.NextCursor != 0 {
			t.Fatalf("header-only page = %+v", page)
		}
	})

	t.Run("empty and non-session files are rejected", func(t *testing.T) {
		empty := writeSessionLines(t)
		if _, err := ReadSessionMeta(context.Background(), empty); err == nil ||
			!strings.Contains(err.Error(), "not a pi session file: "+empty) {
			t.Fatalf("empty meta err = %v", err)
		}
		if _, err := ReadHistoryPage(context.Background(), empty, "sid", 0, 0); err == nil ||
			!strings.Contains(err.Error(), "not a pi session file: "+empty) {
			t.Fatalf("empty page err = %v", err)
		}
		wrong := writeSessionLines(t, `{"type":"message","id":"u1"}`)
		if _, err := ReadSessionMeta(context.Background(), wrong); err == nil ||
			!strings.Contains(err.Error(), "not a pi session file") {
			t.Fatalf("wrong header err = %v", err)
		}
		garbage := writeSessionLines(t, `not json`)
		if _, err := ReadSessionMeta(context.Background(), garbage); err == nil ||
			!strings.Contains(err.Error(), "not a pi session file") {
			t.Fatalf("garbage header err = %v", err)
		}
	})

	t.Run("corrupt trailing line stops meta scan", func(t *testing.T) {
		path := writeSessionLines(t,
			`{"type":"session","version":3,"id":"id","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`,
			`{"type":"session_info","id":"si1","timestamp":"2026-01-01T00:00:01.000Z","name":"Good"}`,
			`{"type":"message","id":"bad"`,
		)
		meta, err := ReadSessionMeta(context.Background(), path)
		if err != nil {
			t.Fatal(err)
		}
		if meta.Name != "Good" {
			t.Fatalf("meta.Name = %q, want Good", meta.Name)
		}
	})
}

func TestReadHistoryPageMapping(t *testing.T) {
	lines := []string{
		`{"type":"session","version":3,"id":"file-id","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`,
		`{"type":"session_info","id":"info1","timestamp":"2026-01-01T00:00:01.000Z","name":"My Session"}`,
		`{"type":"model_change","id":"mc1","timestamp":"2026-01-01T00:00:02.000Z","provider":"p","modelId":"m"}`,
		`{"type":"thinking_level_change","id":"tl1","timestamp":"2026-01-01T00:00:03.000Z","thinkingLevel":"high"}`,
		`{"type":"custom","id":"cu1","timestamp":"2026-01-01T00:00:04.000Z","customType":"ext","data":{"x":1}}`,
		`{"type":"custom_message","id":"cm1","timestamp":"2026-01-01T00:00:05.000Z","customType":"ext","content":"note","display":true}`,
		`{"type":"compaction","id":"cp1","timestamp":"2026-01-01T00:00:06.000Z","summary":"summary","firstKeptEntryId":"x","tokensBefore":10}`,
		`{"type":"context_edit","id":"ce1","timestamp":"2026-01-01T00:00:07.000Z","targetId":"u1","replacement":null}`,
		`{"type":"future_record","id":"fr1","timestamp":"2026-01-01T00:00:08.000Z","extra":{"a":1}}`,
		`{"type":"message","id":"sys1","timestamp":"2026-01-01T00:00:09.000Z","message":{"role":"system","content":"ignored"}}`,
		`{"type":"message","id":"u1","timestamp":"2026-01-01T00:00:10.000Z","message":{"role":"user","content":[{"type":"text","text":"hello "},{"type":"text","text":"world"},{"type":"image","data":"aGVsbG8=","mimeType":"image/png"}]}}`,
		`{"type":"message","id":"a1","timestamp":"2026-01-01T00:00:11.000Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"deep thought"},{"type":"text","text":"answer"},{"type":"toolCall","id":"call_1","name":"read","arguments":{"path":"x"}}],"stopReason":"toolUse"}}`,
		`{"type":"message","id":"tr1","timestamp":"2026-01-01T00:00:12.000Z","message":{"role":"toolResult","toolCallId":"call_1","toolName":"read","content":[{"type":"text","text":"file body"}],"isError":false,"durationMs":4}}`,
		`{"type":"message","id":"tr2","timestamp":"2026-01-01T00:00:13.000Z","message":{"role":"toolResult","toolCallId":"call_2","toolName":"fallback_tool","content":[],"isError":true}}`,
		`{"type":"message","id":"a2","timestamp":"2026-01-01T00:00:14.000Z","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"boom"}}`,
		`{"type":"message","id":"a3","timestamp":"2026-01-01T00:00:15.000Z","message":{"role":"assistant","content":[{"type":"image","data":"aGVsbG8=","mimeType":"image/png"}],"stopReason":"stop"}}`,
		`{"type":"message","id":"b1","timestamp":"2026-01-01T00:00:16.000Z","message":{"role":"bashExecution","command":"ls","output":"x","exitCode":0,"cancelled":false,"truncated":false}}`,
		`{"type":"message","id":"mystery","timestamp":"2026-01-01T00:00:17.000Z","message":{"role":"mysteryRole","content":"?"}}`,
		`{"type":"message","id":"broken"`,
	}
	path := writeSessionLines(t, lines...)

	page, err := ReadHistoryPage(context.Background(), path, "client-session", 0, 200)
	if err != nil {
		t.Fatal(err)
	}
	if !page.HasMore && page.NextCursor != 0 {
		t.Fatalf("page cursor = %d hasMore=%v", page.NextCursor, page.HasMore)
	}
	if len(page.Warnings) != 1 || !strings.Contains(page.Warnings[0], "corrupt trailing line") {
		t.Fatalf("warnings = %v", page.Warnings)
	}
	events := decodeHistoryFrames(t, page.Frames)
	wantTypes := []string{
		"session_info",
		protocol.EventModelChange,
		protocol.EventThinkingChange,
		"custom",
		"custom_message",
		"compaction",
		"context_edit",
		"future_record",
		protocol.EventMessageStart,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventMessageStart,
		protocol.EventThoughtDelta,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventToolStart,
		protocol.EventToolEnd,
		protocol.EventToolEnd,
		protocol.EventMessageStart,
		protocol.EventMessageEnd,
		protocol.EventError,
		protocol.EventMessageStart,
		protocol.EventMessageEnd,
		"message",
		"message",
	}
	if got := eventTypes(events); !reflect.DeepEqual(got, wantTypes) {
		t.Fatalf("event types = %v\nwant         = %v", got, wantTypes)
	}

	for index, event := range events {
		if event.V != protocol.Version {
			t.Fatalf("frame %d version = %d", index, event.V)
		}
		if event.SessionID != "client-session" {
			t.Fatalf("frame %d session_id = %q", index, event.SessionID)
		}
		if event.Seq != uint64(index+1) {
			t.Fatalf("frame %d seq = %d, want %d", index, event.Seq, index+1)
		}
		if event.TS.IsZero() {
			t.Fatalf("frame %d timestamp is zero", index)
		}
		if len(event.Extension) == 0 {
			t.Fatalf("frame %d missing extension", index)
		}
	}

	// Raw normalized records preserve their original type, payload, and extension.
	rawPairs := [][2]int{{0, 1}, {3, 4}, {4, 5}, {5, 6}, {6, 7}, {7, 8}}
	for _, pair := range rawPairs {
		event := events[pair[0]]
		line := lines[pair[1]]
		if !bytes.Equal(event.Payload, []byte(line)) || !bytes.Equal(event.Extension, []byte(line)) {
			t.Fatalf("raw frame %d payload/extension mismatch\npayload=%s\nextension=%s", pair[0], event.Payload, event.Extension)
		}
	}

	var modelChange protocol.ModelChangePayload
	if err := json.Unmarshal(events[1].Payload, &modelChange); err != nil {
		t.Fatal(err)
	}
	if modelChange.Provider != "p" || modelChange.Model != "m" || modelChange.Label != "" {
		t.Fatalf("model.change payload = %+v", modelChange)
	}
	if !bytes.Equal(events[1].Extension, []byte(lines[2])) {
		t.Fatalf("model.change extension = %s, want %s", events[1].Extension, lines[2])
	}
	var thinkingChange protocol.ThinkingChangePayload
	if err := json.Unmarshal(events[2].Payload, &thinkingChange); err != nil {
		t.Fatal(err)
	}
	if thinkingChange.Level != "high" {
		t.Fatalf("thinking.change payload = %+v", thinkingChange)
	}
	if !bytes.Equal(events[2].Extension, []byte(lines[3])) {
		t.Fatalf("thinking.change extension = %s, want %s", events[2].Extension, lines[3])
	}

	var start protocol.MessageStartPayload
	if err := json.Unmarshal(events[8].Payload, &start); err != nil {
		t.Fatal(err)
	}
	if start.MessageID != "u-u1" || start.Role != "user" {
		t.Fatalf("user start = %+v", start)
	}
	var delta protocol.TextDeltaPayload
	if err := json.Unmarshal(events[9].Payload, &delta); err != nil {
		t.Fatal(err)
	}
	if delta.MessageID != "u-u1" || delta.Text != "hello world" {
		t.Fatalf("user delta = %+v", delta)
	}
	var end protocol.MessageEndPayload
	if err := json.Unmarshal(events[10].Payload, &end); err != nil {
		t.Fatal(err)
	}
	if end.MessageID != "u-u1" {
		t.Fatalf("user end = %+v", end)
	}

	if err := json.Unmarshal(events[11].Payload, &start); err != nil {
		t.Fatal(err)
	}
	if start.MessageID != "a-a1" || start.Role != "assistant" {
		t.Fatalf("assistant start = %+v", start)
	}
	var thought protocol.ThoughtDeltaPayload
	if err := json.Unmarshal(events[12].Payload, &thought); err != nil {
		t.Fatal(err)
	}
	if thought.MessageID != "a-a1" || thought.Text != "deep thought" {
		t.Fatalf("thought delta = %+v", thought)
	}
	if err := json.Unmarshal(events[13].Payload, &delta); err != nil {
		t.Fatal(err)
	}
	if delta.MessageID != "a-a1" || delta.Text != "answer" {
		t.Fatalf("assistant text delta = %+v", delta)
	}
	var toolStart protocol.ToolStartPayload
	if err := json.Unmarshal(events[15].Payload, &toolStart); err != nil {
		t.Fatal(err)
	}
	if toolStart.CallID != "call_1" || toolStart.Name != "read" || toolStart.Title != "read" {
		t.Fatalf("tool.start = %+v", toolStart)
	}
	var toolEnd protocol.ToolEndPayload
	if err := json.Unmarshal(events[16].Payload, &toolEnd); err != nil {
		t.Fatal(err)
	}
	if toolEnd.CallID != "call_1" || toolEnd.Status != "ok" || toolEnd.Summary != "file body" {
		t.Fatalf("tool.end = %+v", toolEnd)
	}
	if err := json.Unmarshal(events[17].Payload, &toolEnd); err != nil {
		t.Fatal(err)
	}
	if toolEnd.CallID != "call_2" || toolEnd.Status != "error" || toolEnd.Summary != "fallback_tool" {
		t.Fatalf("error tool.end = %+v", toolEnd)
	}
	var errPayload protocol.ErrorPayload
	if err := json.Unmarshal(events[20].Payload, &errPayload); err != nil {
		t.Fatal(err)
	}
	if errPayload.Message != "boom" {
		t.Fatalf("error payload = %+v", errPayload)
	}
	// bashExecution and unknown message roles replay as raw message records.
	for _, index := range []int{23, 24} {
		if !bytes.Equal(events[index].Payload, events[index].Extension) {
			t.Fatalf("raw message frame %d payload differs from extension", index)
		}
	}

	// Timestamps come from each record, not time.Now().
	wantUserTS, err := time.Parse(time.RFC3339Nano, "2026-01-01T00:00:10.000Z")
	if err != nil {
		t.Fatal(err)
	}
	if !events[8].TS.Equal(wantUserTS) || !events[10].TS.Equal(wantUserTS) {
		t.Fatalf("user record timestamps = %v, %v; want %v", events[8].TS, events[10].TS, wantUserTS)
	}

	// Reader ids are stable across re-reads.
	page2, err := ReadHistoryPage(context.Background(), path, "client-session", 0, 200)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(page2.Frames[8], page.Frames[8]) || !bytes.Equal(page2.Frames[15], page.Frames[15]) {
		t.Fatal("history page bytes changed across re-reads")
	}
}

func recordID(line string) string {
	var record struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(line), &record); err != nil {
		return ""
	}
	return record.ID
}

func TestReadHistoryPageUnknownContentBlocksAreNotFatal(t *testing.T) {
	path := writeSessionLines(t,
		`{"type":"session","version":3,"id":"s","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`,
		`{"type":"message","id":"a1","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"assistant","content":[{"type":"audio","data":"abc"},{"type":"text","text":"ok"}],"stopReason":"stop"}}`,
	)
	page, err := ReadHistoryPage(context.Background(), path, "sid", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	events := decodeHistoryFrames(t, page.Frames)
	if got, want := eventTypes(events), []string{
		protocol.EventMessageStart,
		"audio",
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("event types = %v, want %v", got, want)
	}
	if string(events[1].Payload) != `{"type":"audio","data":"abc"}` {
		t.Fatalf("raw content block payload = %s", events[1].Payload)
	}
}

func TestReadHistoryPageUserUnexpectedContentBlock(t *testing.T) {
	path := writeSessionLines(t,
		`{"type":"session","version":3,"id":"s","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`,
		`{"type":"message","id":"u1","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":[{"type":"text","text":"hi"},{"type":"audio","data":"abc"},{"type":"image","data":"aGVsbG8=","mimeType":"image/png"}]}}`,
	)
	page, err := ReadHistoryPage(context.Background(), path, "sid", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	events := decodeHistoryFrames(t, page.Frames)
	if got, want := eventTypes(events), []string{
		protocol.EventMessageStart,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("event types = %v, want %v", got, want)
	}
}

func TestReadHistoryPageMidFileCorruptLine(t *testing.T) {
	path := writeSessionLines(t,
		`{"type":"session","version":3,"id":"s","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`,
		`{"type":"custom","id":"r0","timestamp":"2026-01-01T00:00:01.000Z","customType":"item"}`,
		`{"type":"custom","id":"broken"`,
		`{"type":"custom","id":"r1","timestamp":"2026-01-01T00:00:03.000Z","customType":"item"}`,
		`{"type":"custom","id":"r2","timestamp":"2026-01-01T00:00:04.000Z","customType":"item"}`,
	)
	full, err := ReadHistoryPage(context.Background(), path, "sid", 0, 200)
	if err != nil {
		t.Fatal(err)
	}
	if len(full.Warnings) != 1 || !strings.Contains(full.Warnings[0], "ignored corrupt record line at byte") {
		t.Fatalf("warnings = %v", full.Warnings)
	}
	fullEvents := decodeHistoryFrames(t, full.Frames)
	if len(fullEvents) != 3 {
		t.Fatalf("full page frame count = %d, want 3", len(fullEvents))
	}
	for index, wantID := range []string{"r0", "r1", "r2"} {
		if gotID := recordID(string(fullEvents[index].Extension)); gotID != wantID {
			t.Fatalf("record %d id = %q, want %q", index, gotID, wantID)
		}
	}

	newest, err := ReadHistoryPage(context.Background(), path, "sid", 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(newest.Warnings) != 0 || !newest.HasMore || newest.NextCursor != 2 {
		t.Fatalf("newest page = %+v", newest)
	}
	if got := recordID(string(decodeHistoryFrames(t, newest.Frames)[0].Extension)); got != "r1" {
		t.Fatalf("newest page first id = %q, want r1", got)
	}
	older, err := ReadHistoryPage(context.Background(), path, "sid", newest.NextCursor, 2)
	if err != nil {
		t.Fatal(err)
	}
	if older.HasMore || older.NextCursor != 0 {
		t.Fatalf("older page cursor = %d hasMore=%v", older.NextCursor, older.HasMore)
	}
	if len(older.Warnings) != 1 || !strings.Contains(older.Warnings[0], "ignored corrupt record line at byte") {
		t.Fatalf("older warnings = %v", older.Warnings)
	}
	olderEvents := decodeHistoryFrames(t, older.Frames)
	if len(olderEvents) != 1 || recordID(string(olderEvents[0].Extension)) != "r0" {
		t.Fatalf("older page records = %d", len(olderEvents))
	}
}

func TestReadHistoryPagePaging(t *testing.T) {
	const recordCount = 9
	lines := []string{
		`{"type":"session","version":3,"id":"paged","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`,
	}
	for index := 0; index < recordCount; index++ {
		lines = append(lines, fmt.Sprintf(
			`{"type":"custom","id":"r-%d","timestamp":"2026-01-01T00:00:%02d.000Z","customType":"item","data":{"n":%d}}`,
			index, index+1, index,
		))
	}
	path := writeSessionLines(t, lines...)

	var collected []protocol.Event
	before := int64(0)
	pageCount := 0
	for {
		page, err := ReadHistoryPage(context.Background(), path, "sid", before, 2)
		if err != nil {
			t.Fatal(err)
		}
		if pageCount == 0 {
			if !page.HasMore || page.NextCursor != 2 {
				t.Fatalf("first page cursor = %d hasMore=%v, want 2/true", page.NextCursor, page.HasMore)
			}
		}
		events := decodeHistoryFrames(t, page.Frames)
		// Every page is oldest-first, and at most one record's frames per limit
		// amount (each custom record emits one frame).
		for index := 1; index < len(events); index++ {
			if events[index].Seq != events[index-1].Seq+1 {
				t.Fatalf("non-contiguous page seq at %d", index)
			}
		}
		collected = append(append([]protocol.Event{}, events...), collected...)
		pageCount++
		if !page.HasMore {
			if page.NextCursor != 0 {
				t.Fatalf("terminal NextCursor = %d, want 0", page.NextCursor)
			}
			break
		}
		if page.NextCursor == 0 || page.NextCursor == before {
			t.Fatalf("invalid next cursor %d (before %d)", page.NextCursor, before)
		}
		before = page.NextCursor
		if pageCount > recordCount {
			t.Fatal("paging did not terminate")
		}
	}
	if len(collected) != recordCount {
		t.Fatalf("collected %d records, want %d", len(collected), recordCount)
	}
	for index, event := range collected {
		if string(event.Extension) == "" {
			t.Fatalf("record %d missing extension", index)
		}
		id := recordID(string(event.Extension))
		if id != fmt.Sprintf("r-%d", index) {
			t.Fatalf("record %d id = %q, want r-%d", index, id, index)
		}
	}
	if got := eventTypes(collected); !reflect.DeepEqual(got, []string{
		"custom", "custom", "custom", "custom", "custom", "custom", "custom", "custom", "custom",
	}) {
		t.Fatalf("collected types = %v", got)
	}
}

func TestReadHistoryPageBoundaryKeepsWholeRecordTogether(t *testing.T) {
	path := writeSessionLines(t,
		`{"type":"session","version":3,"id":"s","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`,
		`{"type":"message","id":"u1","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":"hi"}}`,
		`{"type":"message","id":"a1","timestamp":"2026-01-01T00:00:02.000Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"t"},{"type":"text","text":"x"},{"type":"toolCall","id":"c1","name":"tool","arguments":{}}],"stopReason":"toolUse"}}`,
	)
	newest, err := ReadHistoryPage(context.Background(), path, "sid", 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := eventTypes(decodeHistoryFrames(t, newest.Frames)), []string{
		protocol.EventMessageStart,
		protocol.EventThoughtDelta,
		protocol.EventTextDelta,
		protocol.EventMessageEnd,
		protocol.EventToolStart,
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("newest window types = %v, want %v", got, want)
	}
	if !newest.HasMore || newest.NextCursor != 1 {
		t.Fatalf("newest window cursor = %d hasMore=%v", newest.NextCursor, newest.HasMore)
	}
	older, err := ReadHistoryPage(context.Background(), path, "sid", newest.NextCursor, 1)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := eventTypes(decodeHistoryFrames(t, older.Frames)), []string{
		protocol.EventMessageStart, protocol.EventTextDelta, protocol.EventMessageEnd,
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("older window types = %v, want %v", got, want)
	}
	if older.HasMore || older.NextCursor != 0 {
		t.Fatalf("older window = %+v", older)
	}
}

func TestReadHistoryPageValidationAndReadOnly(t *testing.T) {
	path := writeSessionLines(t,
		`{"type":"session","version":3,"id":"s","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`,
		`{"type":"custom","id":"c1","timestamp":"2026-01-01T00:00:01.000Z","customType":"x"}`,
	)
	ctx := context.Background()
	for _, limit := range []int{-1, 1001} {
		if _, err := ReadHistoryPage(ctx, path, "sid", 0, limit); err == nil {
			t.Fatalf("limit %d was accepted", limit)
		}
	}
	if _, err := ReadHistoryPage(ctx, path, "sid", -1, 1); err == nil {
		t.Fatal("negative cursor was accepted")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := ReadHistoryPage(cancelled, path, "sid", 0, 1); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled read err = %v, want context.Canceled", err)
	}
	if _, err := ReadSessionMeta(cancelled, path); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled meta err = %v, want context.Canceled", err)
	}

	fixed := time.Date(2026, 2, 3, 4, 5, 6, 0, time.UTC)
	if err := os.Chtimes(path, fixed, fixed); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o400); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ReadSessionMeta(ctx, path); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadHistoryPage(ctx, path, "sid", 0, 0); err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if !after.ModTime().Equal(before.ModTime()) {
		t.Fatalf("mtime changed from %v to %v", before.ModTime(), after.ModTime())
	}
	if after.Size() != before.Size() {
		t.Fatalf("size changed from %d to %d", before.Size(), after.Size())
	}
}

func TestReadHistoryPageLargeFixture(t *testing.T) {
	const recordCount = 1500
	var builder strings.Builder
	builder.WriteString(`{"type":"session","version":3,"id":"large","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/work"}`)
	builder.WriteByte('\n')
	payload := strings.Repeat("x", 512)
	for index := 0; index < recordCount; index++ {
		fmt.Fprintf(&builder,
			`{"type":"custom","id":"r-%d","timestamp":"2026-01-01T00:00:00.000Z","customType":"bulk","data":{"text":%q}}`+"\n",
			index, payload,
		)
	}
	path := filepath.Join(t.TempDir(), "large.jsonl")
	if err := os.WriteFile(path, []byte(builder.String()), 0o600); err != nil {
		t.Fatal(err)
	}

	var pages [][]protocol.Event
	before := int64(0)
	for {
		page, err := ReadHistoryPage(context.Background(), path, "sid", before, 0)
		if err != nil {
			t.Fatal(err)
		}
		events := decodeHistoryFrames(t, page.Frames)
		if len(events) > defaultHistoryLimit {
			t.Fatalf("page has %d frames, want <= %d", len(events), defaultHistoryLimit)
		}
		pages = append(pages, events)
		if !page.HasMore {
			if page.NextCursor != 0 {
				t.Fatalf("final cursor = %d", page.NextCursor)
			}
			break
		}
		if page.NextCursor <= before {
			t.Fatalf("cursor did not advance: %d -> %d", before, page.NextCursor)
		}
		before = page.NextCursor
		if len(pages) > recordCount/defaultHistoryLimit+2 {
			t.Fatal("large paging did not terminate")
		}
	}
	var ids []string
	for pageIndex := len(pages) - 1; pageIndex >= 0; pageIndex-- {
		for _, event := range pages[pageIndex] {
			ids = append(ids, recordID(string(event.Extension)))
		}
	}
	if len(ids) != recordCount {
		t.Fatalf("collected %d records, want %d", len(ids), recordCount)
	}
	seen := make(map[string]bool, recordCount)
	for index, id := range ids {
		want := fmt.Sprintf("r-%d", index)
		if id != want {
			t.Fatalf("record %d id = %q, want %q", index, id, want)
		}
		if seen[id] {
			t.Fatalf("duplicate record %q", id)
		}
		seen[id] = true
	}
}

type comparableHistoryEvent struct {
	Type    string
	Role    string
	Text    string
	CallID  string
	Name    string
	Title   string
	Status  string
	Message string
}

func compareNormalizedEvents(events []protocol.Event) []comparableHistoryEvent {
	var result []comparableHistoryEvent
	appendDelta := func(eventType, text string) {
		if len(result) > 0 && result[len(result)-1].Type == eventType {
			result[len(result)-1].Text += text
			return
		}
		result = append(result, comparableHistoryEvent{Type: eventType, Text: text})
	}
	for _, event := range events {
		switch event.Type {
		case protocol.EventMessageStart:
			var payload protocol.MessageStartPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				panic(err)
			}
			result = append(result, comparableHistoryEvent{Type: event.Type, Role: payload.Role})
		case protocol.EventTextDelta:
			var payload protocol.TextDeltaPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				panic(err)
			}
			appendDelta(event.Type, payload.Text)
		case protocol.EventThoughtDelta:
			var payload protocol.ThoughtDeltaPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				panic(err)
			}
			appendDelta(event.Type, payload.Text)
		case protocol.EventMessageEnd:
			result = append(result, comparableHistoryEvent{Type: event.Type})
		case protocol.EventToolStart:
			var payload protocol.ToolStartPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				panic(err)
			}
			result = append(result, comparableHistoryEvent{
				Type:   event.Type,
				CallID: payload.CallID,
				Name:   payload.Name,
				Title:  payload.Title,
			})
		case protocol.EventToolEnd:
			var payload protocol.ToolEndPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				panic(err)
			}
			result = append(result, comparableHistoryEvent{
				Type:   event.Type,
				CallID: payload.CallID,
				Status: payload.Status,
				Text:   payload.Summary,
			})
		case protocol.EventError:
			var payload protocol.ErrorPayload
			if err := json.Unmarshal(event.Payload, &payload); err != nil {
				panic(err)
			}
			result = append(result, comparableHistoryEvent{Type: event.Type, Message: payload.Message})
		}
	}
	return result
}

func mappedEvents(events []protocol.Event) []protocol.Event {
	mapped := make([]protocol.Event, 0, len(events))
	for _, event := range events {
		switch event.Type {
		case protocol.EventMessageStart,
			protocol.EventTextDelta,
			protocol.EventThoughtDelta,
			protocol.EventMessageEnd,
			protocol.EventToolStart,
			protocol.EventToolEnd,
			protocol.EventError:
			mapped = append(mapped, event)
		}
	}
	return mapped
}

func TestHistoryMatchesLiveScriptedSession(t *testing.T) {
	binary := requireRealPi(t)
	toolDir := t.TempDir()
	toolFile := filepath.Join(toolDir, "tool.txt")
	if err := os.WriteFile(toolFile, []byte("hello history file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	pathJSON, err := json.Marshal(toolFile)
	if err != nil {
		t.Fatal(err)
	}
	script := []scriptedResponse{
		{
			Thinking:  []string{"need tool "},
			ToolCalls: []scriptedToolCall{{ID: "call_history_1", Name: "read", Arguments: json.RawMessage(fmt.Sprintf(`{"path":%s}`, pathJSON))}},
		},
		{
			Thinking: []string{"after tool "},
			Text:     []string{"done ", "reading"},
		},
	}
	scriptJSON, err := json.Marshal(script)
	if err != nil {
		t.Fatal(err)
	}
	extPath, err := filepath.Abs(filepath.Join("testdata", "scripted-model.ts"))
	if err != nil {
		t.Fatal(err)
	}
	tmp := t.TempDir()
	sessionDir := filepath.Join(tmp, "sessions")
	args := []string{
		"--agent-dir", filepath.Join(tmp, "agent"),
		"--no-extensions",
		"-e", extPath,
		"--provider", "pixip-scripted",
		"--model", "scripted-1",
		"--offline",
		"--no-skills",
		"--no-prompt-templates",
		"--no-context-files",
		"--no-themes",
	}
	var stderr bytes.Buffer
	sessionID := "sess-history-live"
	env := append(os.Environ(), "PIXIP_PI_SCRIPT="+string(scriptJSON))
	process, err := Start(context.Background(), Config{
		Binary:     binary,
		SessionID:  sessionID,
		SessionDir: sessionDir,
		Cwd:        tmp,
		Args:       args,
		Env:        env,
		Stderr:     &stderr,
	})
	if err != nil {
		t.Fatalf("start real pi (stderr=%s): %v", stderr.String(), err)
	}
	reader := newFrameReader(t, process.Frames(), sessionID)
	readReady(t, reader)
	reportedSessionFile := process.SessionFile()
	if reportedSessionFile == "" {
		t.Fatal("SessionFile is empty after get_state")
	}
	sendNormalizedPrompt(t, process, "read the file")
	liveEvents := reader.untilAgentEnd()
	if err := process.Close(); err != nil {
		t.Fatalf("close real pi: %v (stderr=%s)", err, stderr.String())
	}

	var sessionPath string
	err = filepath.WalkDir(sessionDir, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".jsonl") {
			if sessionPath != "" {
				return fmt.Errorf("multiple session files under %s", sessionDir)
			}
			sessionPath = path
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if sessionPath == "" {
		t.Fatalf("no session file generated under %s", sessionDir)
	}
	if reportedSessionFile != sessionPath {
		t.Fatalf("SessionFile = %q, want generated session file %q", reportedSessionFile, sessionPath)
	}

	meta, err := ReadSessionMeta(context.Background(), sessionPath)
	if err != nil {
		t.Fatal(err)
	}
	if meta.ID == "" || meta.Cwd == "" || meta.SchemaVersion == 0 {
		t.Fatalf("meta = %+v", meta)
	}
	listed, err := ListSessions(context.Background(), sessionDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 || listed[0].ID != meta.ID || listed[0].Label == "" || listed[0].File != filepath.Base(sessionPath) {
		t.Fatalf("listed = %+v, want generated session %s with usable label", listed, filepath.Base(sessionPath))
	}

	var historyFrames [][]byte
	before := int64(0)
	for {
		page, err := ReadHistoryPage(context.Background(), sessionPath, "readonly-client", before, 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(page.Warnings) > 0 {
			t.Fatalf("warnings = %v", page.Warnings)
		}
		historyFrames = append(append([][]byte{}, page.Frames...), historyFrames...)
		if !page.HasMore {
			break
		}
		before = page.NextCursor
	}
	historyEvents := decodeHistoryFrames(t, historyFrames)
	for index, event := range historyEvents {
		if event.SessionID != "readonly-client" {
			t.Fatalf("history frame %d session_id = %q", index, event.SessionID)
		}
	}

	liveComparable := compareNormalizedEvents(mappedEvents(liveEvents))
	historyComparable := compareNormalizedEvents(mappedEvents(historyEvents))
	if !reflect.DeepEqual(historyComparable, liveComparable) {
		t.Fatalf("history frames differ from live path\nlive:    %#v\nhistory: %#v\nlive raw types: %v\nhistory raw: %s",
			liveComparable, historyComparable, eventTypes(liveEvents), eventTypes(historyEvents))
	}
}
