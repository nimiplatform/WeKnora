package nimihost

import "context"

type Model struct{ ID, Slot string }

func (m Model) GetModelID() string   { return m.ID }
func (m Model) GetModelName() string { return m.Slot }

type RetrievalBinding struct {
	Images bool
	Width  int
}

func (m Model) RetrievalBinding(ctx context.Context) (RetrievalBinding, error) {
	var result RetrievalBinding
	err := Call(ctx, "knowledge.retrievalBinding", map[string]string{"slot": m.Slot, "modelId": m.ID}, &result)
	return result, err
}
