import { DatabaseSync } from 'node:sqlite'
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main'
import {
  createNimiLocalAppRuntimeScenarioJobClient,
  type NimiLocalAppTextTurnInput,
} from '@nimiplatform/sdk/app'
import { extractNimiRuntimeSpeechTranscriptionOutput } from '@nimiplatform/sdk/features/generation'
import { observeNimiRuntimeScenarioJob } from '@nimiplatform/sdk/runtime'
import { ScenarioType } from '@nimiplatform/sdk/runtime/generated'

const AI_SLOT_BY_CAPABILITY = {
  'text.generate': 'main',
  'text.embed': 'embed',
  'text.rerank': 'rerank',
  'audio.transcribe': 'transcribe',
} as const

type Services = NimiElectronAppBusinessServices
type TextMessage = NimiLocalAppTextTurnInput['messages'][number]
type Tool = NonNullable<NimiLocalAppTextTurnInput['tools']>[number]
type Part = NonNullable<TextMessage['parts']>[number]
type Item = NonNullable<TextMessage['turnItems']>[number]
type Dict = Record<string, unknown>

// These operations act on WeKnora documents, citations and wiki pages. A model
// response never authorizes arbitrary host commands or control of a signed-in browser.
const knowledgeTools = new Set([
  'search_knowledge',
  'list_documents',
  'read_document',
  'query_knowledge_graph',
  'search_memory',
  'search_conversations',
  'read_file',
  'read_artifact',
  'wiki_search',
  'wiki_read_page',
  'wiki_write_page',
  'wiki_replace_text',
  'wiki_rename_page',
  'wiki_delete_page',
  'wiki_read_issue',
  'wiki_flag_issue',
  'wiki_update_issue',
  'thinking',
  'todo_write',
  'ask_user',
])

function object(value: unknown): Dict {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid knowledge request')
  return value as Dict
}
function string(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid text in knowledge request')
  return value
}

function sourceImage(value: string) {
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match) throw new Error('Expected an uploaded image')
  return {
    body: Buffer.from(match[2], 'base64'),
    mimeType: match[1] as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
  }
}
async function uploadImages(services: Services, values: unknown, signal: AbortSignal) {
  if (!Array.isArray(values) || !values.length || values.length > 40) throw new Error('Invalid image batch')
  const ids: string[] = []
  for (const value of values) {
    signal.throwIfAborted()
    const artifact = await services.ai.artifacts.uploadStream({ ...sourceImage(string(value)), signal })
    signal.throwIfAborted()
    ids.push(artifact.artifactId)
  }
  return ids
}
function textOutput(result: Awaited<ReturnType<Services['ai']['scenario']['execute']>>) {
  if (result.output.type !== 'text-generate') throw new Error('Nimi returned an unexpected text result')
  return result.output
}

