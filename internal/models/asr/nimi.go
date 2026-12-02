package asr

import (
	"context"
	"github.com/Tencent/WeKnora/internal/nimihost"
	"net/http"
)

type nimiTranscriber struct{ nimihost.Model }

func (m nimiTranscriber) Transcribe(ctx context.Context, audio []byte, fileName string) (*TranscriptionResult, error) {
	var result TranscriptionResult
	err := nimihost.Call(ctx, "knowledge.transcribe", map[string]any{"audio": audio, "mimeType": http.DetectContentType(audio), "fileName": fileName, "language": languageFrom(ctx)}, &result)
	return &result, err
}
