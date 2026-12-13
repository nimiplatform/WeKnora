import type { NimiAppSessionSnapshot } from '@nimiplatform/app-shell'

type AccountStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

// A Web view is bound to an identity and an admitted PC. The public ID is not durable across page loads.
export function admittedWebView(snapshot: NimiAppSessionSnapshot): string | null {
  if (snapshot.pendingRevocation || snapshot.identity.status !== 'signed-in' || !snapshot.webView) return null
  return JSON.stringify([snapshot.identity.viewKey, snapshot.webView.viewKey])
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

// Undefined selects the original browser stores. Null keeps Web isolated while access is pending.
export function setBusinessView(view: string | null | undefined) {
  if (webAccount?.view === view) return
  const previous = webAccount
  webAccount = view === undefined ? undefined : new WebAccountStorage(view)
  previous?.release()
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
