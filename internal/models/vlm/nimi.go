package vlm

import (
	"context"
	"github.com/Tencent/WeKnora/internal/nimihost"
)

type nimiVision struct{ nimihost.Model }

func (m nimiVision) Predict(ctx context.Context, images [][]byte, prompt string) (string, error) {
	return m.PredictWithOptions(ctx, images, prompt, nil)
}
func (m nimiVision) PredictWithOptions(ctx context.Context, images [][]byte, prompt string, options *PredictOptions) (string, error) {
	var text string
	err := nimihost.Call(ctx, "knowledge.readImages", map[string]any{"images": images, "prompt": prompt, "options": options}, &text)
	return text, err
}
