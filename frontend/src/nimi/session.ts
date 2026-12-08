import { createApp } from 'vue'
import Gate from './SessionGate.vue'

export interface MountCarrierOptions {
  carrier: 'desktop' | 'web'
  prepareWorkspace?: () => Promise<void>
}

export function mountCarrier(options: MountCarrierOptions) {
  const app = createApp(Gate, {
    carrier: options.carrier,
    prepareWorkspace: options.prepareWorkspace,
  })
  app.mount('#app')
  return () => {
    app.unmount()
  }
}
