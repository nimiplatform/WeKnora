import { fileURLToPath } from 'node:url'
import { defineConfig, mergeConfig, type UserConfig } from 'vite'
import upstream from './frontend/vite.config.ts'

export function weknoraRenderer(entry: 'desktop' | 'web'): UserConfig {
  const config = mergeConfig(upstream, {
    root: fileURLToPath(new URL('./frontend', import.meta.url)),
    base: entry === 'desktop' ? './' : '/',
    define: { __NIMI_WEKNORA_CARRIER__: JSON.stringify(entry) },
    build: {
      outDir: fileURLToPath(new URL(entry === 'web' ? './dist-web' : './dist', import.meta.url)),
      emptyOutDir: true,
    },
    plugins: [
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
