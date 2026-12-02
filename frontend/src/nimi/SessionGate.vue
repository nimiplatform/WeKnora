<script setup lang="ts">
import ModelSettings from './ModelSettings.vue'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { NimiAppSession } from '@nimiplatform/kit/core/app-session'

const props = defineProps<{
  session: NimiAppSession
  openModels?: () => Promise<void>
  prepareWorkspace?: () => Promise<void>
}>()
const snapshot = shallowRef(props.session.getSnapshot())
const unsubscribe = props.session.subscribe(() => {
  snapshot.value = props.session.getSnapshot()
})
const issue = ref('')
const showModels = ref(false)
const zh = navigator.language.toLowerCase().startsWith('zh')
const t = (en: string, cn: string) => (zh ? cn : en)
const connected = computed(() => snapshot.value.runtime.status === 'connected')
const viewKey = computed(
  () =>
    snapshot.value.webView?.viewKey ??
    (snapshot.value.runtime.status === 'connected' ? snapshot.value.runtime.scope.viewKey : null),
)
const product = ref<HTMLElement>()
let generation = 0
let unmount: (() => void) | undefined

async function act(run: () => Promise<unknown>) {
  issue.value = ''
  try {
    await run()
  } catch (e) {
    issue.value = e && typeof e === 'object' && 'message' in e ? String(e.message) : String(e)
  }
}
async function models() {
  const runtime = snapshot.value.runtime
  if (runtime.status !== 'connected') return
  showModels.value = true
}
const attempt = ref(0)
watch(
  [viewKey, attempt],
  async ([key]) => {
    const id = ++generation
    unmount?.()
    unmount = undefined
    showModels.value = false
    if (!key || !product.value) return
    const container = document.createElement('div')
    container.style.height = '100%'
    product.value.replaceChildren(container)
    await act(async () => {
      await props.prepareWorkspace?.()
      const { mountWeKnora } = await import('../mount')
      if (id !== generation) return
      const release = await mountWeKnora(container)
      if (id === generation) unmount = release
      else release()
    })
  },
  { flush: 'post' },
)
const showSettings = () => {
  void act(models)
}
onMounted(() => {
  window.addEventListener('weknora-model-settings', showSettings)
  void act(() => props.session.start())
})
onBeforeUnmount(() => {
  window.removeEventListener('weknora-model-settings', showSettings)
  generation++
  unsubscribe()
  unmount?.()
})
const account = props.session.account
function openAccount() {
  return account.kind === 'app-session' ? account.signIn() : account.openAccountOwner()
}
</script>
<template>
  <div class="carrier">
    <header>
      <strong>WeKnora</strong>
      <span>{{
        connected ? t('Connected to PC', '已连接主 PC') : t('PC disconnected', '主 PC 未连接')
      }}</span>
      <button v-if="connected" @click="act(models)">{{ t('Model settings', '模型设置') }}</button>
      <button
        v-else-if="snapshot.identity.status === 'signed-in'"
        @click="act(() => session.connectRuntime())"
      >
        {{ t('Connect PC', '连接主 PC') }}
      </button>
      <button v-else-if="account.kind === 'app-session'" @click="act(openAccount)">
        {{ t('Sign in to Nimi', '登录 Nimi') }}
      </button>
      <button v-else @click="act(openAccount)">{{ t('Open Nimi Home', '打开 Nimi Home') }}</button>
    </header>
    <p v-if="issue || snapshot.issue" role="alert">
      {{ issue || snapshot.issue?.message }}
      <button v-if="issue && connected && !unmount" @click="attempt++">
        {{ t('Reopen workspace', '重新打开知识库') }}
      </button>
    </p>
    <section v-if="!viewKey" class="welcome">
      <h1>WeKnora</h1>
      <p>
        {{
          t(
            'Connect to your PC to open your knowledge bases and ask questions about your documents.',
            '连接你的主 PC，即可打开知识库、查阅文档并提问。',
          )
        }}
      </p>
    </section>
    <section ref="product" v-show="viewKey" class="product"></section>
    <ModelSettings
      v-if="showModels && snapshot.runtime.status === 'connected'"
      :scope="snapshot.runtime.scope"
      :open-home="openModels"
      @close="showModels = false"
    />
  </div>
</template>
<style scoped>
.carrier {
  height: 100dvh;
  display: flex;
  flex-direction: column;
  font-family: system-ui, sans-serif;
  color: var(--td-text-color-primary, #243126);
  background: var(--td-bg-color-page, #fafbf8);
}
header {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.6rem 1rem;
  background: var(--td-bg-color-container, #fff);
  border-bottom: 1px solid #9aa99d55;
}
header strong {
  margin-right: auto;
}
button {
  font: inherit;
  color: inherit;
  border: 1px solid #9aa99d;
  border-radius: 0.4rem;
  background: transparent;
  padding: 0.35rem 0.75rem;
  cursor: pointer;
}
.welcome {
  width: min(34rem, 85vw);
  margin: 15vh auto;
}
.product {
  flex: 1;
  min-height: 0;
  position: relative;
}
dialog {
  z-index: 10;
  max-height: 70vh;
  overflow: auto;
  border: 1px solid #9aa99d;
  max-width: 28rem;
  padding: 1rem;
}
</style>
