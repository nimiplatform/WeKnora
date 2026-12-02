// Package nimihost exchanges WeKnora business work with its supervised parent.
package nimihost

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
	"sync/atomic"
	"unicode/utf8"
)

type response struct {
	Delta  *string         `json:"delta"`
	ID     uint64          `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  string          `json:"error"`
}

type pendingCall struct {
	frames chan response
	done   chan struct{}
}

type peer struct {
	out      *json.Encoder
	writeMu  sync.Mutex
	pending  sync.Map
	sequence atomic.Uint64
	done     chan struct{}
}

var parent *peer

// Start reserves stdout for UTF-8 messages before the server configures logging.
func Start() error {
	if !Enabled {
		return errors.New("Nimi worker unavailable in this build")
	}
	wire := os.Stdout
	os.Stdout = os.Stderr
	parent = &peer{out: json.NewEncoder(wire), done: make(chan struct{})}
	go parent.read(os.Stdin)
	return nil
}

func (p *peer) read(input io.Reader) {
	defer close(p.done)
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 64<<10), 64<<20)
	for scanner.Scan() {
		var reply response
		if !utf8.Valid(scanner.Bytes()) || json.Unmarshal(scanner.Bytes(), &reply) != nil || reply.ID == 0 {
			break
		}
		if ch, ok := p.pending.Load(reply.ID); ok {
			select {
			case ch.(pendingCall).frames <- reply:
			case <-ch.(pendingCall).done:
			}
		}
	}
}

func (p *peer) write(v any) error {
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	return p.out.Encode(v)
}

func Ready(port int) error { return parent.write(map[string]any{"event": "ready", "port": port}) }

func Call(ctx context.Context, operation string, input, output any) error {
	return CallStream(ctx, operation, input, output, nil)
}

func CallStream(ctx context.Context, operation string, input, output any, delta func(string)) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	p := parent
	if p == nil {
		return errors.New("WeKnora requires a supervised Nimi session")
	}
	id := p.sequence.Add(1)
	ch := make(chan response, 8)
	done := make(chan struct{})
	defer close(done)
	p.pending.Store(id, pendingCall{ch, done})
	defer p.pending.Delete(id)
	if err := p.write(map[string]any{"id": id, "operation": operation, "input": input}); err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			_ = p.write(map[string]any{"cancel": id})
			return ctx.Err()
		case <-p.done:
			return errors.New("WeKnora lost its Nimi host")
		case r := <-ch:
			if err := ctx.Err(); err != nil {
				return err
			}
			if r.Error != "" {
				return fmt.Errorf("Nimi %s: %s", operation, r.Error)
			}
			if r.Delta != nil {
				if delta != nil {
					delta(*r.Delta)
				}
				continue
			}
			return json.Unmarshal(r.Result, output)
		}
	}
}

func Disconnected() <-chan struct{} {
	if parent == nil {
		return nil
	}
	return parent.done
}
