package chat

import (
	"context"

	"github.com/Tencent/WeKnora/internal/nimihost"
	"github.com/Tencent/WeKnora/internal/types"
)

type nimiChat struct{ nimihost.Model }

func (m nimiChat) Chat(ctx context.Context, messages []Message, opts *ChatOptions) (*types.ChatResponse, error) {
	return m.answer(ctx, messages, opts, nil)
}

func (m nimiChat) answer(ctx context.Context, messages []Message, opts *ChatOptions, delta func(string)) (*types.ChatResponse, error) {
	var result types.ChatResponse
	if opts != nil && opts.RuntimeNotice != "" {
		messages = append(append([]Message(nil), messages...), Message{Role: "system", Content: opts.RuntimeNotice})
	}
	op := "knowledge.answer"
	if delta != nil {
		op = "knowledge.streamAnswer"
	}
	err := nimihost.CallStream(ctx, op, map[string]any{"messages": messages, "options": opts}, &result, delta)
	if err != nil {
		return nil, err
	}
	return &result, nil
}

func (m nimiChat) ChatStream(ctx context.Context, messages []Message, opts *ChatOptions) (<-chan types.StreamResponse, error) {
	channel := make(chan types.StreamResponse, 2)
	go func() {
		defer close(channel)
		// Deliver a tool-free answer and its finish reason together. The QA
		// pipeline still streams retrieval progress and citations to the reader.
		var delta func(string)
		if opts != nil && len(opts.Tools) > 0 {
			delta = func(text string) {
				select {
				case channel <- types.StreamResponse{ResponseType: types.ResponseTypeAnswer, Content: text}:
				case <-ctx.Done():
				}
			}
		}
		answer, err := m.answer(ctx, messages, opts, delta)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			channel <- types.StreamResponse{ResponseType: types.ResponseTypeError, Content: err.Error(), Done: true}
			return
		}

		final := types.StreamResponse{
			ResponseType: types.ResponseTypeAnswer, Done: true,
			ToolCalls: answer.ToolCalls, FinishReason: answer.FinishReason,
			Usage: &answer.Usage, Data: map[string]any{"reasoning_metadata": answer.ReasoningMetadata},
		}
		if delta == nil {
			final.Content = answer.Content
		}
		channel <- final
	}()
	return channel, nil
}
