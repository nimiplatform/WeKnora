import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { KnowledgeAI } from '../../dist-electron/knowledge-ai.js'

test('index and query share a durable embedding space across host restarts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'weknora-space-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const calls = []
  let spaceId = 'space-a'
  const services = {
    ai: {
      scenario: {
        execute: async (spec) => {
          calls.push(spec)
          return { output: { type: 'text-embed', spaceId, vectors: [[0.25, 0.75]] } }
        },
      },
    },
  }
  const file = join(root, 'workspace.sqlite')
  let host = new KnowledgeAI(services, file)
  const signal = new AbortController().signal
  const input = {
    modelId: 'kb-embedding',
    texts: ['青竹服务台'],
    dimensions: 0,
    purpose: 'retrieval-document',
  }
  try {
    assert.deepEqual(await host.request('knowledge.embed', input, signal), [[0.25, 0.75]])
    host.close()
    host = new KnowledgeAI(services, file)
    assert.deepEqual(
      await host.request('knowledge.embed', { ...input, purpose: 'retrieval-query' }, signal),
      [[0.25, 0.75]],
    )
    spaceId = 'space-b'
    await assert.rejects(host.request('knowledge.embed', input, signal), /embedding space has changed/)
    assert.deepEqual(
      calls.map((x) => x.purpose),
      ['retrieval-document', 'retrieval-query', 'retrieval-document'],
    )
  } finally {
    host.close()
  }
})

test('WeKnora tool replies retain their association through the public transcript contract', async (t) => {
  const { validateNimiLocalAppTextInput } = await import('@nimiplatform/sdk/app')
  const host = new KnowledgeAI(
    {
      ai: {
        scenario: {
          execute: async ({ type, ...input }) => {
            assert.equal(type, 'text-generate')
            const valid = validateNimiLocalAppTextInput(input)
            assert.equal(valid.messages.at(-1).turnItems[0].toolResult.toolCallId, 'read-1')
            return {
              output: {
                type: 'text-generate',
                items: [{ type: 'text', text: '松果阅览室' }],
                finishReason: 'stop',
              },
            }
          },
        },
      },
    },
    ':memory:',
  )
  t.after(() => host.close())
  const out = await host.request(
    'knowledge.answer',
    {
      messages: [
        { role: 'user', content: '读书会在哪里举行？' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'read-1', function: { name: 'search_knowledge', arguments: '{"query":"读书会"}' } },
          ],
        },
        { role: 'tool', content: '在松果阅览室举行。', tool_call_id: 'read-1' },
      ],
      options: {},
    },
    new AbortController().signal,
    () => {},
  )
  assert.equal(out.content, '松果阅览室')
})

test('external retrieval models expose the image support of their selected target', async (t) => {
  const selection = (capabilityContract, supportedFeatures) => ({
    capabilityContract,
    state: 'ready',
    resource: { oneofKind: 'external', external: { target: { supportedFeatures } } },
  })
  const host = new KnowledgeAI({
    aiConfig: { get: async () => ({
      effectiveSelections: [selection('text.embed', ['input.image']), selection('text.rerank', [])],
    }) },
  }, ':memory:')
  t.after(() => host.close())
  const signal = new AbortController().signal
  const binding = (slot) => host.request('knowledge.retrievalBinding', { slot, modelId: 'library' }, signal)
  assert.deepEqual(await binding('text.embed'), { images: true, width: 0 })
  assert.deepEqual(await binding('text.rerank'), { images: false, width: 0 })
})

