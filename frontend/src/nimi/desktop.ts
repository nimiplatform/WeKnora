import { createDesktopNimiAppSession } from '@nimiplatform/kit/auth/app/desktop'
import {
  installNimiShellRuntimeBridge,
  openDesktopIntent,
  invokeShell,
} from '@nimiplatform/kit/shell/renderer/bridge'
import { mountCarrier } from './session'

installNimiShellRuntimeBridge()
const dispose = mountCarrier(
  createDesktopNimiAppSession(),
  async () => {
    const result = await openDesktopIntent({
      intent: { kind: 'open-apps', appId: 'io.github.nimiplatform.weknora', section: 'ai-models' },
    })
    if (result.status === 'rejected') throw new Error(result.actionHint || result.reasonCode)
  },
  async () => {
    const { origin } = await invokeShell<{ origin: string }>('weknora.workspace', {})
    const { setWorkspaceOrigin } = await import('../utils/api-base')
    setWorkspaceOrigin(origin)
  },
)
if (import.meta.hot) import.meta.hot.dispose(dispose)
