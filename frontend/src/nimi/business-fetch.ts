import type { NimiShellElement } from '@nimiplatform/app-shell'
import { shallowRef } from 'vue'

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

const message = (en: string, zh: string) =>
  typeof navigator !== 'undefined' && navigator.language.startsWith('zh') ? zh : en

export const workspaceOnline = shallowRef(true)

export function enableWebWorkspace() {
  webWorkspaceEnabled = true
  workspaceOnline.value = false
}

export function disableWebWorkspaceForTests() {
  webWorkspaceEnabled = false
  activeShell = undefined
  workspaceOnline.value = true
}

export function useWebShell(shell: NimiShellElement) {
  webWorkspaceEnabled = true
  activeShell = shell
  const update = () => {
    const runtime = shell.snapshot.runtime
    const tunnelState = shell.tunnelStatus?.state
    workspaceOnline.value =
      runtime.status === 'connected' && (!tunnelState || tunnelState === 'ready')
  }
  update()
  shell.addEventListener('nimi:scope-change', update)
  shell.addEventListener('nimi:state-change', update)
  shell.addEventListener('nimi:disconnected', update)
  shell.addEventListener('nimi:revoked', update)
  return () => {
    shell.removeEventListener('nimi:scope-change', update)
    shell.removeEventListener('nimi:state-change', update)
    shell.removeEventListener('nimi:disconnected', update)
    shell.removeEventListener('nimi:revoked', update)
    if (activeShell === shell) {
      activeShell = undefined
    }
  }
}

export function usesWebWorkspace() {
  return webWorkspaceEnabled
}

export async function connectWebWorkspace(): Promise<void> {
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
  if (tunnelStatus?.state === 'unavailable' || tunnelStatus?.state === 'wake-failed') {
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
  const authHeader = headers.get('authorization')?.trim()
  if (authHeader) {
    headers.delete('authorization')
    if (/^Bearer\s+\S+$/u.test(authHeader)) {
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
    return fetch(rewrittenPath, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      signal: init?.signal ?? input.signal,
      cache: init?.cache ?? input.cache,
      redirect: init?.redirect ?? input.redirect,
      mode: 'same-origin',
      credentials: 'omit',
    })
  }

  return fetch(rewrittenPath, {
    ...init,
    headers,
    mode: 'same-origin',
    credentials: 'omit',
  })
}
