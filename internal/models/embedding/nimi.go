package embedding

import (
	"context"
	"errors"
	"github.com/Tencent/WeKnora/internal/nimihost"
	"github.com/Tencent/WeKnora/internal/types"
	"sync/atomic"
)

type nimiEmbedder struct {
	nimihost.Model
	dimensions atomic.Int32
	images     bool
	EmbedderPooler
}

func (m *nimiEmbedder) GetDimensions() int  { return int(m.dimensions.Load()) }
func (m *nimiEmbedder) AcceptsImages() bool { return m.images }
func (m *nimiEmbedder) ImageLimits() ImageLimits {
	return ImageLimits{MaxBytes: 5_000_000, MIMETypes: []string{"image/png", "image/jpeg"}}
}
func (m *nimiEmbedder) Embed(ctx context.Context, text string) ([]float32, error) {
	vectors, err := m.BatchEmbed(ctx, []string{text})
	if err != nil {
		return nil, err
	}
	return vectors[0], nil
}
func (m *nimiEmbedder) BatchEmbed(ctx context.Context, texts []string) ([][]float32, error) {
	return m.embed(ctx, texts, nil)
}
func (m *nimiEmbedder) BatchEmbedImages(ctx context.Context, images []Image) ([][]float32, error) {
	return m.embed(ctx, nil, images)
}
func (m *nimiEmbedder) embed(ctx context.Context, texts []string, images []Image) ([][]float32, error) {
	purpose := "retrieval-document"
	if types.IsEmbedQuery(ctx) {
		purpose = "retrieval-query"
	}
	var out [][]float32
	for start := 0; start < len(texts)+len(images); {
		input := map[string]any{"purpose": purpose, "modelId": m.ID, "dimensions": 0}
		count := min(16, len(texts)-start)
		if len(images) > 0 {
			count = 1
			input["images"] = []string{images[start].DataURI()}
		} else {
			input["texts"] = texts[start : start+count]
		}
		var batch [][]float32
		if err := nimihost.Call(ctx, "knowledge.embed", input, &batch); err != nil {
			return nil, err
		}
		if len(batch) != count {
			return nil, errors.New("incomplete Nimi embedding batch")
		}
		m.dimensions.Store(int32(len(batch[0])))
		out = append(out, batch...)
		start += count
	}
	return out, nil
}

func NewNimi(ctx context.Context, modelID string, pooler EmbedderPooler) (Embedder, error) {
	m := &nimiEmbedder{Model: nimihost.Model{ID: modelID, Slot: "text.embed"}, EmbedderPooler: pooler}
	binding, err := m.RetrievalBinding(ctx)
	if err != nil {
		return nil, err
	}
	m.images = binding.Images
	m.dimensions.Store(int32(binding.Width))
	return m, nil
}