test('a workspace default cannot grant image search to an unconfigured embedding slot', async (t) => {
  const reads = []
  const host = new KnowledgeAI({
    aiConfig: { get: async ({ slotId }) => {
      reads.push(slotId)
      return { effectiveSelections: [
        { capabilityContract: 'text.generate', state: 'ready',
          resource: { oneofKind: 'local', local: { configuredFeatures: ['input.image'] } } },
        { capabilityContract: 'text.embed', state: 'unconfigured' },
      ] }
    } },
  }, ':memory:')
  t.after(() => host.close())
  const signal = new AbortController().signal
  const status = await host.request('knowledge.config', {}, signal)
  assert.deepEqual(status['text.generate'], { ready: true, images: true })
  assert.deepEqual(status['text.embed'], { ready: false, images: false })
  assert.deepEqual(reads.sort(), ['embed', 'main', 'rerank', 'transcribe'])
  reads.length = 0
  assert.deepEqual(await host.request('knowledge.retrievalBinding', { slot: 'text.embed', modelId: 'kb' }, signal),
    { images: false, width: 0 })
  assert.deepEqual(reads, ['embed'])
})

test('model changes refresh all four capabilities independently without running a task', async (t) => {
  const contracts = { main: 'text.generate', embed: 'text.embed', rerank: 'text.rerank', transcribe: 'audio.transcribe' }
  const active = new Set(['main', 'transcribe'])
  const host = new KnowledgeAI({
    aiConfig: { get: async ({ slotId }) => ({
      effectiveSelections: [{
        capabilityContract: contracts[slotId],
        state: active.has(slotId) ? 'ready' : 'blocked',
        resource: { oneofKind: 'local', local: { configuredFeatures: slotId === 'main' ? [] : ['input.image'] } },
      }],
    }) },
  }, ':memory:')
  t.after(() => host.close())
  const read = () => host.request('knowledge.config', {}, new AbortController().signal)
  const initial = await read()
  assert.deepEqual(initial['text.generate'], { ready: true, images: false })
  assert.equal(initial['audio.transcribe'].ready, true)
  assert.deepEqual(initial['text.embed'], { ready: false, images: false })
  active.clear()
  active.add('embed')
  active.add('rerank')
  const changed = await read()
  assert.deepEqual(changed['text.generate'], { ready: false, images: false })
  assert.equal(changed['audio.transcribe'].ready, false)
  assert.equal(changed['text.rerank'].ready, true)
  assert.deepEqual(changed['text.embed'], { ready: true, images: true })
})

test('embedding and text generation pass the selected slots', async (t) => {
  const selections = []
  const host = new KnowledgeAI(
    {
      ai: {
        scenario: {
          execute: async (spec, options) => {
            selections.push({ type: spec.type, slotId: options?.selection?.slotId })
            if (spec.type === 'text-embed') {
              return { output: { type: 'text-embed', spaceId: 'slot-space', vectors: [[0.5, 0.5]] } }
            }
            return {
              output: {
                type: 'text-generate',
                items: [{ type: 'text', text: 'ok' }],
                finishReason: 'stop',
              },
            }
          },
        },
      },
    },
    ':memory:',
  )
  t.after(() => host.close())
  const signal = new AbortController().signal
  await host.request(
    'knowledge.embed',
    { modelId: 'slot-kb', texts: ['hello'], dimensions: 0, purpose: 'retrieval-query' },
    signal,
    () => {},
  )
  await host.request(
    'knowledge.answer',
    { messages: [{ role: 'user', content: 'hi' }], options: {} },
    signal,
    () => {},
  )
  assert.deepEqual(selections, [
    { type: 'text-embed', slotId: 'embed' },
    { type: 'text-generate', slotId: 'main' },
  ])
})

function makeLocalSpeechJob(jobId, status, extra = {}) {
  return {
    jobId,
    scenarioType: 'speech-transcribe',
    status,
    submissionOutcome: 'accepted',
    stopOutcome: 'unspecified',
    reasonCode: '',
    reasonDetail: '',
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
    artifacts: [],
    traceId: 'trace-asr',
    progressPercent: status === 'completed' ? 100 : 50,
    progressCurrentStep: 1,
    progressTotalSteps: 1,
    ...extra,
  }
}

function emptySubscription() {
  return {
    async *[Symbol.asyncIterator]() {},
    async cancel() {},
  }
}

