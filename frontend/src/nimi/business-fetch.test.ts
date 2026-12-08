import assert from 'node:assert/strict'
import test from 'node:test'
import {
  businessFetch,
  disableWebWorkspaceForTests,
  enableWebWorkspace,
  rewriteWebTunnelUrl,
  usesWebWorkspace,
} from './business-fetch'

test('rewriteWebTunnelUrl rewrites same-origin /api/v1/ paths to /api/knowledge/ only', () => {
  assert.equal(
    rewriteWebTunnelUrl('/api/v1/knowledge-chat/sess-1?foo=bar', 'https://weknora.localhost:4519'),
    '/api/knowledge/knowledge-chat/sess-1?foo=bar',
  )
  assert.equal(
    rewriteWebTunnelUrl(
      'https://weknora.localhost:4519/api/v1/knowledge-bases?page=2',
      'https://weknora.localhost:4519',
    ),
    '/api/knowledge/knowledge-bases?page=2',
  )
  assert.equal(
    rewriteWebTunnelUrl('https://other.example/api/v1/knowledge-bases', 'https://weknora.localhost:4519'),
    null,
  )
  assert.equal(
    rewriteWebTunnelUrl('/api/knowledge/already-rewritten', 'https://weknora.localhost:4519'),
    null,
  )
})

test('businessFetch passes through unchanged on Desktop carrier', async (t) => {
  disableWebWorkspaceForTests()
  const originalFetch = globalThis.fetch
  const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ input, init })
    return new Response('ok', { status: 200 })
  }) as typeof fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })

  assert.equal(usesWebWorkspace(), false)
  const res = await businessFetch('http://127.0.0.1:8080/api/v1/knowledge-bases', {
    headers: { Authorization: 'Bearer desktop-jwt' },
  })
  assert.equal(res.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].input, 'http://127.0.0.1:8080/api/v1/knowledge-bases')
  assert.deepEqual(calls[0].init, { headers: { Authorization: 'Bearer desktop-jwt' } })
})

test('businessFetch rewrites /api/v1/ to /api/knowledge/, moves Bearer token to X-WeKnora-Auth, and preserves SSE streaming on Web carrier', async (t) => {
  const originalFetch = globalThis.fetch
  const originalLocation = globalThis.location
  const g = globalThis as Record<string, unknown>
  const originalBridge = g.__NIMI_SHELL_PRELOAD_BRIDGE__
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://weknora.localhost:4519' },
  })
  g.__NIMI_SHELL_PRELOAD_BRIDGE__ = {
    routes: [
      { path: '/api/knowledge/knowledge-chat/:session_id', methods: ['POST'] },
      { path: '/api/knowledge/knowledge-bases', methods: ['GET', 'POST'] },
    ],
  }
  enableWebWorkspace()

  const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ input, init })
    return new Response('data: {"response_type":"answer","content":"hi"}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as typeof fetch

  t.after(() => {
    globalThis.fetch = originalFetch
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: originalLocation,
    })
    if (originalBridge === undefined) {
      delete g.__NIMI_SHELL_PRELOAD_BRIDGE__
    } else {
      g.__NIMI_SHELL_PRELOAD_BRIDGE__ = originalBridge
    }
    disableWebWorkspaceForTests()
  })

  // 1. fetchEventSource-style (string URL + RequestInit)
  const sseRes = await businessFetch(
    'https://weknora.localhost:4519/api/v1/knowledge-chat/sess-9',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer web-user-jwt',
        'X-Tenant-ID': '42',
      },
      body: JSON.stringify({ query: 'test' }),
    },
  )
  assert.equal(sseRes.headers.get('content-type'), 'text/event-stream')
  assert.match(await sseRes.text(), /"content":"hi"/u)
  assert.equal(calls[0].input, '/api/knowledge/knowledge-chat/sess-9')
  const sseHeaders = new Headers(calls[0].init?.headers)
  assert.equal(sseHeaders.get('authorization'), null)
  assert.equal(sseHeaders.get('x-weknora-auth'), 'Bearer web-user-jwt')
  assert.equal(sseHeaders.get('x-tenant-id'), '42')
  assert.equal(calls[0].init?.credentials, 'omit')

  // 2. Axios fetch-adapter style (Request object)
  const axiosReq = new Request('https://weknora.localhost:4519/api/v1/knowledge-bases?creator=mine', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer axios-jwt',
    },
    body: JSON.stringify({ name: 'Field Notes' }),
  })
  await businessFetch(axiosReq)
  assert.equal(calls[1].input, '/api/knowledge/knowledge-bases?creator=mine')
  assert.equal(calls[1].init?.method, 'POST')
  const axiosHeaders = new Headers(calls[1].init?.headers)
  assert.equal(axiosHeaders.get('authorization'), null)
  assert.equal(axiosHeaders.get('x-weknora-auth'), 'Bearer axios-jwt')
  assert.equal(
    new TextDecoder().decode(calls[1].init?.body as ArrayBuffer),
    JSON.stringify({ name: 'Field Notes' }),
  )

  // 3. Disallowed route is rejected locally with 403 without calling fetch or leaking X-WeKnora-Auth
  const deniedRes = await businessFetch(
    'https://weknora.localhost:4519/api/v1/sessions/sess-9/fork',
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-jwt',
      },
      body: '{}',
    },
  )
  assert.equal(deniedRes.status, 403)
  assert.equal(calls.length, 2)

  // 4. Missing route allowlist fails closed without calling fetch
  delete g.__NIMI_SHELL_PRELOAD_BRIDGE__
  const missingRoutesRes = await businessFetch(
    'https://weknora.localhost:4519/api/v1/knowledge-bases',
    {
      method: 'GET',
      headers: { Authorization: 'Bearer secret-jwt' },
    },
  )
  assert.equal(missingRoutesRes.status, 403)
  assert.equal(calls.length, 2)
})
