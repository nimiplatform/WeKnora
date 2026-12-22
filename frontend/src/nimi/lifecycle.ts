import type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiScopeChangeReason,
  NimiShellElement,
  NimiShellTunnelStatus,
} from '@nimiplatform/app-shell'
import {
  admittedWebView,
  isExplicitSignedOutSnapshot,
} from './account-binding'

export type ScopeChangeDetail = {
  readonly scope?: NimiAppScope | null
  readonly viewKey?: string | null
  readonly retained?: boolean
  readonly reason?: NimiScopeChangeReason
}

export type DisconnectedDetail = {
  readonly manual?: boolean
  readonly retained?: boolean
}

export type RevokedDetail = {
  readonly reasonCode?: string
}

export type WebGateState =
  | 'checking'
  | 'signed-out'
  | 'revoked'
  | 'connecting'
  | 'pc-offline'
  | 'app-not-running'
  | 'ready'

export interface SessionLifecycleState {
  readonly snapshot: NimiAppSessionSnapshot | null
  readonly tunnelStatus: NimiShellTunnelStatus | null
  readonly activeViewKey: string | null
  readonly rawViewKey: string | null
  readonly revokedLatched: boolean
  readonly hadPrivateSession: boolean
  readonly manualDisconnect: boolean
  readonly connected: boolean
  readonly workspaceOnline: boolean
  readonly webGateState: WebGateState
}

export interface SessionLifecycleControllerOptions {
  readonly carrier: 'desktop' | 'web'
  readonly onUpdate?: (state: SessionLifecycleState) => void
  readonly onClearPrivateCaches?: () => void
}

function deriveWebGateState(
  snapshot: NimiAppSessionSnapshot | null,
  tunnelStatus: NimiShellTunnelStatus | null,
  revokedLatched: boolean,
  activeViewKey: string | null,
): WebGateState {
  if (revokedLatched || snapshot?.revoked) return 'revoked'
  if (!snapshot || snapshot.identity.status === 'checking') return 'checking'
  if (snapshot.identity.status !== 'signed-in') return 'signed-out'
  if (activeViewKey) {
    if (tunnelStatus?.state === 'app-not-running') return 'app-not-running'
    if (snapshot.view?.scope && (!tunnelStatus || tunnelStatus.state === 'ready')) {
      return 'ready'
    }
    if (snapshot.runtime.status === 'connecting' || snapshot.runtime.status === 'recovering' || tunnelStatus?.state === 'waking') {
      return 'connecting'
    }
    return 'pc-offline'
  }
  if (snapshot.runtime.status === 'connecting' || snapshot.runtime.status === 'recovering') {
    return 'connecting'
  }
  if (tunnelStatus?.state === 'app-not-running') return 'app-not-running'
  return 'pc-offline'
}

