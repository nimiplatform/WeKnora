import { cpSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { weknoraRenderer } from './vite.desktop.config.ts'

function hostedPublicAssets(): Plugin {
  let releaseDir: string
  let publicDir: string
  return {
    name: 'weknora-hosted-public-assets',
    config(config) {
      // App Tools sets the reviewed release's assets directory in its pre hook.
      releaseDir = posix.dirname(config.build!.assetsDir!)
      const base = `/${releaseDir}/`
      return {
        build: { copyPublicDir: false },
        define: { __NIMI_WEKNORA_RELEASE_BASE__: JSON.stringify(base) },
        experimental: {
          renderBuiltUrl(filename, { type }) {
            if (type === 'public') return base + filename
          },
        },
      }
    },
    configResolved(config) {
      publicDir = config.publicDir
    },
    writeBundle: {
      // App Tools archives the output in its own writeBundle hook.
      order: 'pre',
      sequential: true,
      handler(output) {
        cpSync(publicDir, resolve(output.dir!, releaseDir), { recursive: true })
      },
    },
  }
}

export default defineConfig(({ mode }) => {
  const release = mode === 'web-release'
  const config = weknoraRenderer('web', {
    credentialMode: 'same-origin-cookie',
    env: { ...loadEnv(mode, import.meta.dirname, ''), ...process.env },
    release,
  })
  if (release) config.plugins!.push(hostedPublicAssets())
  return config
})
