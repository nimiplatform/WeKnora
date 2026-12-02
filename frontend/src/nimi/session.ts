import { createApp, markRaw } from 'vue'
import type { NimiAppSession } from '@nimiplatform/kit/core/app-session'
import Gate from './SessionGate.vue'

export function mountCarrier(
  session: NimiAppSession,
  openModels?: () => Promise<void>,
  prepareWorkspace?: () => Promise<void>,
) {
  const app = createApp(Gate, { session: markRaw(session), openModels, prepareWorkspace })
  app.mount('#app')
  const pagehide = () => session.suspendRuntime()
  const pageshow = (event: PageTransitionEvent) => {
    if (event.persisted) void session.recheck()
  }
  window.addEventListener('pagehide', pagehide)
  window.addEventListener('pageshow', pageshow)
  return () => {
    window.removeEventListener('pagehide', pagehide)
    window.removeEventListener('pageshow', pageshow)
    app.unmount()
    session.dispose()
  }
}
