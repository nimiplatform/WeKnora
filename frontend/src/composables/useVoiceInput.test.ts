import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { createRenderer } from 'vue'
import type { VoiceClip } from '../utils/wavEncoder.ts'

import { useVoiceInput, VOICE_TAIL_MS, VOICE_WARM_MS, type VoiceInputError } from './useVoiceInput.ts'

const flush = () => new Promise(resolve => setImmediate(resolve))

class FakeTrack {
  readyState = 'live'
  stop() { this.readyState = 'ended' }
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = []
  static throwOnStart: Error | null = null
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstart: (() => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((e: { error?: unknown }) => void) | null = null
  constructor() { FakeMediaRecorder.instances.push(this) }
  start() {
    if (FakeMediaRecorder.throwOnStart) {
      const err = FakeMediaRecorder.throwOnStart
      FakeMediaRecorder.throwOnStart = null
      throw err
    }
    this.state = 'recording'
    this.onstart?.()
  }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['pcm']) })
    this.onstop?.()
  }
  emitError(err: Error) {
    this.state = 'inactive'
    this.onerror?.({ error: err })
  }
}

function setup(opts: {
  getUserMedia?: () => Promise<unknown>
  speech?: boolean
  transcribe?: (signal: AbortSignal) => Promise<string>
  toWav?: (blob: Blob) => Promise<VoiceClip>
} = {}) {
  const tracks: FakeTrack[] = []
  let opens = 0
  const getUserMedia = opts.getUserMedia ?? (async () => {
    opens++
    const track = new FakeTrack()
    tracks.push(track)
    return { getAudioTracks: () => [track], getTracks: () => [track] }
  })
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: { getUserMedia } }, configurable: true,
  })
  Object.defineProperty(globalThis, 'window', { value: { isSecureContext: true }, configurable: true })
  Object.assign(globalThis, { MediaRecorder: FakeMediaRecorder, OfflineAudioContext: class {} })
  FakeMediaRecorder.instances = []
  FakeMediaRecorder.throwOnStart = null

  const texts: string[] = []
  const errors: VoiceInputError[] = []
  const sent: Array<{ locale?: string; signal: AbortSignal }> = []
  const voice = useVoiceInput({
    target: () => ({ agentId: 'agent-1', locale: 'zh-CN' }),
    transcribe: async (_wav, target, signal) => {
      sent.push({ ...target, signal })
      return opts.transcribe ? opts.transcribe(signal) : ' 你好 '
    },
    toWav: opts.toWav ?? (async blob => ({
      wav: blob,
      speech: opts.speech ?? true,
      stats: { speech: opts.speech ?? true, noiseFloor: 0, threshold: 0, peak: 0, voicedMs: 0 },
    })),
    onText: text => texts.push(text),
    onError: error => errors.push(error),
  })
  return { voice, texts, errors, sent, tracks, opens: () => opens }
}

test('release keeps recording for the tail, then transcribes with the locale', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const { voice, texts, sent } = setup()

  await voice.start()
  assert.equal(voice.state.value, 'recording')
  t.mock.timers.tick(1000)

  voice.stop()
  assert.equal(voice.state.value, 'recording', 'still capturing the trailing syllable')
  assert.equal(FakeMediaRecorder.instances[0].state, 'recording')
  t.mock.timers.tick(VOICE_TAIL_MS)
  await flush()

  assert.deepEqual(texts, ['你好'])
  assert.equal(sent[0].locale, 'zh-CN')
  assert.equal(voice.state.value, 'idle')
})

test('the microphone stays open between presses and closes after the warm window', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const { voice, tracks, opens } = setup()

  for (let i = 0; i < 2; i++) {
    await voice.start()
    t.mock.timers.tick(800)
    voice.stop()
    t.mock.timers.tick(VOICE_TAIL_MS)
    await flush()
  }
  assert.equal(opens(), 1, 'second press reuses the warm stream')
  assert.equal(tracks[0].readyState, 'live')

  t.mock.timers.tick(VOICE_WARM_MS)
  assert.equal(tracks[0].readyState, 'ended')
})