export function createSessionLifecycleController(options: SessionLifecycleControllerOptions) {
  let snapshot: NimiAppSessionSnapshot | null = null
  let tunnelStatus: NimiShellTunnelStatus | null = null
  let activeViewKey: string | null = null
  let rawViewKey: string | null = null
  let revokedLatched = false
  let hadPrivateSession = false
  let manualDisconnect = false

  const getState = (): SessionLifecycleState => {
    const connected =
      !revokedLatched &&
      !snapshot?.revoked &&
      Boolean(snapshot?.view?.scope)
    const workspaceOnline =
      options.carrier === 'web'
        ? Boolean(
            activeViewKey &&
              connected &&
              (!tunnelStatus || tunnelStatus.state === 'ready'),
          )
        : Boolean(activeViewKey && connected)
    return {
      snapshot,
      tunnelStatus,
      activeViewKey,
      rawViewKey,
      revokedLatched,
      hadPrivateSession,
      manualDisconnect,
      connected,
      workspaceOnline,
      webGateState: deriveWebGateState(snapshot, tunnelStatus, revokedLatched, activeViewKey),
    }
  }

  const emit = () => {
    const state = getState()
    options.onUpdate?.(state)
    return state
  }

  const clearPrivate = () => {
    options.onClearPrivateCaches?.()
  }

  const reconcile = (
    nextSnapshot: NimiAppSessionSnapshot | null,
    nextTunnelStatus: NimiShellTunnelStatus | null,
    scopeDetail?: ScopeChangeDetail,
  ): SessionLifecycleState => {
    snapshot = nextSnapshot
    tunnelStatus = nextTunnelStatus

    if (!nextSnapshot) {
      if (activeViewKey !== null) {
        activeViewKey = null
        rawViewKey = null
        clearPrivate()
      }
      return emit()
    }

    const explicitSignOut = isExplicitSignedOutSnapshot(nextSnapshot)
    const explicitManualDisconnect =
      (nextSnapshot.runtime.status === 'disconnected' &&
        nextSnapshot.runtime.reason === 'manual-disconnect') ||
      scopeDetail?.reason === 'manual-disconnect'
    if (nextSnapshot.revoked || scopeDetail?.reason === 'revoked') {
      const wasRevoked = revokedLatched
      revokedLatched = true
      hadPrivateSession = false
      manualDisconnect = false
      activeViewKey = null
      rawViewKey = null
      if (!wasRevoked) clearPrivate()
      return emit()
    }
    revokedLatched = false

    if (explicitSignOut) {
      hadPrivateSession = false
      manualDisconnect = true
      activeViewKey = null
      rawViewKey = null
      clearPrivate()
      return emit()
    }

    if (explicitManualDisconnect) {
      manualDisconnect = true
      activeViewKey = null
      rawViewKey = null
      clearPrivate()
      return emit()
    }

    if (nextSnapshot.identity.status !== 'signed-in') {
      const hadActive = activeViewKey !== null
      activeViewKey = null
      rawViewKey = null
      if (hadActive) clearPrivate()
      return emit()
    }

    if (nextSnapshot.view?.scope) {
      manualDisconnect = false
      hadPrivateSession = true
    }

    const scopeCleared =
      scopeDetail !== undefined &&
      scopeDetail.scope === null &&
      scopeDetail.viewKey === null &&
      !scopeDetail.retained

    let nextRawViewKey: string | null = null
    let nextActiveViewKey: string | null = null

    if (!scopeCleared) {
      nextRawViewKey = nextSnapshot.view?.viewKey ?? null
      if (options.carrier === 'web') {
        nextActiveViewKey =
          nextSnapshot.runtime.status === 'unavailable'
            ? null
            : admittedWebView(nextSnapshot)
      } else {
        nextActiveViewKey = nextSnapshot.view?.scope ? nextRawViewKey : null
      }
    }

    const retiredOrSwitched =
      (activeViewKey !== null && nextActiveViewKey !== activeViewKey) || scopeCleared
    activeViewKey = nextActiveViewKey
    rawViewKey = nextActiveViewKey ? nextRawViewKey : null

    if (retiredOrSwitched) {
      clearPrivate()
    }

    return emit()
  }

  return {
    getState,
    sync(nextSnapshot: NimiAppSessionSnapshot | null, nextTunnelStatus: NimiShellTunnelStatus | null = null) {
      return reconcile(nextSnapshot, nextTunnelStatus)
    },
    handleScopeChange(
      nextSnapshot: NimiAppSessionSnapshot,
      nextTunnelStatus: NimiShellTunnelStatus | null,
      detail?: ScopeChangeDetail,
    ) {
      return reconcile(nextSnapshot, nextTunnelStatus, detail)
    },
    handleStateChange(
      nextSnapshot: NimiAppSessionSnapshot,
      nextTunnelStatus: NimiShellTunnelStatus | null,
    ) {
      return reconcile(nextSnapshot, nextTunnelStatus)
    },
    handleDisconnected(
      nextSnapshot: NimiAppSessionSnapshot,
      nextTunnelStatus: NimiShellTunnelStatus | null,
      detail?: DisconnectedDetail,
    ) {
      if (detail?.manual) {
        manualDisconnect = true
        return reconcile(nextSnapshot, nextTunnelStatus, {
          scope: null,
          viewKey: null,
          retained: false,
          reason: 'manual-disconnect',
        })
      }
      if (detail?.retained === false) {
        return reconcile(nextSnapshot, nextTunnelStatus, {
          scope: null,
          viewKey: null,
          retained: false,
          reason: 'session-changed',
        })
      }
      return reconcile(nextSnapshot, nextTunnelStatus)
    },
    handleRevoked(
      nextSnapshot: NimiAppSessionSnapshot | null,
      nextTunnelStatus: NimiShellTunnelStatus | null,
      _detail?: RevokedDetail,
    ) {
      snapshot = nextSnapshot
      tunnelStatus = nextTunnelStatus
      revokedLatched = true
      hadPrivateSession = false
      manualDisconnect = false
      activeViewKey = null
      rawViewKey = null
      clearPrivate()
      return emit()
    },
    refreshTunnelStatus(nextTunnelStatus: NimiShellTunnelStatus | null) {
      tunnelStatus = nextTunnelStatus
      return emit()
    },
    bindShell(shell: NimiShellElement) {
      const readSnapshot = (ev?: Event) => {
        const detail = (ev as CustomEvent<{ snapshot?: NimiAppSessionSnapshot }> | undefined)?.detail
        return detail?.snapshot ?? shell.snapshot
      }
      const onScopeChange = (ev: Event) => {
        const detail = (ev as CustomEvent<ScopeChangeDetail>).detail
        this.handleScopeChange(shell.snapshot, shell.tunnelStatus ?? null, detail)
      }
      const onStateChange = (ev: Event) => {
        this.handleStateChange(readSnapshot(ev), shell.tunnelStatus ?? null)
      }
      const onDisconnected = (ev: Event) => {
        const detail = (ev as CustomEvent<DisconnectedDetail>).detail
        this.handleDisconnected(shell.snapshot, shell.tunnelStatus ?? null, detail)
      }
      const onRevoked = (ev: Event) => {
        const detail = (ev as CustomEvent<RevokedDetail>).detail
        this.handleRevoked(shell.snapshot, shell.tunnelStatus ?? null, detail)
      }
      this.sync(shell.snapshot, shell.tunnelStatus ?? null)
      shell.addEventListener('nimi:revoked', onRevoked)
      shell.addEventListener('nimi:scope-change', onScopeChange)
      shell.addEventListener('nimi:state-change', onStateChange)
      shell.addEventListener('nimi:disconnected', onDisconnected)
      return () => {
        shell.removeEventListener('nimi:revoked', onRevoked)
        shell.removeEventListener('nimi:scope-change', onScopeChange)
        shell.removeEventListener('nimi:state-change', onStateChange)
        shell.removeEventListener('nimi:disconnected', onDisconnected)
      }
    },
  }
}
