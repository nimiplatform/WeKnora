import type { NimiShellElement } from '@nimiplatform/app-shell'
import { shallowRef } from 'vue'
import {
  businessStorage,
  businessViewSignal,
  clearBusinessViewState,
  isSnapshotRevoked,
  setBusinessView,
} from './account-binding'
import { createSessionLifecycleController } from './lifecycle'

const API_V1_PREFIX = '/api/v1/'
const TUNNEL_API_PREFIX = '/api/knowledge/'
const WEKNORA_AUTH_HEADER = 'X-WeKnora-Auth'

type TunnelRouteRule = Readonly<{
  path: string
  methods?: readonly string[]
  kind?: string
  websocket?: boolean
}>

function readActiveTunnelRoutes(): readonly TunnelRouteRule[] | null {
  const bridge = (
    globalThis as {
      __NIMI_SHELL_PRELOAD_BRIDGE__?: { readonly routes?: readonly TunnelRouteRule[] }
    }
  ).__NIMI_SHELL_PRELOAD_BRIDGE__
  if (bridge && Array.isArray(bridge.routes)) {
    return bridge.routes
  }
  if (typeof document !== 'undefined') {
    const el = document.getElementById('nimi-shell-bootstrap')
    if (el?.textContent) {
      try {
        const parsed = JSON.parse(el.textContent) as {
          remoteAccess?: { routes?: readonly TunnelRouteRule[] }
        }
        if (Array.isArray(parsed?.remoteAccess?.routes)) {
          return parsed.remoteAccess.routes
        }
      } catch {
        // Ignore malformed bootstrap JSON and fail closed below.
      }
    }
  }
  return null
}

function tunnelPathMatches(pattern: string, actual: string): boolean {
  if (pattern === actual) return true
  const pSegs = pattern.slice(1).split('/')
  const aSegs = actual.slice(1).split('/')
  if (pSegs.length !== aSegs.length) return false
  for (let i = 0; i < pSegs.length; i += 1) {
    const p = pSegs[i]!
    const a = aSegs[i]!
    if (p.startsWith(':') && p.length > 1) {
      if (!a) return false
      continue
    }
    if (p !== a) return false
  }
  return true
}