test('releasing while the microphone is opening tells the user and sends nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  let resolveStream: (value: unknown) => void = () => {}
  const { voice, errors, sent, tracks } = setup({
    getUserMedia: () => new Promise(resolve => { resolveStream = resolve }),
  })

  const starting = voice.start()
  assert.equal(voice.state.value, 'preparing')
  voice.stop()
  const track = new FakeTrack()
  tracks.push(track)
  resolveStream({ getAudioTracks: () => [track], getTracks: () => [track] })
  await starting

  assert.deepEqual(errors, ['releasedEarly'])
  assert.equal(sent.length, 0)
  assert.equal(FakeMediaRecorder.instances.length, 0)
  assert.equal(voice.state.value, 'idle')
})

test('a silent clip is not sent, so the model cannot hallucinate text', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const { voice, sent, texts, errors } = setup({ speech: false })

  await voice.start()
  t.mock.timers.tick(2000)
  voice.stop()
  t.mock.timers.tick(VOICE_TAIL_MS)
  await flush()

  assert.equal(sent.length, 0)
  assert.deepEqual(texts, [])
  assert.deepEqual(errors, ['empty'])
  assert.equal(voice.state.value, 'idle')
})

test('a clip shorter than the minimum is dropped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const { voice, sent, texts } = setup()

  await voice.start()
  voice.cancel()
  await flush()
  assert.equal(sent.length, 0)
  assert.deepEqual(texts, [])
  assert.equal(voice.state.value, 'idle')
})

test('getUserMedia errors map to permission and device', async () => {
  for (const [name, want] of [['NotAllowedError', 'permission'], ['NotFoundError', 'device']] as const) {
    const { voice, errors } = setup({
      getUserMedia: async () => { throw Object.assign(new Error(name), { name }) },
    })
    await voice.start()
    assert.deepEqual(errors, [want])
    assert.equal(voice.state.value, 'idle')
  }
})

test.after(() => mock.timers.reset())

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function record(t: any, voice: ReturnType<typeof useVoiceInput>) {
  await voice.start()
  t.mock.timers.tick(1000)
  voice.stop()
  t.mock.timers.tick(VOICE_TAIL_MS)
  await flush()
}

for (const fail of [false, true]) {
  test(`cancel suppresses a late transcription ${fail ? 'error' : 'result'} without resetting a newer recording`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
    const pending = deferred<string>()
    const { voice, texts, errors } = setup({ transcribe: () => pending.promise })
    await record(t, voice)
    assert.equal(voice.state.value, 'transcribing')
    voice.cancel()
    assert.equal(voice.state.value, 'idle')
    await voice.start()
    assert.equal(voice.state.value, 'recording')
    if (fail) pending.reject(new Error('old request failed'))
    else pending.resolve('old chat transcript')
    await flush()
    assert.deepEqual(texts, [])
    assert.deepEqual(errors, [])
    assert.equal(voice.state.value, 'recording')
    voice.cancel()
  })
}

