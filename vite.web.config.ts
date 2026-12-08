import { defineConfig, loadEnv } from 'vite'
import { weknoraRenderer } from './vite.desktop.config.ts'

export default defineConfig(({ mode }) =>
  weknoraRenderer('web', {
    credentialMode: 'same-origin-cookie',
    env: { ...loadEnv(mode, import.meta.dirname, ''), ...process.env },
    release: mode === 'web-release',
  }),
)
