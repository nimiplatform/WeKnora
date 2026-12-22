import type { NimiAppScope, NimiAppSessionSnapshot } from '@nimiplatform/app-shell'

type AccountStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export const REVOCATION_REASON_CODES: ReadonlySet<string> = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
])

export function isRevocationReasonCode(reasonCode: string | null | undefined): boolean {
  return typeof reasonCode === 'string' && REVOCATION_REASON_CODES.has(reasonCode)
}

export function isSnapshotRevoked(snapshot: NimiAppSessionSnapshot | null | undefined): boolean {
  if (!snapshot) return false
  return Boolean(snapshot.pendingRevocation || isRevocationReasonCode(snapshot.issue?.reasonCode))
}

export function isExplicitSignedOutSnapshot(snapshot: NimiAppSessionSnapshot | null | undefined): boolean {
  return Boolean(
    snapshot?.runtime.status === 'disconnected' && snapshot.runtime.reason === 'signed-out',
  )
}

export function resolveShellViewKey(
  snapshot: NimiAppSessionSnapshot | null | undefined,
  detail?: { readonly viewKey?: string | null; readonly scope?: NimiAppScope | null },
): string | null {
  const scope =
    detail?.scope ??
    (snapshot?.runtime.status === 'connected' ? snapshot.runtime.scope : snapshot?.webView?.scope ?? null)
  return detail?.viewKey ?? snapshot?.webView?.viewKey ?? scope?.viewKey ?? null
}

// A Web view is bound to an identity and an admitted PC. The public ID is not durable across page loads.
export function admittedWebView(
  snapshot: NimiAppSessionSnapshot | null | undefined,
  detail?: { readonly viewKey?: string | null; readonly scope?: NimiAppScope | null },
): string | null {
  if (!snapshot || isSnapshotRevoked(snapshot) || snapshot.identity.status !== 'signed-in' || !snapshot.webView) {
    return null
  }
  const viewKey = resolveShellViewKey(snapshot, detail)
  if (!viewKey) return null
  return JSON.stringify([snapshot.identity.viewKey, viewKey])
}

class WebAccountStorage implements AccountStorage {
  private readonly values = new Map<string, string>()
  readonly lifetime = new AbortController()
  constructor(readonly view: string | null) {}
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) {
    if (this.view && !this.lifetime.signal.aborted) this.values.set(key, value)
  }
  removeItem(key: string) { this.values.delete(key) }
  release() {
    this.values.clear()
    this.lifetime.abort()
  }
}

let webAccount: WebAccountStorage | undefined
const viewClearListeners = new Set<() => void>()

export function onBusinessViewCleared(listener: () => void): () => void {
  viewClearListeners.add(listener)
  return () => {
    viewClearListeners.delete(listener)
  }
}

export function notifyBusinessViewCleared() {
  for (const listener of [...viewClearListeners]) {
    try {
      listener()
    } catch {
      // Keep cleanup resilient across listeners.
    }
  }
}

// Undefined selects the original browser stores. Null keeps Web isolated while access is pending.
export function setBusinessView(view: string | null | undefined) {
  if (webAccount?.view === view) return
  const previous = webAccount
  webAccount = view === undefined ? undefined : new WebAccountStorage(view)
  if (previous) {
    previous.release()
    notifyBusinessViewCleared()
  }
}

export function clearBusinessViewState() {
  if (webAccount) {
    if (webAccount.view !== null) {
      setBusinessView(null)
      return
    }
    webAccount.release()
    webAccount = new WebAccountStorage(null)
  }
  notifyBusinessViewCleared()
}

export function businessStorage(): AccountStorage {
  return webAccount ?? localStorage
}

export function businessSessionStorage(): AccountStorage {
  return webAccount ?? sessionStorage
}

export function businessViewSignal(view: string) {
  return webAccount?.view === view ? webAccount.lifetime.signal : undefined
}

const key = 'weknora_nimi_account_context'
export const WEKNORA_BUSINESS_ACCOUNT_CHANGED = 'weknora-business-account-changed'

export function changeBusinessAccountContext() {
  if (!businessStorage().getItem(key)) return
  businessStorage().setItem(key, crypto.randomUUID())
  window.dispatchEvent(new Event(WEKNORA_BUSINESS_ACCOUNT_CHANGED))
}
