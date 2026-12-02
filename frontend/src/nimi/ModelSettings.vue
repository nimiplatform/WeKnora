<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { NimiAppScope } from '@nimiplatform/kit/core/app-session'
import {
  createNimiCloudAIConfigCapabilityIntent,
  createNimiLocalAIConfigCapabilityIntent,
  type NimiAIConfigSnapshot,
  type NimiPortableAppAIConfigIntent,
} from '@nimiplatform/kit/core/sdk-contract'

const props = defineProps<{ scope: NimiAppScope; openHome?: () => Promise<void> }>()
const emit = defineEmits<{ close: [] }>()
const zh = navigator.language.startsWith('zh')
const t = (en: string, cn: string) => (zh ? cn : en)
const capabilities = [
  ['text.generate', t('Answers and document images', '问答与图文理解')],
  ['text.embed', t('Semantic search', '语义检索')],
  ['text.rerank', t('Document reranking', '文档重排')],
  ['audio.transcribe', t('Audio transcription', '音频转写')],
]
const capability = ref('text.generate')
const config = shallowRef<NimiAIConfigSnapshot>()
const choices = shallowRef<{ label: string; intent: NimiPortableAppAIConfigIntent }[]>([])
const choice = ref(-1),
  search = ref(''),
  busy = ref(false),
  error = ref('')
const dialog = ref<HTMLDialogElement>()
const current = computed(() =>
  config.value?.effectiveSelections.find((v) => v.capabilityContract === capability.value),
)
const visible = computed(() =>
  choices.value
    .map((v, i) => ({ ...v, i }))
    .filter((v) => v.label.toLowerCase().includes(search.value.toLowerCase())),
)
let generation = 0
async function load() {
  const own = ++generation,
    slot = capability.value,
    client = props.scope.client.aiConfig
  error.value = ''
  busy.value = true
  choice.value = -1
  search.value = ''
  choices.value = []
  try {
    const [snapshot, local, cloud] = await Promise.all([
      client.get(),
      client.listOptions({ kind: 'local-loadouts', capabilityContract: slot }),
      client.listOptions({ kind: 'cloud-connectors', capabilityContract: slot }),
    ])
    const options: { label: string; intent: NimiPortableAppAIConfigIntent }[] = []
    if (local.kind === 'local-loadouts' && local.options.some((o) => o.state === 'ready'))
      options.push({
        label:
          t('Use the selected on-device model', '使用本机所选模型') +
          ' · ' +
          local.options
            .filter((o) => o.state === 'ready')
            .map((o) => o.label)
            .join(' / '),
        intent: createNimiLocalAIConfigCapabilityIntent({ capabilityContract: slot }),
      })
    if (cloud.kind === 'cloud-connectors')
      for (const connector of cloud.options) {
        if (connector.state !== 'ready') continue
        const targets = await client.listOptions({
          kind: 'cloud-targets',
          capabilityContract: slot,
          connectorRef: connector.connectorRef,
        })
        if (targets.kind === 'cloud-targets')
          for (const target of targets.options)
            if (target.state === 'ready')
              options.push({
                label:
                  connector.label +
                  ' · ' +
                  target.label +
                  (target.supportedFeatures.includes('input.image')
                    ? ' · ' + t('Image input', '支持图片')
                    : ''),
                intent: createNimiCloudAIConfigCapabilityIntent({
                  capabilityContract: slot,
                  connectorRef: connector.connectorRef,
                  implementation: target.implementation,
                  providerModelTarget: target.providerModelTarget,
                }),
              })
      }
    props.scope.signal.throwIfAborted()
    if (own === generation) {
      choices.value = options
      config.value = snapshot
    }
  } catch (e) {
    if (own === generation) error.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (own === generation) busy.value = false
  }
}
async function save() {
  const slot = capability.value,
    snapshot = config.value,
    option = choices.value[choice.value]
  if (!snapshot || !option) return
  busy.value = true
  error.value = ''
  try {
    const old = snapshot.config?.capabilities ?? [],
      previous = old.find((x) => x.capabilityContract === slot)
    const next = previous ? { ...previous, route: option.intent.route } : option.intent
    const result = await props.scope.client.aiConfig.overwrite({
      expectedRevision: snapshot.revision,
      capabilities: [...old.filter((x) => x.capabilityContract !== slot), next],
    })
    props.scope.signal.throwIfAborted()
    if (result.outcome !== 'committed') {
      await load()
      throw new Error(
        t('Settings changed. Review the current selection.', '模型设置已变化，请检查后再保存。'),
      )
    }
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
onMounted(() => {
  dialog.value?.showModal()
  void load()
})
onBeforeUnmount(() => generation++)
</script>
<template>
  <dialog ref="dialog" @cancel.prevent="emit('close')" aria-labelledby="model-title">
    <form @submit.prevent="save">
      <h2 id="model-title">{{ t('Model settings', '模型设置') }}</h2>
      <label
        >{{ t('Task', '任务')
        }}<select v-model="capability" @change="load">
          <option v-for="[key, label] of capabilities" :key="key" :value="key">{{ label }}</option>
        </select></label
      >
      <p v-if="current">
        {{ t('Current selection', '当前设置') }} ·
        {{
          current.resource?.oneofKind === 'cloud'
            ? current.resource.cloud.target.label
            : current.resource?.oneofKind === 'local'
              ? current.resource.local.label
              : current.state
        }}
      </p>
      <label>{{ t('Search models', '搜索模型') }}<input v-model="search" type="search" /></label>
      <div class="choices" role="radiogroup" :aria-label="t('Available models', '可用模型')">
        <p v-if="busy">{{ t('Loading…', '加载中…') }}</p>
        <label v-for="v of visible" :key="v.i"
          ><input type="radio" v-model="choice" :value="v.i" />{{ v.label }}</label
        >
        <p v-if="!busy && !visible.length">
          {{
            t(
              'No matching model. Configure a model for this task in Nimi Home.',
              '没有匹配的模型。请先在 Nimi Home 为此项任务配置模型。',
            )
          }}
        </p>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <footer>
        <button v-if="openHome" type="button" @click="openHome">{{ t('Open Home', '打开 Home') }}</button
        ><button type="button" @click="emit('close')">{{ t('Close', '关闭') }}</button
        ><button :disabled="choice < 0 || busy">{{ t('Save model', '保存模型') }}</button>
      </footer>
    </form>
  </dialog>
</template>
<style scoped>
dialog {
  width: min(32rem, 90vw);
  padding: 1.25rem;
  border: 1px solid #a6b7aa;
  border-radius: 0.7rem;
  background: var(--td-bg-color-container, #fff);
  color: var(--td-text-color-primary, #243126);
}
dialog::backdrop {
  background: #10201666;
}
form {
  display: grid;
  gap: 0.75rem;
  max-height: 78vh;
}
h2,
p {
  margin: 0;
}
label {
  display: flex;
  align-items: center;
  gap: 0.7rem;
}
select,
input[type='search'] {
  flex: 1;
  min-width: 0;
  padding: 0.4rem;
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  flex-wrap: wrap;
}
button {
  padding: 0.45rem 0.7rem;
  font: inherit;
  cursor: pointer;
}
.choices {
  overflow: auto;
  max-height: 32vh;
  min-height: 3rem;
}
.choices label {
  padding: 0.45rem 0.25rem;
}
</style>
