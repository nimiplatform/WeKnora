import type { NimiAppSession, NimiAppScope } from '@nimiplatform/kit/core/app-session'
import { chunkSize, integrationId, maxBody, workspaceRoute } from '../../../src-electron/workspace-routes'

let active: NimiAppSession | undefined
let selected: { scope: NimiAppScope; target: string } | undefined
export function useWebSession(session: NimiAppSession) {
  active = session
}
export function usesWebWorkspace() {
  return active !== undefined
}
export async function connectWebWorkspace() {
  const runtime = active?.getSnapshot().runtime
  if (runtime?.status !== 'connected') throw new Error('Connect to your PC in Nimi to use this workspace.')
  const scope = runtime.scope
  if (selected?.scope === scope) return selected
  const rows = (await scope.client.integration.listCatalog()).filter(
    (row) => row.integrationId === integrationId && row.available,
  )
  scope.signal.throwIfAborted()
  if (!rows.length) throw new Error('Open WeKnora on your connected PC.')
  const targets = rows.filter(
    (row) =>
      row.permittedOperations.includes('weknora.account.read') &&
      row.permittedOperations.includes('weknora.transfer.read'),
  )
  if (targets.length !== 1)
    throw new Error('In Nimi Home, allow this browser to use the intended WeKnora workspace.')
  return (selected = { scope, target: targets[0].targetRef })
}
const to64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
const from64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0))

export async function businessFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!active) return fetch(input, init)
  const req = new Request(input, init),
    url = new URL(req.url)
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/v1/')) return fetch(req)
  const op = workspaceRoute(req.method, url.pathname)
  if (!op) throw new Error('This operation is unavailable on the WeKnora Web companion.')
  const { scope, target } = await connectWebWorkspace()
  const signal = AbortSignal.any([scope.signal, req.signal])
  const api = scope.client.integration
  async function call(operation: string, args: unknown, current = signal) {
    current.throwIfAborted()
    let result = await api.invoke({ targetRef: target, operation, inputJson: JSON.stringify(args) })
    while (result.status === 'accepted') {
      if (current.aborted) {
        await api.cancelCall({ callId: result.callId }).catch(() => {})
        current.throwIfAborted()
      }
      await new Promise((resolve) => setTimeout(resolve, 90))
      result = await api.getCall({ callId: result.callId })
    }
    current.throwIfAborted()
    if (result.status !== 'completed')
      throw new Error(result.errorCode || 'WeKnora request ' + result.status)
    return JSON.parse(result.resultJson)
  }
  const headers: Record<string, string> = {}
  for (const key of [
    'authorization',
    'content-type',
    'accept',
    'accept-language',
    'x-tenant-id',
    'x-request-id',
  ]) {
    const value = req.headers.get(key)
    if (value) headers[key] = value
  }
  const bytes = req.body ? new Uint8Array(await req.arrayBuffer()) : undefined
  if (bytes && bytes.length > maxBody) throw new Error('Upload limit is 50 MiB.')
  let upload: string | undefined
  const close = (id: string) => call('weknora.transfer.close', { id }, scope.signal).catch(() => {})
  try {
    if (bytes && bytes.length > chunkSize) {
      upload = (await call('weknora.upload.open', { size: bytes.length })).id
      for (let offset = 0; offset < bytes.length; offset += chunkSize)
        await call('weknora.upload.append', {
          id: upload,
          offset,
          body: to64(bytes.subarray(offset, offset + chunkSize)),
        })
    }
    const reply = await call(op, {
      path: url.pathname + url.search,
      method: req.method,
      headers,
      ...(upload ? { upload } : bytes ? { body: to64(bytes) } : {}),
    })
    upload = undefined
    let offset = 0
    const stream = reply.id
      ? new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const chunk = await call('weknora.transfer.read', { id: reply.id, offset })
              if (chunk.done) {
                controller.close()
                return
              }
              const body = from64(chunk.body)
              offset += body.length
              controller.enqueue(body)
            } catch (e) {
              void close(reply.id)
              controller.error(e)
            }
          },
          async cancel() {
            await close(reply.id)
          },
        })
      : null
    return new Response(stream, { status: reply.status, headers: { 'content-type': reply.type } })
  } finally {
    if (upload) void close(upload)
  }
}
