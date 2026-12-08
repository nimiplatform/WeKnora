<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { waitForNimiShell, type NimiAppSessionSnapshot, type NimiShellElement } from '@nimiplatform/app-shell'
import icon from '../../../assets/app-icon.png'
import { useWebShell } from './business-fetch'

const props = defineProps<{
  carrier: 'desktop' | 'web'
  prepareWorkspace?: () => Promise<void>
}>()

const nativeWindows = props.carrier === 'desktop' && navigator.platform.startsWith('Win')
const shellRef = shallowRef<NimiShellElement | null>(null)
const snapshot = shallowRef<NimiAppSessionSnapshot | null>(null)
const zh = navigator.language.toLowerCase().startsWith('zh')
const t = (en: string, cn: string) => (zh ? cn : en)

const connected = computed(() => snapshot.value?.runtime.status === 'connected')
const viewKey = computed(
  () =>
    snapshot.value?.webView?.viewKey ??
    (snapshot.value?.runtime.status === 'connected' ? snapshot.value.runtime.scope.viewKey : null),
)
const showRetry = computed(
  () => Boolean(viewKey.value) && snapshot.value?.runtime.status === 'disconnected',
)

const product = ref<HTMLElement>()
const issue = ref('')
const attempt = ref(0)
const opening = ref(false)
const workspaceOpen = ref(false)
let generation = 0
let unmount: (() => void) | undefined
let detachShell: (() => void) | undefined
let detachWebShell: (() => void) | undefined
const shellAbort = new AbortController()

function errorMessage(error: unknown) {
  return error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error)
}

function openModels(event?: Event) {
  const detail = event instanceof CustomEvent ? (event.detail as { slotId?: string } | undefined) : undefined
  shellRef.value?.openModelDrawer(detail?.slotId || 'main')
}

function reconnect() {
  issue.value = ''
  void shellRef.value?.session?.connectRuntime().catch((error: unknown) => {
    issue.value = errorMessage(error)
  })
}

watch(
  [viewKey, attempt, product],
  async ([key]) => {
    const id = ++generation
    unmount?.()
    unmount = undefined
    workspaceOpen.value = false
    issue.value = ''
    opening.value = Boolean(key)
    if (!key || !product.value) return
    const container = document.createElement('div')
    container.style.height = '100%'
    product.value.replaceChildren(container)
    try {
      await props.prepareWorkspace?.()
      if (id !== generation) return
      const { mountWeKnora } = await import('../mount')
      if (id !== generation) return
      const release = await mountWeKnora(container)
      if (id === generation) {
        unmount = release
        workspaceOpen.value = true
      } else {
        release()
      }
    } catch (error) {
      if (id === generation) issue.value = errorMessage(error)
    } finally {
      if (id === generation) opening.value = false
    }
  },
  { flush: 'post' },
)

onMounted(() => {
  window.addEventListener('weknora-model-settings', openModels)
  void waitForNimiShell({ signal: shellAbort.signal })
    .then((shell) => {
      if (shellAbort.signal.aborted) return
      shellRef.value = shell
      const sync = () => {
        snapshot.value = shell.snapshot
      }
      sync()
      if (props.carrier === 'web') {
        detachWebShell = useWebShell(shell)
      }
      shell.addEventListener('nimi:scope-change', sync)
      shell.addEventListener('nimi:state-change', sync)
      detachShell = () => {
        shell.removeEventListener('nimi:scope-change', sync)
        shell.removeEventListener('nimi:state-change', sync)
      }
    })
    .catch((error: unknown) => {
      if (!shellAbort.signal.aborted) issue.value = errorMessage(error)
    })
})

onBeforeUnmount(() => {
  shellAbort.abort()
  window.removeEventListener('weknora-model-settings', openModels)
  detachWebShell?.()
  detachShell?.()
  generation++
  unmount?.()
})
</script>
<template>
  <div class="carrier">
    <header class="topbar" :class="{ 'native-controls': nativeWindows }">
      <div class="brand">
        <img :src="icon" alt="" width="27" height="27" />
        <strong>WeKnora</strong>
      </div>
      <div class="controls">
        <nimi-model-pill slot-id="main"></nimi-model-pill>
        <nimi-status-pill variant="compact" align="end"></nimi-status-pill>
      </div>
    </header>
    <div v-if="viewKey && !connected" class="notice" role="status">
      {{ t('Your draft stays here. Sending will resume when your PC reconnects.', '草稿会保留在此处，重新连接电脑后即可发送。') }}
      <button v-if="showRetry" type="button" @click="reconnect">{{ t('Reconnect', '重新连接') }}</button>
    </div>
    <div v-if="viewKey && (issue || opening)" class="workspace-status" role="status">
      <strong>{{ opening ? t('Opening your library…', '正在打开知识库…') : t('Your PC workspace is unavailable', '电脑上的知识库暂不可用') }}</strong>
      <p v-if="issue">{{ issue }}</p>
      <button v-if="issue && connected && !workspaceOpen" type="button" @click="attempt++">
        {{ t('Open workspace again', '重新打开知识库') }}
      </button>
    </div>
    <div v-if="!viewKey" class="waiting" role="status">
      {{
        props.carrier === 'web'
          ? t('Sign in with Nimi and connect to the PC that holds your library…', '请登录 Nimi 并连接保存知识库的电脑…')
          : t('Waiting for Nimi local runtime…', '正在等待 Nimi 本地运行时连接…')
      }}
    </div>
    <section v-show="viewKey" ref="product" class="product"></section>
  </div>
</template>
<style scoped>
:global(body) {
  margin: 0;
  overflow-x: clip;
}
.topbar.native-controls {
  padding-right: 145px;
}
.carrier {
  --ink: var(--td-text-color-primary, #202e2a);
  --paper: var(--td-bg-color-container, #fff);
  --line: var(--td-border-level-1-color, #cdd7d1);
  height: 100dvh;
  display: flex;
  flex-direction: column;
  color: var(--ink);
  background: var(--td-bg-color-page, #f2f6f3);
  font: 15px/1.5 system-ui, sans-serif;
}
.carrier :is(button, a):focus-visible {
  outline: 3px solid #268566;
  outline-offset: 3px;
}
button {
  font: inherit;
  color: inherit;
  cursor: pointer;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 7px;
  padding: 0.42rem 0.8rem;
}
button:disabled {
  cursor: default;
  opacity: 0.55;
}
.brand img {
  display: block;
  border-radius: 18%;
}
.topbar {
  height: 48px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 16px;
  background: var(--paper);
  border-bottom: 1px solid var(--line);
  z-index: 15;
}
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-right: auto;
}
.controls {
  display: flex;
  align-items: center;
  gap: 8px;
}
.notice,
.workspace-status {
  padding: 12px 16px;
  background: var(--paper);
  border-bottom: 1px solid var(--line);
}
.workspace-status {
  max-width: 540px;
  margin: 12vh auto 0;
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 24px;
}
.workspace-status p {
  margin: 8px 0 14px;
}
.waiting {
  margin: 12vh auto 0;
  padding: 18px 24px;
  max-width: 520px;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 12px;
}
.product {
  flex: 1;
  min-height: 0;
  position: relative;
}
@media (prefers-color-scheme: dark) {
  :root:not([theme-mode='light']) .carrier {
    --ink: #e3ece7;
    --paper: #202722;
    --line: #414e45;
    background: #171d19;
  }
}
</style>
