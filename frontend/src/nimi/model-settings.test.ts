import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { useUIStore } from '../stores/ui.ts'

test('model shortcuts keep the editor open and target the requested task', (t) => {
  const opened: Array<string | undefined> = []
  const shell = { openModelDrawer(slot?: string) { opened.push(slot) } }
  const globals = {
    __NIMI_WEKNORA_CARRIER__: 'desktop',
    document: { querySelector: (name: string) => name === 'nimi-shell' ? shell : null },
    localStorage: { getItem: () => null },
  }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  setActivePinia(createPinia())
  const ui = useUIStore()
  ui.openCreateKB('document', 'models')
  for (const section of ['chat', 'embedding', 'vllm', 'rerank', 'asr']) ui.openSettings('models', section)
  assert.deepEqual(opened, ['main', 'embed', 'main', 'rerank', 'transcribe'])
  assert.equal(ui.showSettingsModal, false)
  assert.equal(ui.showKBEditorModal, true)
  ui.openSettings('storage')
  assert.equal(ui.showSettingsModal, true)
  assert.equal(ui.settingsInitialSection, 'storage')
})