test('knowledge.transcribe runs real start -> prepare -> resample -> submit -> observe -> complete lifecycle', async (t) => {
  const wavHeader = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.alloc(4, 0),
    Buffer.from('WAVEfmt '),
    Buffer.alloc(32, 0),
  ])
  const steps = []
  let getCalls = 0
  const transcriptText = '核对原始段落引用'
  const host = new KnowledgeAI(
    {
      ai: {
        artifacts: {
          uploadStream: async ({ mimeType, body, signal }) => {
            assert.equal(mimeType, 'audio/wav')
            assert.equal(Buffer.isBuffer(body), true)
            assert.equal(signal.aborted, false)
            steps.push('uploadStream')
            return { artifactId: 'art-raw-1' }
          },
          upload: async (req) => {
            steps.push({ upload: req })
            if (req.source.artifactId === 'art-raw-1') {
              return { artifactId: 'art-pcm-1', audioInfo: { sampleRateHz: 16000, channels: 2 } }
            }
            assert.equal(req.audioPreparation.targetSampleRateHz, 24000)
            assert.equal(req.audioPreparation.channelMode, 'STEREO_TO_MONO')
            return { artifactId: 'art-24k-mono', audioInfo: { sampleRateHz: 24000, channels: 1 } }
          },
        },
        scenarioJobs: {
          submit: async (spec, options) => {
            steps.push({ submit: spec, slotId: options?.selection?.slotId })
            assert.equal(spec.type, 'speech-transcribe')
            assert.equal(spec.language, 'zh')
            assert.equal(spec.inputs[0].ref.artifactId, 'art-24k-mono')
            assert.equal(options?.selection?.slotId, 'transcribe')
            return { job: makeLocalSpeechJob('job-asr-1', 'running') }
          },
          get: async (jobId) => {
            assert.equal(jobId, 'job-asr-1')
            getCalls += 1
            return {
              job: makeLocalSpeechJob(jobId, 'completed', {
                artifacts: [
                  {
                    artifactId: 'art-transcript-1',
                    artifactRole: 'primary',
                    mimeType: 'text/plain',
                    bytes: Buffer.from(transcriptText, 'utf8'),
                    sha256: '',
                    sizeBytes: Buffer.byteLength(transcriptText, 'utf8'),
                    durationMs: 0,
                    width: 0,
                    height: 0,
                    sampleRateHz: 0,
                    channels: 0,
                    seed: '',
                  },
                ],
                transcription: {
                  status: 'transcribed',
                  text: transcriptText,
                  language: 'zh',
                  words: [
                    { text: '核对', startSeconds: 0.1, endSeconds: 0.4 },
                    { text: '原始段落引用', startSeconds: 0.4, endSeconds: 1.2 },
                  ],
                },
              }),
            }
          },
          cancel: async () => {
            throw new Error('cancel should not be called on normal completion')
          },
          subscribe: async () => emptySubscription(),
        },
      },
    },
    ':memory:',
  )
  t.after(() => host.close())

  const out = await host.request(
    'knowledge.transcribe',
    {
      audio: wavHeader.toString('base64'),
      mimeType: 'audio/wave',
      language: 'zh',
    },
    new AbortController().signal,
    () => {},
  )

  assert.ok(getCalls >= 1)
  assert.equal(steps[0], 'uploadStream')
  assert.equal(out.text, '核对原始段落引用')
  assert.deepEqual(out.segments, [
    { text: '核对', start: 0.1, end: 0.4 },
    { text: '原始段落引用', start: 0.4, end: 1.2 },
  ])
})