export function isAllowedWebTunnelRoute(
  method: string,
  rewrittenPathAndQuery: string,
  routes: readonly TunnelRouteRule[] | null = readActiveTunnelRoutes(),
): boolean {
  if (!routes || routes.length === 0) return false
  const rawPath = rewrittenPathAndQuery.split(/[?#]/u, 1)[0] ?? ''
  if (!rawPath.startsWith('/')) return false
  const lower = rawPath.toLowerCase()
  if (
    lower.includes('..') ||
    lower.includes('%2e') ||
    lower.includes('%2f') ||
    lower.includes('%5c') ||
    rawPath.includes('//') ||
    rawPath.includes('\\') ||
    /[\u0000-\u001f\u007f]/u.test(rawPath)
  ) {
    return false
  }
  try {
    const decoded = decodeURIComponent(rawPath)
    if (decoded.includes('..') || decoded.includes('\\') || /[\u0000-\u001f\u007f]/u.test(decoded)) {
      return false
    }
  } catch {
    return false
  }
  const upperMethod = method.trim().toUpperCase()
  for (const rule of routes) {
    if (!rule || typeof rule.path !== 'string') continue
    if (rule.kind === 'websocket' || rule.websocket === true) continue
    if (!tunnelPathMatches(rule.path, rawPath)) continue
    if (Array.isArray(rule.methods) && rule.methods.some((m) => m.toUpperCase() === upperMethod)) {
      return true
    }
  }
  return false
}

let webWorkspaceEnabled = false
let activeShell: NimiShellElement | undefined
let activeWebController: ReturnType<typeof createSessionLifecycleController> | undefined

const message = (en: string, zh: string) =>
  typeof navigator !== 'undefined' && navigator.language.startsWith('zh') ? zh : en

export const workspaceOnline = shallowRef(true)

export function enableWebWorkspace() {
  setBusinessView(null)
  webWorkspaceEnabled = true
  workspaceOnline.value = false
}

export function disableWebWorkspaceForTests() {
  setBusinessView(undefined)
  webWorkspaceEnabled = false
  activeShell = undefined
  activeWebController = undefined
  workspaceOnline.value = true
}

function applyWebLifecycleState() {
  if (!activeWebController || !activeShell) {
    workspaceOnline.value = false
    return
  }
  const state = activeWebController.getState()
  setBusinessView(state.activeViewKey)
  workspaceOnline.value = Boolean(
    state.activeViewKey &&
      businessViewSignal(state.activeViewKey) &&
      state.workspaceOnline,
  )
}

export function useWebShell(shell: NimiShellElement) {
  webWorkspaceEnabled = true
  activeShell = shell
  const controller = createSessionLifecycleController({
    carrier: 'web',
    onUpdate: (state) => {
      if (activeShell !== shell || activeWebController !== controller) return
      setBusinessView(state.activeViewKey)
      workspaceOnline.value = Boolean(
        state.activeViewKey &&
          businessViewSignal(state.activeViewKey) &&
          state.workspaceOnline,
      )
    },
    onClearPrivateCaches: () => {
      if (activeShell !== shell || activeWebController !== controller) return
      clearBusinessViewState()
      workspaceOnline.value = false
    },
  })
  activeWebController = controller
  const unbindShell = controller.bindShell(shell)
  const checkTunnel = () => {
    if (activeShell !== shell || activeWebController !== controller) return
    controller.refreshTunnelStatus(shell.tunnelStatus ?? null)
  }
  shell.ownerDocument?.defaultView?.addEventListener('focus', checkTunnel)
  shell.ownerDocument?.addEventListener('pointerdown', checkTunnel, true)
  shell.ownerDocument?.addEventListener('keydown', checkTunnel, true)
  return () => {
    shell.ownerDocument?.defaultView?.removeEventListener('focus', checkTunnel)
    shell.ownerDocument?.removeEventListener('pointerdown', checkTunnel, true)
    shell.ownerDocument?.removeEventListener('keydown', checkTunnel, true)
    unbindShell()
    if (activeShell === shell) {
      activeShell = undefined
      activeWebController = undefined
      clearBusinessViewState()
      workspaceOnline.value = false
    }
  }
}

export function usesWebWorkspace() {
  return webWorkspaceEnabled
}

export async function connectWebWorkspace(): Promise<void> {
  if (activeShell && activeWebController) {
    activeWebController.refreshTunnelStatus(activeShell.tunnelStatus ?? null)
  }
  const state = activeWebController?.getState()
  if (state?.revokedLatched || isSnapshotRevoked(activeShell?.snapshot)) {
    throw new Error(
      message(
        'Access to this PC workspace was paused or revoked. Sign in or re-approve in Nimi Home.',
        '此电脑工作区的访问已暂停或撤销，请重新登录或在 Nimi Home 重新授权。',
      ),
    )
  }
  if (activeShell?.snapshot.identity.status !== 'signed-in') {
    throw new Error(
      message('Sign in with Nimi to open this library.', '请先登录 Nimi 以打开此知识库。'),
    )
  }
  const runtime = activeShell?.snapshot.runtime
  if (runtime?.status !== 'connected') {
    throw new Error(
      message('Reconnect to your PC to open this library.', '请重新连接保存知识库的电脑。'),
    )
  }
  const tunnelStatus = activeShell?.tunnelStatus
  if (tunnelStatus?.state === 'app-not-running') {
    throw new Error(
      message(
        'Open WeKnora on your connected PC and keep it running.',
        '请在已连接的电脑上打开 WeKnora 并保持运行。',
      ),
    )
  }
  if (tunnelStatus && tunnelStatus.state !== 'ready') {
    throw new Error(
      tunnelStatus.message ||
        message(
          'Your PC workspace tunnel is currently unavailable.',
          '电脑上的知识库隧道暂不可用，请稍后重试。',
        ),
    )
  }
}

export function rewriteWebTunnelUrl(
  input: RequestInfo | URL,
  baseOrigin = typeof location !== 'undefined' ? location.origin : 'http://localhost',
): string | null {
  const rawUrl =
    input instanceof URL ? input.href : typeof input === 'string' ? input : input.url
  let parsed: URL
  try {
    parsed = new URL(rawUrl, baseOrigin)
  } catch {
    return null
  }
  if (parsed.origin !== baseOrigin || !parsed.pathname.startsWith(API_V1_PREFIX)) {
    return null
  }
  return `${TUNNEL_API_PREFIX}${parsed.pathname.slice(API_V1_PREFIX.length)}${parsed.search}`
}

export async function businessFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  if (!webWorkspaceEnabled) return fetch(input, init)

  if (activeShell && activeWebController) {
    activeWebController.refreshTunnelStatus(activeShell.tunnelStatus ?? null)
    applyWebLifecycleState()
  }
  const rewrittenPath = rewriteWebTunnelUrl(input)
  if (!rewrittenPath) return fetch(input, init)

  const requestMethod = (
    init?.method ?? (input instanceof Request ? input.method : 'GET')
  ).toUpperCase()
  const activeRoutes = readActiveTunnelRoutes()
  if (!isAllowedWebTunnelRoute(requestMethod, rewrittenPath, activeRoutes)) {
    return new Response(
      JSON.stringify({
        success: false,
        error: 'tunnel_route_not_permitted',
        message: message(
          'This operation is only available on the PC desktop app.',
          '此操作仅支持在电脑端桌面应用中使用。',
        ),
      }),
      {
        status: 403,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      },
    )
  }

  const headers = new Headers(
    init?.headers !== undefined
      ? init.headers
      : input instanceof Request
        ? input.headers
        : undefined,
  )
  // DC2 strips `Authorization` strictly per AD-04 / 3A. Carry WeKnora's
  // business-account Bearer JWT in an app-scoped header that the PC tunnel
  // forwarder validates and maps to loopback Go auth.
  const state = activeWebController?.getState()
  const runtime = activeShell?.snapshot.runtime
  const view = state && !state.revokedLatched && !isSnapshotRevoked(activeShell?.snapshot)
    ? state.activeViewKey
    : null
  const lifetime = view && businessViewSignal(view)
  if (!lifetime || runtime?.status !== 'connected') {
    throw new DOMException('Workspace disconnected', 'AbortError')
  }
  const requestSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
  const signal = AbortSignal.any([runtime.scope.signal, lifetime, ...(requestSignal ? [requestSignal] : [])])
  signal.throwIfAborted()
  headers.delete(WEKNORA_AUTH_HEADER)
  const authHeader = headers.get('authorization')?.trim()
  if (authHeader) {
    headers.delete('authorization')
    if (/^Bearer\s+\S+$/u.test(authHeader)) {
      const token = businessStorage().getItem('weknora_token')
      if (!token || authHeader !== `Bearer ${token}`) throw new DOMException('Business session changed', 'AbortError')
      headers.set(WEKNORA_AUTH_HEADER, authHeader)
    }
  }

  if (input instanceof Request) {
    const method = (init?.method ?? input.method).toUpperCase()
    const hasBody = method !== 'GET' && method !== 'HEAD'
    const body =
      init?.body !== undefined
        ? init.body
        : hasBody && input.body !== null
          ? await input.arrayBuffer()
          : undefined
    signal.throwIfAborted()
    return fetch(rewrittenPath, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      signal,
      cache: init?.cache ?? input.cache,
      redirect: init?.redirect ?? input.redirect,
      mode: 'same-origin',
      credentials: 'omit',
    })
  }

  return fetch(rewrittenPath, {
    ...init,
    headers,
    signal,
    mode: 'same-origin',
    credentials: 'omit',
  })
}
