<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { waitForNimiShell, type NimiCenterTarget, type NimiShellElement } from '@nimiplatform/app-shell'
import { useWebShell } from './business-fetch'
import { businessViewSignal, clearBusinessViewState } from './account-binding'
import { createSessionLifecycleController, type SessionLifecycleState } from './lifecycle'

const props = defineProps<{
  carrier: 'desktop' | 'web'
  prepareWorkspace?: () => Promise<void>
}>()

const lifecycleState = shallowRef<SessionLifecycleState | null>(null)
const shellRef = shallowRef<NimiShellElement | null>(null)
const zh = navigator.language.toLowerCase().startsWith('zh')
const t = (en: string, cn: string) => (zh ? cn : en)

const connected = computed(() => lifecycleState.value?.connected ?? false)
const viewKey = computed(() => lifecycleState.value?.activeViewKey ?? null)
const webGateState = computed(() => lifecycleState.value?.webGateState ?? 'checking')
const waitingCopy = computed(() => {
  if (props.carrier !== 'web') {
    if (webGateState.value === 'revoked') {
      return {
        title: t('Session paused or revoked', '会话已暂停或撤销'),
        detail: t(
          'Re-authorize this WeKnora workspace in Nimi Home to continue.',
          '请在 Nimi Home 中重新授权此 WeKnora 工作区后继续。',
        ),
        centerTarget: { section: 'account' } as NimiCenterTarget,
        actionLabel: t('Open Nimi Center', '打开 Nimi 中心'),
      }
    }
    return {
      title: t('Connecting to your library…', '正在连接知识库…'),
      detail: '',
      centerTarget: null,
      actionLabel: '',
    }
  }
  switch (webGateState.value) {
    case 'revoked':
      return {
        title: t('Workspace access paused or revoked', '工作区访问已暂停或撤销'),
        detail: t(
          'Your browser no longer has access to this PC workspace. Sign in again or re-approve in Nimi Home.',
          '当前浏览器已失去此电脑工作区的访问权限，请重新登录或在 Nimi Home 中重新授权。',
        ),
        centerTarget: { section: 'account' } as NimiCenterTarget,
        actionLabel: t('Open Nimi Center', '打开 Nimi 中心'),
      }
    case 'pc-offline':
      return {
        title: t('Signed in with Nimi · PC offline', '已登录 Nimi · 电脑未在线'),
        detail: t(
          'Your Nimi account is signed in, but the PC holding your WeKnora library is currently offline or disconnected.',
          '你已登录 Nimi 账号，但保存 WeKnora 知识库的电脑当前离线或未连接。',
        ),
        centerTarget: { section: 'overview' } as NimiCenterTarget,
        actionLabel: t('Reconnect PC in Nimi Center', '在 Nimi 中心连接电脑'),
      }
    case 'app-not-running':
      return {
        title: t('Signed in with Nimi · Open WeKnora on your PC', '已登录 Nimi · 请在电脑上打开 WeKnora'),
        detail: t(
          'Your PC is online, but WeKnora is not running there yet. Open WeKnora on your PC and keep it running.',
          '你的电脑已在线，但电脑端 WeKnora 尚未运行。请在电脑上打开并保持 WeKnora 运行。',
        ),
        centerTarget: { section: 'overview' } as NimiCenterTarget,
        actionLabel: t('Check connection in Nimi Center', '在 Nimi 中心查看连接'),
      }
    case 'connecting':
      return {
        title: t('Signed in with Nimi · Connecting to your PC…', '已登录 Nimi · 正在连接你的电脑…'),
        detail: t(
          'Waiting for your connected PC workspace to respond.',
          '正在等待已连接电脑上的知识库工作区响应。',
        ),
        centerTarget: null,
        actionLabel: '',
      }
    default:
      return {
        title: t('Sign in with Nimi to access your library', '登录 Nimi 以访问你的知识库'),
        detail: t(
          'Private knowledge bases stay on your PC and require signing in with Nimi before connecting.',
          '私有知识库保存在你的电脑上，需要先登录 Nimi 并完成授权连接。',
        ),
        centerTarget: null,
        actionLabel: '',
      }
  }
})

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

function openCenter(target: NimiCenterTarget | null) {
  if (!target) return
  shellRef.value?.openCenter(target)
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
      const release = await mountWeKnora(container, businessViewSignal(key))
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
  void waitForNimiShell({ signal: shellAbort.signal })
    .then((shell) => {
      if (shellAbort.signal.aborted) return
      shellRef.value = shell
      // Bind Web storage & tunnel fetch before updating SessionGate's reactive viewKey
      // so businessViewSignal(key) is ready before mountWeKnora runs.
      if (props.carrier === 'web') {
        detachWebShell = useWebShell(shell)
      }
      const controller = createSessionLifecycleController({
        carrier: props.carrier,
        onClearPrivateCaches: props.carrier === 'desktop' ? clearBusinessViewState : undefined,
        onUpdate: (nextState) => {
          lifecycleState.value = nextState
        },
      })
      const unbindShell = controller.bindShell(shell)
      const refreshTunnel = () => controller.refreshTunnelStatus(shell.tunnelStatus ?? null)
      shell.ownerDocument?.defaultView?.addEventListener('focus', refreshTunnel)
      detachShell = () => {
        shell.ownerDocument?.defaultView?.removeEventListener('focus', refreshTunnel)
        unbindShell()
      }
    })
    .catch((error: unknown) => {
      if (!shellAbort.signal.aborted) issue.value = errorMessage(error)
    })
})

onBeforeUnmount(() => {
  shellAbort.abort()
  detachShell?.()
  detachWebShell?.()
  shellRef.value = null
  generation++
  unmount?.()
})
</script>
<template>
  <div class="carrier">
    <div v-if="viewKey && (issue || opening)" class="workspace-status" role="status">
      <strong>{{ opening ? t('Opening your library…', '正在打开知识库…') : t('Your PC workspace is unavailable', '电脑上的知识库暂不可用') }}</strong>
      <p v-if="issue">{{ issue }}</p>
      <button v-if="issue && connected && !workspaceOpen" type="button" @click="attempt++">
        {{ t('Open workspace again', '重新打开知识库') }}
      </button>
    </div>
    <div v-if="!viewKey" class="waiting" role="status" :data-gate-state="webGateState">
      <strong>{{ waitingCopy.title }}</strong>
      <p v-if="waitingCopy.detail">{{ waitingCopy.detail }}</p>
      <button
        v-if="waitingCopy.centerTarget && waitingCopy.actionLabel"
        type="button"
        @click="openCenter(waitingCopy.centerTarget)"
      >
        {{ waitingCopy.actionLabel }}
      </button>
    </div>
    <section v-show="viewKey" ref="product" class="product"></section>
  </div>
</template>
<style scoped>
:global(body) {
  margin: 0;
  overflow-x: clip;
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
.workspace-status {
  max-width: 540px;
  margin: 12vh auto 0;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 24px;
}
.workspace-status p,
.waiting p {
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
