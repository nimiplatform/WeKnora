import type { ModelConfig } from '@/api/model'
import { modelSupportsType } from '../utils/modelDefaults'

export type ModelSelectorType = ModelConfig['type']

// A saved image task can reference the conversation model. Keep its ID when vision becomes unavailable.
export function managedModelForType(allModels: ModelConfig[], type: ModelSelectorType, id?: string): ModelConfig | undefined {
  const current = allModels.find(model => id ? model.id === id : model.type === type)
  if (type === 'VLLM' && current?.type === 'KnowledgeQA' && current.status === 'active' && !modelSupportsType(current, type)) {
    return { ...current, status: 'image_unsupported' }
  }
  return current
}

export function filterModelsByType(
  allModels: ModelConfig[],
  modelType: ModelSelectorType,
): ModelConfig[] {
  return allModels.filter((m) => modelSupportsType(m, modelType))
}