async function message(
  services: Services,
  raw: unknown,
  signal: AbortSignal,
  callNames: Map<string, string>,
): Promise<TextMessage> {
  const row = object(raw)
  const text = string(row.content)
  if (row.role === 'tool')
    return {
      role: 'assistant',
      text: '',
      turnItems: [
        {
          type: 'tool-result',
          toolResult: {
            toolCallId: string(row.tool_call_id),
            toolName: string(row.name || callNames.get(string(row.tool_call_id))),
            result: text,
            isError: false,
          },
        },
      ],
    }
  if (row.role !== 'user' && row.role !== 'system' && row.role !== 'assistant')
    throw new Error('Invalid role')
  const stored = row.reasoning_metadata && object(row.reasoning_metadata).nimiTurnItems
  if (row.role === 'assistant') {
    const items: Item[] = Array.isArray(stored) ? (stored as Item[]) : []
    if (!items.length && Array.isArray(row.tool_calls)) {
      if (text) items.push({ type: 'output', output: { type: 'text', text } })
      for (const raw of row.tool_calls) {
        const t = object(raw),
          fn = object(t.function)
        items.push({
          type: 'output',
          output: {
            type: 'tool-call',
            toolCall: {
              id: string(t.id),
              name: string(fn.name),
              arguments: JSON.parse(string(fn.arguments)),
            },
          },
        })
      }
    }
    for (const item of items)
      if (item.type === 'output' && item.output.type === 'tool-call')
        callNames.set(item.output.toolCall.id, item.output.toolCall.name)
    if (items.length) return { role: row.role, text: '', turnItems: items }
  }
  const parts: Part[] = []
  if (Array.isArray(row.multi_content))
    for (const rawPart of row.multi_content) {
      const part = object(rawPart)
      if (part.type === 'text') parts.push({ type: 'text', text: string(part.text) })
      else if (part.type === 'image_url') {
        const url = string(object(part.image_url).url)
        if (url.startsWith('data:')) {
          const image = sourceImage(url)
          const result = await services.ai.artifacts.uploadStream({ ...image, signal })
          signal.throwIfAborted()
          parts.push({ type: 'artifact-ref', artifactId: result.artifactId, mediaType: image.mimeType })
        } else parts.push({ type: 'image-url', url })
      } else throw new Error('Unsupported knowledge message part')
    }
  return { role: row.role, text, ...(parts.length ? { parts } : {}) }
}

