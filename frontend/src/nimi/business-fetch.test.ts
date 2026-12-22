import assert from 'node:assert/strict'
import test from 'node:test'
import {
  businessSessionStorage,
  businessStorage,
  onBusinessViewCleared,
  resolveShellViewKey,
  REVOCATION_REASON_CODES,
} from './account-binding'
import { createSessionLifecycleController } from './lifecycle'
import { AuthSessionChangedError, refreshAccessTokenShared } from '../utils/authRefresh'
import { fetchProtectedFile } from '../utils/protectedFileAccess'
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

test('unified viewKey precedence keeps Web stable across connection rotations and keeps Desktop consistent across same-tick events', () => {
  const scope1 = { viewKey: 'connection-1', signal: new AbortController().signal } as any
  const scope2 = { viewKey: 'connection-2', signal: new AbortController().signal } as any

  // Precedence: ev.detail.viewKey ?? snapshot?.webView?.viewKey ?? scope?.viewKey ?? null
  assert.equal(
    resolveShellViewKey(
      {
        identity: { status: 'signed-in', user: null, viewKey: 'identity-1', signal: new AbortController().signal },
        runtime: { status: 'connected', scope: scope1 },
        webView: { viewKey: 'web-1-1', scope: scope1 },
        busy: 'none',
        issue: null,
        pendingRevocation: false,
      },
      { viewKey: 'web-detail-1', scope: scope1 },
    ),
    'web-detail-1',
  )
  assert.equal(
    resolveShellViewKey({
      identity: { status: 'signed-in', user: null, viewKey: 'identity-1', signal: new AbortController().signal },
      runtime: { status: 'connected', scope: scope2 },
      webView: { viewKey: 'web-1-1', scope: scope2 },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
    }),
    'web-1-1',
  )

  // Web: transient disconnect + reconnect with rotating connection-* scope keeps the SAME activeViewKey.
  const webSeenViews: Array<string | null> = []
  let webCacheClears = 0
  const webController = createSessionLifecycleController({
    carrier: 'web',
    onUpdate: (state) => { webSeenViews.push(state.activeViewKey) },
    onClearPrivateCaches: () => { webCacheClears += 1 },
  })
  const webConnected1: any = {
    identity: { status: 'signed-in', user: null, viewKey: 'identity-1', signal: new AbortController().signal },
    runtime: { status: 'connected', scope: scope1 },
    webView: { viewKey: 'web-1-1', scope: scope1 },
    busy: 'none',
    issue: null,
    pendingRevocation: false,
  }
  webController.handleScopeChange(webConnected1, { state: 'ready' }, { scope: scope1, viewKey: 'web-1-1', retained: false, reason: 'connected' })
  webController.handleStateChange(webConnected1, { state: 'ready' })
  const initialView = webController.getState().activeViewKey
  assert.ok(initialView)

  const webRecovering: any = {
    ...webConnected1,
    runtime: { status: 'recovering' },
    webView: { viewKey: 'web-1-1', scope: null },
  }
  webController.handleScopeChange(webRecovering, { state: 'ready' }, { scope: null, viewKey: 'web-1-1', retained: true, reason: 'transient-disconnect' })
  assert.equal(webController.getState().activeViewKey, initialView)
  assert.equal(webController.getState().workspaceOnline, false)

  const webConnected2: any = {
    ...webConnected1,
    runtime: { status: 'connected', scope: scope2 },
    webView: { viewKey: 'web-1-1', scope: scope2 },
  }
  webController.handleScopeChange(webConnected2, { state: 'ready' }, { scope: scope2, viewKey: 'web-1-1', retained: true, reason: 'connected' })
  assert.equal(webController.getState().activeViewKey, initialView)
  assert.equal(webController.getState().workspaceOnline, true)
  assert.equal(webCacheClears, 0)

  // Desktop (webView === null): same-tick nimi:scope-change + nimi:state-change never double-connect or resurrect.
  const desktopMountKeys: Array<string | null> = []
  let lastDesktopKey: string | null = null
  const desktopController = createSessionLifecycleController({
    carrier: 'desktop',
    onUpdate: (state) => {
      if (state.activeViewKey !== lastDesktopKey) {
        lastDesktopKey = state.activeViewKey
        desktopMountKeys.push(state.activeViewKey)
      }
    },
  })
  const desktopConnected: any = {
    identity: { status: 'signed-in', user: null, viewKey: 'identity-1', signal: new AbortController().signal },
    runtime: { status: 'connected', scope: scope1 },
    webView: null,
    busy: 'none',
    issue: null,
    pendingRevocation: false,
  }
  desktopController.handleScopeChange(desktopConnected, null, { scope: scope1, viewKey: 'connection-1', retained: false, reason: 'connected' })
  desktopController.handleStateChange(desktopConnected, null)
  assert.deepEqual(desktopMountKeys, ['connection-1'])

  const desktopDisconnected: any = {
    ...desktopConnected,
    runtime: { status: 'disconnected' },
    webView: null,
  }
  desktopController.handleScopeChange(desktopDisconnected, null, { scope: null, viewKey: null, retained: false, reason: 'session-changed' })
  desktopController.handleStateChange(desktopDisconnected, null)
  assert.deepEqual(desktopMountKeys, ['connection-1', null])
})

