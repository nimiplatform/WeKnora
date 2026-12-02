import { createWebNimiAppSession, type NimiRemoteAppConfig } from '@nimiplatform/kit/auth/app/web'
import { mountCarrier } from './session'

import { connectWebWorkspace, useWebSession } from './business-fetch'

declare const __NIMI_APP_WEB_CONFIG__: NimiRemoteAppConfig
const session = createWebNimiAppSession(__NIMI_APP_WEB_CONFIG__)
useWebSession(session)
const dispose = mountCarrier(session, undefined, async () => {
  await connectWebWorkspace()
})
if (import.meta.hot) import.meta.hot.dispose(dispose)