export class KnowledgeAI {
  private db: DatabaseSync
  constructor(
    private services: Services,
    registryFile: string,
  ) {
    this.db = new DatabaseSync(registryFile)
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS spaces (model TEXT PRIMARY KEY, space TEXT NOT NULL, width INTEGER NOT NULL)',
    )
  }
  close() {
    this.db.close()
  }
  async request(
    operation: string,
    payload: unknown,
    signal: AbortSignal,
    emit: (delta: string) => void,
  ): Promise<unknown> {
    signal.throwIfAborted()
    const data = object(payload)
    const ai = this.services.ai
    if (operation === 'knowledge.config' || operation === 'knowledge.retrievalBinding') {
      const rootConfig = await this.services.aiConfig.get()
      signal.throwIfAborted()
      const byCapability = new Map<string, (typeof rootConfig.effectiveSelections)[number]>()
      for (const selection of rootConfig.effectiveSelections ?? []) {
        byCapability.set(selection.capabilityContract, selection)
      }
      for (const [capability, slotId] of Object.entries(AI_SLOT_BY_CAPABILITY)) {
        if (byCapability.get(capability)?.state === 'ready') continue
        try {
          const slotConfig = await this.services.aiConfig.get({ slotId })
          signal.throwIfAborted()
          const match = slotConfig.effectiveSelections?.find((s) => s.capabilityContract === capability)
          if (match && (!byCapability.has(capability) || match.state === 'ready')) {
            byCapability.set(capability, match)
          }
        } catch {
          // Slot record may not exist yet; keep root snapshot status.
        }
      }
      const slots = Object.fromEntries(
        [...byCapability.values()].map((selection) => {
          const item = selection.resource
          const features =
            item?.oneofKind === 'cloud'
              ? item.cloud.target.supportedFeatures
              : item?.oneofKind === 'external'
                ? item.external.target.supportedFeatures
                : item?.oneofKind === 'local'
                  ? item.local.configuredFeatures
                  : []
          return [
            selection.capabilityContract,
            { ready: selection.state === 'ready', images: features.includes('input.image') },
          ]
        }),
      )
      if (operation === 'knowledge.config') return slots
      const slot = string(data.slot)
      if (slot !== 'text.embed' && slot !== 'text.rerank') throw new Error('Invalid retrieval capability')
      const binding =
        slot === 'text.embed'
          ? this.db.prepare('SELECT width FROM spaces WHERE model=?').get(string(data.modelId))
          : undefined
      return { images: slots[slot]?.images ?? false, width: binding?.width ?? 0 }
    }
    if (operation === 'knowledge.embed') {
      const purpose = data.purpose
      if (purpose !== 'retrieval-document' && purpose !== 'retrieval-query')
        throw new Error('Invalid search purpose')
      const model = string(data.modelId)
      const dims =
        typeof data.dimensions === 'number' && data.dimensions > 0 ? { dimensions: data.dimensions } : {}
      const inputs = data.images
        ? { imageArtifactIds: await uploadImages(this.services, data.images, signal) }
        : { inputs: (data.texts as unknown[]).map(string) }
      const result = await ai.scenario.execute(
        { type: 'text-embed', ...inputs, purpose, ...dims },
        { signal, selection: { slotId: AI_SLOT_BY_CAPABILITY['text.embed'] } },
      )
      signal.throwIfAborted()
      if (result.output.type !== 'text-embed') throw new Error('Nimi returned an unexpected vector result')
      const { vectors, spaceId } = result.output
      const width = vectors[0].length
      this.db
        .prepare('INSERT OR IGNORE INTO spaces (model,space,width) VALUES (?,?,?)')
        .run(model, spaceId, width)
      const binding = this.db.prepare('SELECT space,width FROM spaces WHERE model=?').get(model)
      if (binding?.space !== spaceId || binding.width !== width)
        throw new Error(
          'The embedding space has changed. Restore the model used for this index before searching or importing.',
        )
      return vectors
    }
    if (operation === 'knowledge.rank') {
      const candidates = data.images
        ? { imageArtifactIds: await uploadImages(this.services, data.images, signal) }
        : { documents: (data.documents as unknown[]).map(string) }
      const result = await ai.scenario.execute(
        { type: 'text-rerank', query: string(data.query), ...candidates },
        { signal, selection: { slotId: AI_SLOT_BY_CAPABILITY['text.rerank'] } },
      )
      signal.throwIfAborted()
      if (result.output.type !== 'text-rerank') throw new Error('Nimi returned an unexpected rank result')
      return result.output.results.map((row) => ({ index: row.index, relevance_score: row.relevanceScore }))
    }
    if (operation === 'knowledge.transcribe') {
      const bytes = Buffer.from(string(data.audio), 'base64')
      let mime = string(data.mimeType)
      if (['audio/x-wav', 'audio/wave', 'audio/vnd.wave'].includes(mime)) mime = 'audio/wav'
      if (mime !== 'audio/wav' && mime !== 'audio/mpeg' && mime !== 'audio/flac') {
        throw new Error(`Unsupported audio format for Nimi transcription: ${mime}`)
      }
      // Preserve the uploaded original. Speech models receive a mono PCM copy
      // for supported audio types, prepared by the public Runtime artifact API.
      const uploaded = await ai.artifacts.uploadStream({ body: bytes, mimeType: mime, signal })
      signal.throwIfAborted()
      let prepared = await ai.artifacts.upload({
        source: { kind: 'artifact', artifactId: uploaded.artifactId },
        mimeType: 'audio/wav',
        audioPreparation: { profile: 'canonical-pcm-v1' },
      })
      signal.throwIfAborted()
      if (!prepared.audioInfo) throw new Error('Missing audio information after preparation')
      if (prepared.audioInfo.sampleRateHz !== 24000 || prepared.audioInfo.channels !== 1) {
        prepared = await ai.artifacts.upload({
          source: { kind: 'artifact', artifactId: prepared.artifactId },
          mimeType: 'audio/wav',
          audioPreparation: {
            profile: 'canonical-pcm-v1',
            targetSampleRateHz: 24000,
            ...(prepared.audioInfo.channels === 2 ? { channelMode: 'STEREO_TO_MONO' as const } : {}),
          },
        })
      }
      signal.throwIfAborted()
      const job = await ai.scenarioJobs.submit(
        {
          type: 'speech-transcribe',
          mimeType: 'audio/wav',
          language: string(data.language),
          prompt: '',
          responseFormat: '',
          inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: prepared.artifactId } }],
        },
        { selection: { slotId: AI_SLOT_BY_CAPABILITY['audio.transcribe'] } },
      )
      const result = await observeNimiRuntimeScenarioJob({
        ai: createNimiLocalAppRuntimeScenarioJobClient(ai, {
          slotId: AI_SLOT_BY_CAPABILITY['audio.transcribe'],
        }),
        jobId: job.job.jobId,
        scenarioType: ScenarioType.SPEECH_TRANSCRIBE,
        signal,
        cancelSignal: signal,
        abortReason: 'WeKnora transcription canceled',
      })
      signal.throwIfAborted()
      const out = extractNimiRuntimeSpeechTranscriptionOutput(result.output)
      return {
        text: out.text,
        segments: out.transcription?.words?.map((w) => ({
          text: w.text,
          start: w.startSeconds,
          end: w.endSeconds,
        })),
      }
    }
    if (operation === 'knowledge.readImages') {
      if (!Array.isArray(data.images)) throw new Error('Invalid document images')
      const parts: Part[] = [{ type: 'text', text: string(data.prompt) }]
      for (const raw of data.images) {
        const bytes = Buffer.from(string(raw), 'base64')
        const mimeType =
          bytes[0] === 0xff
            ? 'image/jpeg'
            : bytes[0] === 0x89
              ? 'image/png'
              : bytes.subarray(0, 4).toString() === 'RIFF'
                ? 'image/webp'
                : bytes.subarray(0, 3).toString() === 'GIF'
                  ? 'image/gif'
                  : null
        if (!mimeType) throw new Error('Unknown image format')
        const image = await ai.artifacts.uploadStream({ body: bytes, mimeType, signal })
        signal.throwIfAborted()
        parts.push({ type: 'artifact-ref', artifactId: image.artifactId, mediaType: mimeType })
      }
      const opts = data.options && object(data.options)
      const reasoning =
        opts && object(opts).Thinking === false ? { reasoning: { activation: 'disabled' as const } } : {}
      const output = textOutput(
        await ai.scenario.execute(
          { type: 'text-generate', messages: [{ role: 'user', text: '', parts }], ...reasoning },
          { signal, selection: { slotId: AI_SLOT_BY_CAPABILITY['text.generate'] } },
        ),
      )
      if (output.finishReason === 'length') throw new Error('Image transcription was truncated')
      return output.items.flatMap((i) => (i.type === 'text' ? [i.text] : [])).join('')
    }
    if (
      (operation !== 'knowledge.answer' && operation !== 'knowledge.streamAnswer') ||
      !Array.isArray(data.messages)
    )
      throw new Error('Unknown WeKnora knowledge operation')
    const messages: TextMessage[] = []
    const callNames = new Map<string, string>()
    for (const raw of data.messages) messages.push(await message(this.services, raw, signal, callNames))
    const opts = object(data.options ?? {})
    const tools: Tool[] = []
    if (Array.isArray(opts.tools))
      for (const raw of opts.tools) {
        const fn = object(object(raw).function)
        const name = string(fn.name)
        if (!knowledgeTools.has(name)) continue
        tools.push({
          type: 'function',
          name,
          description: string(fn.description),
          inputSchema: object(fn.parameters) as Tool['inputSchema'],
        })
      }
    if (tools.length > 64)
      throw new Error('This turn exceeds the 64-tool limit. Select fewer tools for this agent.')
    const choice = opts.tool_choice
    if (
      choice &&
      choice !== 'auto' &&
      choice !== 'none' &&
      (choice === 'required' ? !tools.length : !tools.some((t) => t.name === choice))
    )
      throw new Error('The requested tool is unavailable in this knowledge workspace.')
    const budget = Number(opts.max_completion_tokens) || Number(opts.max_tokens)
    const format = opts.format && object(opts.format)
    const spec: NimiLocalAppTextTurnInput = {
      messages,
      ...(tools.length ? { tools } : {}),
      ...(choice
        ? {
            toolChoice:
              choice === 'none' || choice === 'required' || choice === 'auto'
                ? choice
                : { type: 'tool', name: string(choice) },
          }
        : {}),
      ...(budget > 0 ? { maxTokens: budget } : {}),
      ...(opts.temperature || opts.isolated ? { temperature: Number(opts.temperature) || 0 } : {}),
      ...(opts.top_p ? { topP: Number(opts.top_p) } : {}),
      ...(opts.seed ? { seed: Number(opts.seed) } : {}),
      ...(opts.frequency_penalty ? { frequencyPenalty: Number(opts.frequency_penalty) } : {}),
      ...(opts.presence_penalty ? { presencePenalty: Number(opts.presence_penalty) } : {}),
      ...(format
        ? { responseFormat: { type: 'json-schema', schema: object(format) as Tool['inputSchema'] } }
        : {}),
    }
    const output =
      operation === 'knowledge.streamAnswer'
        ? await this.stream(
            { ...spec, selection: { slotId: AI_SLOT_BY_CAPABILITY['text.generate'] } },
            signal,
            emit,
          )
        : textOutput(
            await ai.scenario.execute(
              { type: 'text-generate', ...spec },
              { signal, selection: { slotId: AI_SLOT_BY_CAPABILITY['text.generate'] } },
            ),
          )
    signal.throwIfAborted()
    return {
      content: output.items.flatMap((i) => (i.type === 'text' ? [i.text] : [])).join(''),
      reasoning_metadata: { nimiTurnItems: output.items.map((output) => ({ type: 'output', output })) },
      tool_calls: output.items.flatMap((i) =>
        i.type === 'tool-call'
          ? [
              {
                id: i.toolCall.id,
                type: 'function',
                function: { name: i.toolCall.name, arguments: JSON.stringify(i.toolCall.arguments) },
              },
            ]
          : [],
      ),
      finish_reason: output.finishReason === 'tool-calls' ? 'tool_calls' : output.finishReason,
      ...(output.usage
        ? {
            usage: {
              prompt_tokens: output.usage.promptTokens,
              completion_tokens: output.usage.completionTokens,
              total_tokens: output.usage.totalTokens,
            },
          }
        : {}),
    }
  }
  private async stream(
    spec: NimiLocalAppTextTurnInput,
    signal: AbortSignal,
    emit: (delta: string) => void,
  ) {
    const items = new Map<number, Extract<Item, { type: 'output' }>['output']>()
    const events = await this.services.ai.text.streamTurn(spec)
    const cancel = () => {
      void events.cancel().catch(() => undefined)
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      for await (const e of events) {
        signal.throwIfAborted()
        if (e.type === 'failed') throw new Error(e.reasonCode + ' · ' + e.actionHint)
        if (e.type === 'completed')
          return {
            items: [...items.entries()].sort(([a], [b]) => a - b).map(([, v]) => v),
            finishReason: e.finishReason,
            usage: e.usage,
          }
        const previous = items.get(e.itemIndex)
        if (e.type === 'delta') {
          items.set(e.itemIndex, {
            type: 'text',
            text: (previous?.type === 'text' ? previous.text : '') + e.text,
          })
          emit(e.text)
        } else if (e.type === 'tool-call')
          items.set(e.itemIndex, { type: 'tool-call', toolCall: e.toolCall })
        else if (e.type === 'reasoning-continuity')
          items.set(e.itemIndex, { type: 'reasoning-continuity', carrier: e.carrier })
        else
          items.set(e.itemIndex, {
            type: 'reasoning-summary',
            text: (previous?.type === 'reasoning-summary' ? previous.text : '') + e.text,
          })
      }
      throw new Error('The model stream ended before its terminal response.')
    } finally {
      signal.removeEventListener('abort', cancel)
      await events.cancel()
    }
  }
}
