import { ensureNimiShellMounted, invokeShell, listenShell } from '@nimiplatform/app-shell/runtime'
import { mountCarrier } from './session'

// Ensure static Electron builds (file://dist/index.html) have canonical bootstrap metadata
// before <nimi-shell> connects as a sibling element of #app.
if (
  typeof document !== 'undefined' &&
  !document.getElementById('nimi-shell-bootstrap') &&
  typeof __NIMI_WEKNORA_DESKTOP_BOOTSTRAP__ !== 'undefined'
) {
  const script = document.createElement('script')
  script.type = 'application/json'
  script.id = 'nimi-shell-bootstrap'
  script.textContent = JSON.stringify(__NIMI_WEKNORA_DESKTOP_BOOTSTRAP__)
  document.head.appendChild(script)
}

const shell = ensureNimiShellMounted(document)
const unlistenMenu = listenShell?.('nimi.chrome.command', (event) => {
  const payload = event?.payload as { commandId?: string } | undefined
  if (payload?.commandId === 'app.nimi-account' && shell?.session?.account.kind === 'home-managed') {
    void shell.session.account.openAccountOwner()
  }
})

const dispose = mountCarrier({
  carrier: 'desktop',
  prepareWorkspace: async () => {
    const { origin } = await invokeShell<{ origin: string }>('weknora.workspace', {})
    const { setWorkspaceOrigin } = await import('../utils/api-base')
    setWorkspaceOrigin(origin)
  },
})

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    void unlistenMenu?.then((off) => off()).catch(() => undefined)
    dispose()
  })
}