test('knowledge.transcribe cancels the active scenario job cleanly on disconnect or abort', async (t) => {
  const wavHeader = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.alloc(4, 0),
    Buffer.from('WAVEfmt '),
    Buffer.alloc(32, 0),
  ])
  const canceled = []
  let releaseGet
  const getStarted = new Promise((resolve) => {
    releaseGet = resolve
  })
  const controller = new AbortController()
  const host = new KnowledgeAI(
    {
      ai: {
        artifacts: {
          uploadStream: async () => ({ artifactId: 'art-raw-abort' }),
          upload: async () => ({
            artifactId: 'art-24k-abort',
            audioInfo: { sampleRateHz: 24000, channels: 1 },
          }),
        },
        scenarioJobs: {
          submit: async () => ({ job: makeLocalSpeechJob('job-asr-abort', 'running') }),
          get: async (jobId) => {
            releaseGet()
            return { job: makeLocalSpeechJob(jobId, 'running') }
          },
          cancel: async (jobId, reason) => {
            canceled.push({ jobId, reason })
            return { job: makeLocalSpeechJob(jobId, 'canceled') }
          },
          subscribe: async () => ({
            async *[Symbol.asyncIterator]() {
              await new Promise(() => {})
            },
            async cancel() {},
          }),
        },
      },
    },
    ':memory:',
  )
  t.after(() => host.close())

  const pending = host.request(
    'knowledge.transcribe',
    {
      audio: wavHeader.toString('base64'),
      mimeType: 'audio/wav',
      language: 'en',
    },
    controller.signal,
    () => {},
  )
  await getStarted
  controller.abort(new Error('session invalidated'))

  await assert.rejects(pending)
  assert.deepEqual(canceled, [
    { jobId: 'job-asr-abort', reason: 'WeKnora transcription canceled' },
  ])
})

test('knowledge.transcribe rejects unsupported audio format and recovers cleanly on the next call', async (t) => {
  const wavHeader = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.alloc(4, 0),
    Buffer.from('WAVEfmt '),
    Buffer.alloc(32, 0),
  ])
  let attempt = 0
  const recoveredText = 'recovered transcript'
  const host = new KnowledgeAI(
    {
      ai: {
        artifacts: {
          uploadStream: async () => ({ artifactId: 'art-raw-rec' }),
          upload: async () => ({
            artifactId: 'art-24k-rec',
            audioInfo: { sampleRateHz: 24000, channels: 1 },
          }),
        },
        scenarioJobs: {
          submit: async () => {
            attempt += 1
            if (attempt === 1) throw new Error('ASR worker temporarily unavailable')
            return { job: makeLocalSpeechJob('job-asr-recovered', 'running') }
          },
          get: async (jobId) => ({
            job: makeLocalSpeechJob(jobId, 'completed', {
              artifacts: [
                {
                  artifactId: 'art-transcript-rec',
                  artifactRole: 'primary',
                  mimeType: 'text/plain',
                  bytes: Buffer.from(recoveredText, 'utf8'),
                  sha256: '',
                  sizeBytes: Buffer.byteLength(recoveredText, 'utf8'),
                  durationMs: 0,
                  width: 0,
                  height: 0,
                  sampleRateHz: 0,
                  channels: 0,
                  seed: '',
                },
              ],
              transcription: {
                status: 'transcribed',
                text: recoveredText,
                language: 'en',
                words: [],
              },
            }),
          }),
          cancel: async (jobId) => ({ job: makeLocalSpeechJob(jobId, 'canceled') }),
          subscribe: async () => emptySubscription(),
        },
      },
    },
    ':memory:',
  )
  t.after(() => host.close())

  await assert.rejects(
    host.request(
      'knowledge.transcribe',
      { audio: wavHeader.toString('base64'), mimeType: 'audio/ogg', language: 'en' },
      new AbortController().signal,
      () => {},
    ),
    /Unsupported audio format/,
  )

  await assert.rejects(
    host.request(
      'knowledge.transcribe',
      { audio: wavHeader.toString('base64'), mimeType: 'audio/wav', language: 'en' },
      new AbortController().signal,
      () => {},
    ),
    /ASR worker temporarily unavailable/,
  )

  const recovered = await host.request(
    'knowledge.transcribe',
    { audio: wavHeader.toString('base64'), mimeType: 'audio/wav', language: 'en' },
    new AbortController().signal,
    () => {},
  )
  assert.equal(recovered.text, 'recovered transcript')
})
