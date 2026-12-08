import { connectWebWorkspace, enableWebWorkspace } from './business-fetch'
import { mountCarrier } from './session'

enableWebWorkspace()
const dispose = mountCarrier({
  carrier: 'web',
  prepareWorkspace: async () => {
    await connectWebWorkspace()
  },
})

if (import.meta.hot) {
  import.meta.hot.dispose(dispose)
}
