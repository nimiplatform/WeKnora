import path from 'node:path'
import { defineConfig, mergeConfig, type UserConfig } from 'vite'
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite'
import upstream from './frontend/vite.config.ts'

const appRoot = import.meta.dirname
const frontendRoot = path.join(appRoot, 'frontend')

export function weknoraRenderer(
  entry: 'desktop' | 'web',
  nimiPluginOptions?: Parameters<typeof nimiAppVitePlugin>[0],
): UserConfig {
  const outDir = path.resolve(appRoot, entry === 'web' ? 'dist-web' : 'dist')
  const config = mergeConfig(upstream, {
    root: frontendRoot,
    cacheDir: path.resolve(frontendRoot, 'node_modules/.vite', entry),
    base: entry === 'desktop' ? './' : '/',
    define: {
      __NIMI_WEKNORA_CARRIER__: JSON.stringify(entry),
    },
    build: {
      outDir,
      emptyOutDir: true,
    },
    plugins: [
      nimiAppVitePlugin({
        root: appRoot,
        ...nimiPluginOptions,
      }),
      {
        name: 'weknora-nimi-entry',
        transformIndexHtml: {
          order: 'pre',
          handler(html: string) {
            return html.replace('/src/main.ts', '/src/nimi/' + entry + '.ts')
          },
        },
      },
    ],
  })
  // Nimi's PC business service owns these routes. Keep the upstream dev proxy
  // on the upstream entry only, including when Vite is serving an HTTPS source.
  delete config.server?.proxy
  delete config.preview?.proxy
  return config
}

export default defineConfig(weknoraRenderer('desktop'))
