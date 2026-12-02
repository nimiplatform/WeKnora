import { randomUUID } from 'node:crypto'
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main'
import type { Workspace } from './workspace.js'
import { integrationId, chunkSize, maxBody, operations, workspaceRoute } from './workspace-routes.js'

const objectSchema = { type: 'object' }
const op = (name: string, effect: string) => ({
  name,
  displayName: name.slice(8).replaceAll('.', ' · '),
  description:
    'Use this operation in the WeKnora workspace on this PC with the caller’s WeKnora business account.',
  inputSchemaJson: JSON.stringify(objectSchema),
  outputSchemaJson: JSON.stringify(objectSchema),
  effect,
  supportsCancel: false,
  retryPolicy: 'none',
})
type Transfer = {
  owner: string
  touched: number
  controller: AbortController
  buffer?: Buffer
  size: number
  offset: number
  reader?: ReadableStreamDefaultReader<Uint8Array>
  remainder?: Uint8Array
  busy?: boolean
}
const allowedHeaders = new Set([
  'authorization',
  'content-type',
  'accept',
  'accept-language',
  'x-tenant-id',
  'x-request-id',
])
export function provideWorkspace(
  api: NimiElectronAppBusinessServices['integration'],
  workspace: Workspace,
  report: (message: string) => void,
) {
  const signal = workspace.controller.signal
  const transfers = new Map<string, Transfer>()
  let target: string | undefined
  function close(id: string) {
    const value = transfers.get(id)
    transfers.delete(id)
    value?.controller.abort()
    void value?.reader?.cancel().catch(() => {})
  }
  function owned(id: unknown, owner: string) {
    const key = String(id),
      value = transfers.get(key)
    if (!value || value.owner !== owner) throw new Error('WEKNORA_TRANSFER_UNAVAILABLE')
    value.touched = Date.now()
    return value
  }
  function create(owner: string) {
    if (transfers.size >= 24 || [...transfers.values()].filter((x) => x.owner === owner).length >= 8)
      throw new Error('WEKNORA_TRANSFER_LIMIT')
    const id = randomUUID(),
      v: Transfer = { owner, touched: Date.now(), size: 0, offset: 0, controller: new AbortController() }
    transfers.set(id, v)
    return { id, v }
  }
  const cleanup = setInterval(() => {
    for (const [id, v] of transfers) if (Date.now() - v.touched > 120000) close(id)
  }, 30000)
  cleanup.unref()
  signal.addEventListener(
    'abort',
    () => {
      clearInterval(cleanup)
      for (const id of transfers.keys()) close(id)
      if (target) void api.unregisterProvider({ targetRef: target }).catch(() => {})
    },
    { once: true },
  )
  async function handle(name: string, input: Record<string, unknown>, owner: string) {
    if (!owner) throw new Error('WEKNORA_CONSUMER_REQUIRED')
    if (name === 'weknora.upload.open') {
      const size = Number(input.size)
      if (
        !Number.isSafeInteger(size) ||
        size < 1 ||
        size > maxBody ||
        [...transfers.values()].reduce((n, t) => n + (t.buffer?.length ?? 0), 0) + size > maxBody * 2
      )
        throw new Error('WEKNORA_UPLOAD_LIMIT')
      const { id, v } = create(owner)
      v.buffer = Buffer.alloc(size)
      v.size = size
      return { id }
    }
    if (name === 'weknora.upload.append') {
      const v = owned(input.id, owner),
        chunk = Buffer.from(String(input.body), 'base64')
      if (
        !v.buffer ||
        v.offset !== input.offset ||
        !chunk.length ||
        chunk.length > chunkSize ||
        v.offset + chunk.length > v.size
      )
        throw new Error('WEKNORA_UPLOAD_INVALID')
      chunk.copy(v.buffer, v.offset)
      v.offset += chunk.length
      return { offset: v.offset }
    }
    if (name === 'weknora.transfer.close') {
      owned(input.id, owner)
      close(String(input.id))
      return { closed: true }
    }
    if (name === 'weknora.transfer.read') {
      const v = owned(input.id, owner)
      if (!v.reader || v.busy || v.offset !== input.offset) throw new Error('WEKNORA_TRANSFER_INVALID')
      v.busy = true
      try {
        const chunk = v.remainder?.length ? { value: v.remainder, done: false } : await v.reader.read()
        if (chunk.done) {
          close(String(input.id))
          return { done: true, body: '' }
        }
        const first = chunk.value.subarray(0, chunkSize)
        v.remainder = chunk.value.subarray(first.length)
        v.offset += first.length
        return { done: false, body: Buffer.from(first).toString('base64') }
      } finally {
        v.busy = false
      }
    }
    if (!operations.includes(name) || typeof input.path !== 'string' || !input.path.startsWith('/api/v1/'))
      throw new Error('WEKNORA_OPERATION_UNAVAILABLE')
    const url = new URL(input.path, workspace.origin)
    if (
      url.origin !== workspace.origin ||
      url.hash ||
      workspaceRoute(String(input.method), url.pathname) !== name
    )
      throw new Error('WEKNORA_OPERATION_UNAVAILABLE')
    const headers = new Headers(input.headers as Record<string, string>)
    for (const key of headers.keys())
      if (!allowedHeaders.has(key)) throw new Error('WEKNORA_HEADER_INVALID')
    headers.set('X-WeKnora-Process', workspace.proof)
    let body: Buffer | undefined
    if (input.upload) {
      const v = owned(input.upload, owner)
      if (!v.buffer || v.offset !== v.size) throw new Error('WEKNORA_UPLOAD_INCOMPLETE')
      body = v.buffer
      close(String(input.upload))
    } else if (input.body) {
      body = Buffer.from(String(input.body), 'base64')
      if (body.length > chunkSize) throw new Error('WEKNORA_UPLOAD_LIMIT')
    }
    const { id, v } = create(owner)
    try {
      const res = await fetch(url, {
        method: String(input.method),
        headers,
        body: body as BodyInit | undefined,
        signal: v.controller.signal,
        redirect: 'error',
      })
      if (res.body) v.reader = res.body.getReader()
      else close(id)
      return { id: res.body ? id : '', status: res.status, type: res.headers.get('content-type') ?? '' }
    } catch (error) {
      close(id)
      throw error
    }
  }
  void (async () => {
    const result = await api.registerProvider({
      integrationId,
      displayName: 'WeKnora on this PC',
      skill:
        'Open WeKnora knowledge bases, documents and conversations. Each request uses the caller’s WeKnora account and workspace permissions.',
      operations: [
        ...operations.map((n) => op(n, n.endsWith('.read') ? 'read' : 'write')),
        ...['upload.open', 'upload.append', 'transfer.read', 'transfer.close'].map((n) =>
          op('weknora.' + n, n === 'transfer.read' ? 'read' : 'write'),
        ),
      ],
    })
    target = result.targetRef
    if (signal.aborted) {
      await api.unregisterProvider({ targetRef: target })
      return
    }
    while (!signal.aborted) {
      const batch = await api.pollProvider({ waitMs: 25000 })
      if (signal.aborted) return
      for (const call of batch.calls) {
        void Promise.resolve()
          .then(() => handle(call.operation, JSON.parse(call.inputJson), call.consumerRef))
          .then(
            (value) => ({ resultJson: JSON.stringify(value), errorCode: '' }),
            (error) => ({
              resultJson: '',
              errorCode: /^WEKNORA_[A-Z_]+$/.test(error?.message)
                ? error.message
                : 'WEKNORA_OPERATION_FAILED',
            }),
          )
          .then((result) =>
            signal.aborted ? undefined : api.completeProvider({ callId: call.callId, ...result }),
          )
          .catch((error) => {
            if (!signal.aborted) report(String(error))
          })
      }
    }
  })().catch((error) => {
    if (!signal.aborted) report(String(error))
  })
}
