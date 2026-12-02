package nimihost

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"testing"
	"time"
)

func TestKnowledgeWorkerStreamsUnicodeAndCancelsOnlyItsOwnRequest(t *testing.T) {
	in, hostReply := io.Pipe()
	hostRead, out := io.Pipe()
	p := &peer{out: json.NewEncoder(out), done: make(chan struct{})}
	previous := parent
	parent = p
	t.Cleanup(func() { _ = hostReply.Close(); _ = hostRead.Close(); _ = out.Close(); parent = previous })
	go p.read(in)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	requests := json.NewDecoder(hostRead)
	encoder := json.NewEncoder(hostReply)
	var request struct {
		ID        uint64
		Operation string
		Input     string
	}
	var answer string
	deltas := make(chan string, 1)
	complete := make(chan error, 1)
	go func() {
		complete <- CallStream(ctx, "knowledge.streamAnswer", "如何还书？", &answer, func(s string) { deltas <- s })
	}()
	if err := requests.Decode(&request); err != nil || request.Input != "如何还书？" {
		t.Fatalf("request=%v err=%v", request, err)
	}
	first := request.ID
	text := "每周五"
	if err := encoder.Encode(response{ID: first, Delta: &text}); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-deltas:
		if got != text {
			t.Fatal(got)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	canceled, stop := context.WithCancel(ctx)
	defer stop()
	second := make(chan error, 1)
	go func() { var other string; second <- Call(canceled, "knowledge.answer", "取消此问", &other) }()
	if err := requests.Decode(&request); err != nil || request.ID == first {
		t.Fatalf("second request=%v err=%v", request, err)
	}
	stop()
	var closed struct{ Cancel uint64 }
	if err := requests.Decode(&closed); err != nil || closed.Cancel != request.ID {
		t.Fatalf("cancel=%v err=%v", closed, err)
	}
	if err := <-second; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel error: %v", err)
	}
	if err := encoder.Encode(response{ID: request.ID, Result: json.RawMessage(`"过期答案"`)}); err != nil {
		t.Fatal(err)
	}
	if err := encoder.Encode(response{ID: first, Result: json.RawMessage(`"一楼青竹服务台"`)}); err != nil {
		t.Fatal(err)
	}
	if err := <-complete; err != nil || answer != "一楼青竹服务台" {
		t.Fatalf("answer=%q err=%v", answer, err)
	}
}
