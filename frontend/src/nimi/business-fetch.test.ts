import assert from 'node:assert/strict'
import test from 'node:test'
import { businessSessionStorage, businessStorage } from './account-binding'
import { AuthSessionChangedError, refreshAccessTokenShared } from '../utils/authRefresh'
import {
  businessFetch,
  connectWebWorkspace,
  useWebShell,
  workspaceOnline,
  disableWebWorkspaceForTests,
  enableWebWorkspace,
  rewriteWebTunnelUrl,
  usesWebWorkspace,
} from './business-fetch'

function webShell() {
  return Object.assign(new EventTarget(), {
    ownerDocument: Object.assign(new EventTarget(), { defaultView: new EventTarget() }),
    snapshot: {
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      webView: { viewKey: 'first-pc' },
      runtime: { status: 'connected', scope: { signal: new AbortController().signal } },
      pendingRevocation: false,
    },
    tunnelStatus: { state: 'ready' },
  })
}

test('only one admitted Web view can access business credentials, tenant and library state', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('browser storage accessed') } })
  t.after(() => {
    disableWebWorkspaceForTests()
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  enableWebWorkspace()
  assert.equal(businessStorage().getItem('weknora_token'), null)
  const shell = webShell()
  const release = useWebShell(shell as unknown as Parameters<typeof useWebShell>[0])
  const first = businessStorage()
  const keys = ['weknora_user', 'weknora_token', 'weknora_refresh_token', 'weknora_knowledge_bases', 'weknora_current_kb', 'weknora_selected_tenant_id', 'WeKnora_settings']
  for (const key of keys) first.setItem(key, 'first')
  businessSessionStorage().setItem('weknora_lite_last_path', 'first-library')
  shell.snapshot.runtime.status = 'recovering'
  shell.dispatchEvent(new Event('nimi:scope-change'))
  assert.equal(workspaceOnline.value, false)
  shell.snapshot.runtime.status = 'connected'
  shell.dispatchEvent(new Event('nimi:scope-change'))
  assert.equal(businessStorage(), first)
  assert.equal(first.getItem('weknora_user'), 'first')
  let finishRefresh!: (value: { success: true; data: { token: string; refreshToken: string } }) => void
  const pending = refreshAccessTokenShared({ refresh: () => new Promise(resolve => { finishRefresh = resolve }) })
  await Promise.resolve()
  shell.snapshot.webView.viewKey = 'second-pc'
  shell.dispatchEvent(new Event('nimi:scope-change'))
  first.setItem('weknora_token', 'late')
  finishRefresh({ success: true, data: { token: 'late', refreshToken: 'late' } })
  await assert.rejects(pending, AuthSessionChangedError)
  for (const key of keys) {
    assert.equal(first.getItem(key), null)
    assert.equal(businessStorage().getItem(key), null)
  }
  assert.equal(businessSessionStorage().getItem('weknora_lite_last_path'), null)
  businessStorage().setItem('weknora_token', 'second')
  shell.snapshot.identity.viewKey = 'identity-2'
  shell.dispatchEvent(new Event('nimi:state-change'))
  assert.equal(businessStorage().getItem('weknora_token'), null)
  businessStorage().setItem('weknora_token', 'third')
  shell.dispatchEvent(new Event('nimi:revoked'))
  assert.equal(businessStorage().getItem('weknora_token'), null)
  assert.equal(workspaceOnline.value, false)
  release()
})

test('opening the workspace again reads a newly awakened tunnel without reconnecting the account', async (t) => {
  const shell = webShell()
  shell.tunnelStatus.state = 'app-not-running'
  const release = useWebShell(shell as unknown as Parameters<typeof useWebShell>[0])
  t.after(disableWebWorkspaceForTests)
  assert.equal(workspaceOnline.value, false)
  await assert.rejects(connectWebWorkspace())
  shell.tunnelStatus.state = 'waking'
  await assert.rejects(connectWebWorkspace())
  shell.tunnelStatus.state = 'ready'
  shell.ownerDocument.defaultView.dispatchEvent(new Event('focus'))
  assert.equal(workspaceOnline.value, true)
  shell.tunnelStatus.state = 'waking'
  shell.ownerDocument.dispatchEvent(new Event('pointerdown'))
  assert.equal(workspaceOnline.value, false)
  shell.tunnelStatus.state = 'ready'
  shell.ownerDocument.dispatchEvent(new Event('keydown'))
  assert.equal(workspaceOnline.value, true)
  await connectWebWorkspace()
  assert.equal(workspaceOnline.value, true)
  shell.snapshot.runtime.status = 'disconnected'
  shell.dispatchEvent(new Event('nimi:state-change'))
  assert.equal(workspaceOnline.value, false)
  release()
  shell.snapshot.runtime.status = 'connected'
  shell.dispatchEvent(new Event('nimi:state-change'))
  assert.equal(workspaceOnline.value, false)
})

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
  const shell = webShell()
  const release = useWebShell(shell as unknown as Parameters<typeof useWebShell>[0])
  businessStorage().setItem('weknora_token', 'web-user-jwt')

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
    release()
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

  shell.snapshot.webView.viewKey = 'second-pc'
  shell.dispatchEvent(new Event('nimi:scope-change'))
  assert.equal(calls[0].init?.signal?.aborted, true)
  await assert.rejects(businessFetch('/api/v1/knowledge-bases', {
    headers: { Authorization: 'Bearer web-user-jwt' },
  }), { name: 'AbortError' })
  assert.equal(calls.length, 1)
  businessStorage().setItem('weknora_token', 'axios-jwt')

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