for (const fail of [false, true]) {
  test(`cancel during decoding suppresses a late ${fail ? 'decode error' : 'ASR request'}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
    const pending = deferred<VoiceClip>()
    const { voice, sent, texts, errors } = setup({ toWav: () => pending.promise })
    await record(t, voice)
    voice.cancel()
    if (fail) pending.reject(new Error('decode failed'))
    else pending.resolve({ wav: new Blob(['wav']), speech: true, stats: { speech: true, noiseFloor: 0, threshold: 0, peak: 1, voicedMs: 1000 } })
    await flush()
    assert.deepEqual(sent, [])
    assert.deepEqual(texts, [])
    assert.deepEqual(errors, [])
    assert.equal(voice.state.value, 'idle')
  })
}

test('unmount suppresses pending transcription and releases the microphone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const pending = deferred<string>()
  let f!: ReturnType<typeof setup>
  const renderer = createRenderer<any, any>({
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    insert() {}, remove() {}, setElementText() {}, setText() {}, patchProp() {},
    parentNode: () => null, nextSibling: () => null,
  })
  const app = renderer.createApp({ setup() { f = setup({ transcribe: () => pending.promise }); return () => null } })
  app.mount({})
  await record(t, f.voice)
  app.unmount()
  pending.resolve('unmounted transcript')
  await flush()
  assert.deepEqual(f.texts, [])
  assert.deepEqual(f.errors, [])
  assert.equal(f.tracks[0].readyState, 'ended')
  await f.voice.start()
  assert.equal(FakeMediaRecorder.instances.length, 1, 'disposed input cannot restart capture')
})

test('abort during preparing stops late microphone tracks immediately and allows clean restart', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const lateTracks: FakeTrack[] = []
  let resolveFirst!: (value: unknown) => void
  let calls = 0
  const { voice, texts, errors, sent } = setup({
    getUserMedia: () => {
      calls += 1
      if (calls === 1) {
        return new Promise((resolve) => { resolveFirst = resolve })
      }
      const nextTrack = new FakeTrack()
      lateTracks.push(nextTrack)
      return Promise.resolve({ getAudioTracks: () => [nextTrack], getTracks: () => [nextTrack] })
    },
  })

  const firstStart = voice.start()
  assert.equal(voice.state.value, 'preparing')
  voice.abort()
  assert.equal(voice.state.value, 'idle')

  const staleTrack = new FakeTrack()
  resolveFirst({ getAudioTracks: () => [staleTrack], getTracks: () => [staleTrack] })
  await firstStart
  assert.equal(staleTrack.readyState, 'ended', 'late stream from aborted capture must be released immediately')
  assert.deepEqual(errors, [])

  await record(t, voice)
  assert.deepEqual(texts, ['你好'])
  assert.equal(sent.length, 1)
  assert.equal(sent[0].signal.aborted, false)
  assert.equal(voice.state.value, 'idle')
})

test('abort during recording stops recorder, releases mic immediately without warm wait, and recovers on next start', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const { voice, tracks, sent, texts, errors } = setup()

  await voice.start()
  assert.equal(voice.state.value, 'recording')
  assert.equal(tracks[0].readyState, 'live')

  voice.abort()
  assert.equal(voice.state.value, 'idle')
  assert.equal(tracks[0].readyState, 'ended', 'disconnect/session-invalidation abort must release mic immediately')
  assert.equal(sent.length, 0)
  assert.deepEqual(errors, [])

  await record(t, voice)
  assert.deepEqual(texts, ['你好'])
  assert.equal(voice.state.value, 'idle')
})

test('abort during transcribing aborts the in-flight AbortSignal and releases microphone immediately', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const pending = deferred<string>()
  const { voice, tracks, sent, texts, errors } = setup({
    transcribe: () => pending.promise,
  })

  await record(t, voice)
  assert.equal(voice.state.value, 'transcribing')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].signal.aborted, false)
  assert.equal(tracks[0].readyState, 'live')

  voice.abort()
  assert.equal(sent[0].signal.aborted, true, 'abort must propagate AbortSignal to in-flight transcription request')
  assert.equal(tracks[0].readyState, 'ended')
  assert.equal(voice.state.value, 'idle')

  pending.reject(new DOMException('Aborted', 'AbortError'))
  await flush()
  assert.deepEqual(texts, [])
  assert.deepEqual(errors, [])
})

test('MediaRecorder start failure, runtime onerror, and transcription failure all clean up and recover cleanly', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  let failTranscribeOnce = true
  const { voice, tracks, texts, errors } = setup({
    transcribe: async () => {
      if (failTranscribeOnce) {
        failTranscribeOnce = false
        throw new Error('ASR service error')
      }
      return '恢复成功'
    },
  })

  // 1. Synchronous MediaRecorder.start() exception
  FakeMediaRecorder.throwOnStart = new Error('start failed')
  await voice.start()
  assert.equal(voice.state.value, 'idle')
  assert.equal(tracks[0].readyState, 'ended')
  assert.deepEqual(errors, ['device'])

  // 2. Mid-recording MediaRecorder.onerror
  await voice.start()
  assert.equal(voice.state.value, 'recording')
  FakeMediaRecorder.instances.at(-1)!.emitError(new Error('device unplugged'))
  assert.equal(voice.state.value, 'idle')
  assert.equal(tracks[1].readyState, 'ended')
  assert.deepEqual(errors, ['device', 'device'])

  // 3. Transcription API failure -> returns to idle -> next capture succeeds
  await record(t, voice)
  assert.equal(voice.state.value, 'idle')
  assert.deepEqual(errors, ['device', 'device', 'transcribe'])

  await record(t, voice)
  assert.deepEqual(texts, ['恢复成功'])
  assert.equal(voice.state.value, 'idle')
})
