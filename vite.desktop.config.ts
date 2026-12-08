import path from 'node:path'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { defineConfig, mergeConfig, type UserConfig } from 'vite'
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite'
import upstream from './frontend/vite.config.ts'

const appRoot = import.meta.dirname
const frontendRoot = path.join(appRoot, 'frontend')
const manifest = parse(readFileSync(new URL('./nimi.app.yaml', import.meta.url), 'utf8'))

const desktopBootstrap = {
  appId: manifest.app_id,
  slug: manifest.public_slug,
  displayName: manifest.locales?.en?.display_name ?? 'WeKnora',
  description: manifest.locales?.en?.summary ?? '',
  surfaceTone: manifest.surface_tone ?? 'auto',
  accessMode: manifest.access_mode === 'guest-preview' ? 'guest-preview' : 'auth-required',
  carrier: 'native',
  aiSlots: (manifest.ai_slots ?? []).map((slot: Record<string, unknown>) => ({
    slotId: slot.slot_id,
    capabilityContract: slot.capability_contract,
    ...(slot.label !== undefined ? { label: slot.label } : {}),
    ...(slot.description !== undefined ? { description: slot.description } : {}),
    ...(slot.required !== undefined ? { required: slot.required } : {}),
    ...(slot.local_only !== undefined ? { localOnly: slot.local_only } : {}),
  })),
}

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
      __NIMI_WEKNORA_DESKTOP_BOOTSTRAP__: JSON.stringify(desktopBootstrap),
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
