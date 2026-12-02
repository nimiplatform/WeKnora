package rerank

import (
	"context"
	"github.com/Tencent/WeKnora/internal/models/imageprep"
	"github.com/Tencent/WeKnora/internal/nimihost"
)

type nimiReranker struct {
	nimihost.Model
	images bool
}

func (m nimiReranker) AcceptsImages() bool { return m.images }
func (m nimiReranker) ImageLimits() imageprep.Limits {
	return imageprep.Limits{MaxBytes: 5_000_000, MIMETypes: []string{"image/png", "image/jpeg"}}
}
func (m nimiReranker) Rerank(ctx context.Context, query string, documents []string) ([]RankResult, error) {
	var result []RankResult
	err := nimihost.Call(ctx, "knowledge.rank", map[string]any{"query": query, "documents": documents}, &result)
	return result, err
}
func (m nimiReranker) RerankImages(ctx context.Context, query string, images []Image) ([]RankResult, error) {
	uris := make([]string, len(images))
	for i, image := range images {
		uris[i] = image.DataURI()
	}
	var result []RankResult
	err := nimihost.Call(ctx, "knowledge.rank", map[string]any{"query": query, "images": uris}, &result)
	return result, err
}

func NewNimi(ctx context.Context, modelID string) (Reranker, error) {
	m := nimiReranker{Model: nimihost.Model{ID: modelID, Slot: "text.rerank"}}
	binding, err := m.RetrievalBinding(ctx)
	if err != nil {
		return nil, err
	}
	m.images = binding.Images
	return m, nil
}