test('revocation-first checks pendingRevocation and all 6 canonical codes, latches across unexpected sign-out, and clears on state-change-only explicit signed-out', () => {
  assert.equal(REVOCATION_REASON_CODES.size, 6)
  for (const reasonCode of [
    'RUNTIME_CLIENT_SOURCE_PAUSED',
    'RUNTIME_CLIENT_NOT_ADMITTED',
    'SOURCE_NOT_ALLOWED',
    'RUNTIME_CLIENT_CONTEXT_INVALID',
    'PRIMARY_RUNTIME_BINDING_CHANGED',
    'RUNTIME_CLIENT_SOURCE_CHANGED',
  ]) {
    let cacheClears = 0
    const ctrl = createSessionLifecycleController({
      carrier: 'web',
      onClearPrivateCaches: () => { cacheClears += 1 },
    })
    const scope = { viewKey: 'connection-1', signal: new AbortController().signal } as any
    const connectedSnap: any = {
      identity: { status: 'signed-in', user: null, viewKey: 'identity-1', signal: new AbortController().signal },
      runtime: { status: 'connected', scope },
      webView: { viewKey: 'web-1-1', scope },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
    }
    ctrl.sync(connectedSnap, { state: 'ready' })
    assert.ok(ctrl.getState().activeViewKey)

    // Revocation code arrives even with pendingRevocation === false and stale webView still present.
    ctrl.handleStateChange(
      {
        ...connectedSnap,
        issue: { area: 'runtime', message: 'revoked', reasonCode },
      },
      { state: 'ready' },
    )
    assert.equal(ctrl.getState().activeViewKey, null, `revocation ${reasonCode} must immediately drop view`)
    assert.equal(ctrl.getState().revokedLatched, true)
    assert.equal(ctrl.getState().webGateState, 'revoked')
    assert.equal(cacheClears, 1)

    // Unexpected sign-out (no runtime.reason) keeps revocation latched.
    ctrl.handleStateChange(
      {
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected' },
        webView: null,
        busy: 'none',
        issue: null,
        pendingRevocation: false,
      } as any,
      null,
    )
    assert.equal(ctrl.getState().revokedLatched, true)
    assert.equal(ctrl.getState().webGateState, 'revoked')

    // nimi:state-change-only explicit signed-out clears latch AND private caches unconditionally.
    ctrl.handleStateChange(
      {
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected', reason: 'signed-out' },
        webView: null,
        busy: 'none',
        issue: null,
        pendingRevocation: false,
      } as any,
      null,
    )
    assert.equal(ctrl.getState().revokedLatched, false)
    assert.equal(ctrl.getState().webGateState, 'signed-out')
    assert.equal(cacheClears, 2)
  }

  // Also test manual-disconnect followed by nimi:state-change-only explicit signed-out.
  let manualClears = 0
  const ctrl = createSessionLifecycleController({
    carrier: 'web',
    onClearPrivateCaches: () => { manualClears += 1 },
  })
  const scope = { viewKey: 'connection-1', signal: new AbortController().signal } as any
  const connected: any = {
    identity: { status: 'signed-in', user: null, viewKey: 'identity-1', signal: new AbortController().signal },
    runtime: { status: 'connected', scope },
    webView: { viewKey: 'web-1-1', scope },
    busy: 'none',
    issue: null,
    pendingRevocation: false,
  }
  ctrl.sync(connected, { state: 'ready' })
  // Signed-in but PC offline distinction after manual disconnect:
  ctrl.handleScopeChange(
    {
      ...connected,
      runtime: { status: 'disconnected', reason: 'manual-disconnect' },
      webView: null,
    },
    null,
    { scope: null, viewKey: null, retained: false, reason: 'manual-disconnect' },
  )
  assert.equal(ctrl.getState().activeViewKey, null)
  assert.equal(ctrl.getState().revokedLatched, false)
  assert.equal(ctrl.getState().webGateState, 'pc-offline')
  assert.equal(manualClears, 1)

  // Now explicit signed-out arrives ONLY via nimi:state-change (no nimi:scope-change):
  ctrl.handleStateChange(
    {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      webView: null,
      busy: 'none',
      issue: null,
      pendingRevocation: false,
    } as any,
    null,
  )
  assert.equal(ctrl.getState().webGateState, 'signed-out')
  assert.equal(manualClears, 2)

  // Unexpected sign-out directly from a connected private session latches revocation!
  ctrl.sync(connected, { state: 'ready' })
  assert.equal(ctrl.getState().webGateState, 'ready')
  ctrl.handleStateChange(
    {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      webView: null,
      busy: 'none',
      issue: null,
      pendingRevocation: false,
    } as any,
    null,
  )
  assert.equal(ctrl.getState().revokedLatched, true)
  assert.equal(ctrl.getState().webGateState, 'revoked')
  assert.equal(manualClears, 3)

  // pendingRevocation === true also triggers revocation-first!
  const pendingCtrl = createSessionLifecycleController({ carrier: 'web' })
  pendingCtrl.sync({ ...connected, pendingRevocation: true }, { state: 'ready' })
  assert.equal(pendingCtrl.getState().activeViewKey, null)
  assert.equal(pendingCtrl.getState().revokedLatched, true)
  assert.equal(pendingCtrl.getState().webGateState, 'revoked')
})

