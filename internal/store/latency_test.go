package store_test

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"path/filepath"
	"testing"
	"time"

	"github.com/sloppymcslopperson/pixip/internal/driver/dummy"
	"github.com/sloppymcslopperson/pixip/internal/hub"
	"github.com/sloppymcslopperson/pixip/internal/protocol"
	"github.com/sloppymcslopperson/pixip/internal/store"
)

const (
	latencyBudgetPerRound = 15 * time.Millisecond
	latencySingleRoundCap = 5 * latencyBudgetPerRound // 75 ms, recorded in docs/architecture/latency-budget.md
	latencyWarmupRounds   = 3
	latencyMeasuredRounds = 20
)

func TestPromptToAgentStartLatencyBudget(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "pixip.db")
	st, err := store.Open(ctx, path, testStoreLogger())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() {
		if err := st.Close(); err != nil {
			t.Errorf("close store: %v", err)
		}
	})

	const sessionID = "sess-latency"
	turns := make([]dummy.Turn, latencyWarmupRounds+latencyMeasuredRounds)
	for i := range turns {
		turns[i] = dummy.Turn{Actions: []dummy.Action{}}
	}
	proc, err := dummy.NewProcess(ctx, sessionID, 0, &dummy.Script{Turns: turns})
	if err != nil {
		t.Fatalf("start dummy: %v", err)
	}
	reg, err := hub.New(ctx, hub.Config{
		SessionID:   sessionID,
		Process:     proc,
		Sink:        st,
		Replayer:    st,
		ReplayLimit: 200,
		QueueSize:   64,
	})
	if err != nil {
		t.Fatalf("start hub: %v", err)
	}
	t.Cleanup(func() {
		if err := reg.Close(); err != nil {
			t.Errorf("close hub: %v", err)
		}
	})

	sub, err := reg.Attach(ctx, math.MaxInt64, "")
	if err != nil {
		t.Fatalf("attach: %v", err)
	}
	defer reg.Detach(context.WithoutCancel(ctx), sub)
	if ack := decodeHubEvent(t, readHubFrame(t, sub)); ack.Type != protocol.EventAttachAck {
		t.Fatalf("first frame type = %q, want attach.ack", ack.Type)
	}

	prompt, err := protocol.MarshalCommand(protocol.CommandPrompt, protocol.PromptPayload{Text: "latency"})
	if err != nil {
		t.Fatalf("marshal prompt: %v", err)
	}

	runRound := func() time.Duration {
		start := time.Now()
		if sendErr := reg.HandleClientCommand(ctx, sub, prompt); sendErr != nil {
			t.Fatalf("send prompt: %v", sendErr)
		}
		agentStart := false
		var elapsed time.Duration
		for {
			frame := readHubFrame(t, sub)
			var event protocol.Event
			if unmarshalErr := json.Unmarshal(frame, &event); unmarshalErr != nil {
				t.Fatalf("decode frame: %v", unmarshalErr)
			}
			if !agentStart && event.Type == protocol.EventAgentStart {
				elapsed = time.Since(start)
				agentStart = true
			}
			if event.Type == protocol.EventAgentEnd {
				break
			}
		}
		if !agentStart {
			t.Fatal("agent.start was not observed")
		}
		return elapsed
	}

	for i := 0; i < latencyWarmupRounds; i++ {
		runRound()
	}
	durations := make([]time.Duration, 0, latencyMeasuredRounds)
	var total time.Duration
	var maxDuration time.Duration
	for i := 0; i < latencyMeasuredRounds; i++ {
		d := runRound()
		durations = append(durations, d)
		total += d
		if d > maxDuration {
			maxDuration = d
		}
	}
	average := total / time.Duration(latencyMeasuredRounds)
	t.Logf("prompt -> agent.start under -race: avg=%s max=%s over %d rounds", average, maxDuration, latencyMeasuredRounds)
	if average > latencyBudgetPerRound {
		t.Fatalf("average prompt -> agent.start latency %s exceeds budget %s (durations=%s)",
			average, latencyBudgetPerRound, fmt.Sprint(durations))
	}
	if maxDuration > latencySingleRoundCap {
		t.Fatalf("single-round prompt -> agent.start latency %s exceeds cap %s (durations=%s)",
			maxDuration, latencySingleRoundCap, fmt.Sprint(durations))
	}
}
