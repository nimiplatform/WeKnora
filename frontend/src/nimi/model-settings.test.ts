import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { useUIStore } from '../stores/ui.ts'

test('model shortcuts keep the editor open and target the requested task', (t) => {
  const opened: unknown[] = []
  const shell = { openCenter(target: unknown) { opened.push(target) } }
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
  for (const section of ['chat', 'llm', 'summary', 'KnowledgeQA', 'embedding', 'VLLM', 'rerank', 'asr', undefined, 'unknown']) {
    ui.openSettings('models', section)
  }
  assert.deepEqual(opened, [
    ...['main', 'main', 'main', 'main', 'embed', 'main', 'rerank', 'transcribe'].map(slotId => ({ section: 'models', slotId })),
    { section: 'models' }, { section: 'models' },
  ])
  assert.equal(ui.showSettingsModal, false)
  assert.equal(ui.showKBEditorModal, true)
  ui.openSettings('storage')
  assert.equal(ui.showSettingsModal, true)
  assert.equal(ui.settingsInitialSection, 'storage')
  ui.closeSettings()
  Reflect.deleteProperty(globalThis, '__NIMI_WEKNORA_CARRIER__')
  ui.openSettings('models', 'asr')
  assert.equal(ui.showSettingsModal, true)
  assert.equal(ui.settingsInitialSubSection, 'asr')
  assert.equal(opened.length, 10)
})