test('citation protected file fetches route through pc-app-tunnel and clear private caches on account switch or sign-out', async (t) => {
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
      { path: '/api/knowledge/knowledge-bases/:id/files', methods: ['GET'] },
      { path: '/api/knowledge/sessions/:session_id/messages/:message_id/files', methods: ['GET'] },
    ],
  }
  enableWebWorkspace()
  const shell = webShell()
  const release = useWebShell(shell as unknown as Parameters<typeof useWebShell>[0])
  businessStorage().setItem('weknora_token', 'acct-a-jwt')

  let clearedCount = 0
  const unsubCleared = onBusinessViewCleared(() => { clearedCount += 1 })

  const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ input, init })
    return new Response('png-bytes', { status: 200, headers: { 'content-type': 'image/png' } })
  }) as typeof fetch

  t.after(() => {
    unsubCleared()
    globalThis.fetch = originalFetch
    Object.defineProperty(globalThis, 'location', { configurable: true, value: originalLocation })
    if (originalBridge === undefined) delete g.__NIMI_SHELL_PRELOAD_BRIDGE__
    else g.__NIMI_SHELL_PRELOAD_BRIDGE__ = originalBridge
    release()
    disableWebWorkspaceForTests()
  })

  // 1. KB citation image fetch rewrites /api/v1/knowledge-bases/:id/files -> /api/knowledge/...
  const kbFileRes = await fetchProtectedFile(
    '/api/v1/knowledge-bases/kb-private/files?file_path=local%3A%2F%2F1%2Ffig1.png',
    { headers: { Authorization: 'Bearer acct-a-jwt', 'X-Tenant-ID': '10' } },
  )
  assert.equal(kbFileRes.status, 200)
  assert.equal(calls[0].input, '/api/knowledge/knowledge-bases/kb-private/files?file_path=local%3A%2F%2F1%2Ffig1.png')
  const h0 = new Headers(calls[0].init?.headers)
  assert.equal(h0.get('authorization'), null)
  assert.equal(h0.get('x-weknora-auth'), 'Bearer acct-a-jwt')
  assert.equal(h0.get('x-tenant-id'), '10')
  assert.equal(calls[0].init?.credentials, 'omit')

  // 2. Message citation file fetch rewrites /api/v1/sessions/:sid/messages/:mid/files -> /api/knowledge/...
  const msgFileRes = await fetchProtectedFile(
    '/api/v1/sessions/sess-1/messages/msg-2/files?file_path=resource%3A%2F%2Fref1',
    { headers: { Authorization: 'Bearer acct-a-jwt' } },
  )
  assert.equal(msgFileRes.status, 200)
  assert.equal(calls[1].input, '/api/knowledge/sessions/sess-1/messages/msg-2/files?file_path=resource%3A%2F%2Fref1')

  // 2b. Non-tunneled tenant /files?... proxy MUST fail closed (403) without calling raw fetch or leaking Bearer auth!
  const tenantFileRes = await fetchProtectedFile('/files?file_path=local%3A%2F%2F1%2Fa.png', {
    headers: { Authorization: 'Bearer acct-a-jwt' },
    credentials: 'include',
  })
  assert.equal(tenantFileRes.status, 403)
  assert.equal(calls.length, 2)

  // 2c. Non-explicit scope-change(reason: 'signed-out') without runtime.reason='signed-out' MUST preserve revocation latch!
  const lifecycle = createSessionLifecycleController({ carrier: 'web' })
  lifecycle.sync({
    identity: { status: 'signed-in', viewKey: 'identity-1', user: { id: 'u1', displayName: 'Alice' } },
    webView: { viewKey: 'web-1-1', scope: { viewKey: 'connection-1', signal: new AbortController().signal } },
    runtime: { status: 'connected', scope: { viewKey: 'connection-1', signal: new AbortController().signal } },
    pendingRevocation: false,
    issue: null,
  } as any, null)
  lifecycle.handleScopeChange({
    identity: { status: 'signed-in', viewKey: 'identity-1' },
    webView: null,
    runtime: { status: 'disconnected' },
    pendingRevocation: false,
    issue: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', message: 'paused' },
  } as any, null, { scope: null, viewKey: null, reason: 'revoked', retained: false })
  assert.equal(lifecycle.getState().revokedLatched, true)
  lifecycle.handleScopeChange({
    identity: { status: 'signed-out' },
    webView: null,
    runtime: { status: 'disconnected' },
    pendingRevocation: false,
    issue: null,
  } as any, null, { scope: null, viewKey: null, reason: 'signed-out', retained: false })
  assert.equal(lifecycle.getState().revokedLatched, true)
  assert.equal(lifecycle.getState().webGateState, 'revoked')
  lifecycle.sync({
    identity: { status: 'signed-out' },
    webView: null,
    runtime: { status: 'disconnected', reason: 'signed-out' },
    pendingRevocation: false,
    issue: null,
  } as any, null)
  assert.equal(lifecycle.getState().revokedLatched, false)
  assert.equal(lifecycle.getState().webGateState, 'signed-out')

  // 3. Explicit signed-out via nimi:state-change aborts prior view signals, clears storage, and fires cache cleanup!
  const prevCleared = clearedCount
  shell.snapshot = {
    identity: { status: 'signed-out' },
    webView: null,
    runtime: { status: 'disconnected', reason: 'signed-out' },
    pendingRevocation: false,
  } as any
  shell.dispatchEvent(new Event('nimi:state-change'))

  assert.equal(calls[0].init?.signal?.aborted, true)
  assert.equal(calls[1].init?.signal?.aborted, true)
  assert.equal(businessStorage().getItem('weknora_token'), null)
  assert.ok(clearedCount > prevCleared, 'private protected-file/auth caches must be notified on sign-out')

  // Attempting to fetch private citation while signed-out fails closed with AbortError!
  await assert.rejects(
    fetchProtectedFile('/api/v1/knowledge-bases/kb-private/files?file_path=local%3A%2F%2F1%2Ffig1.png', {
      headers: { Authorization: 'Bearer acct-a-jwt' },
    }),
    { name: 'AbortError' },
  )
  assert.equal(calls.length, 2)
})
