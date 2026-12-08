<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { post } from '@/utils/request'

const props = defineProps<{ knowledgeBaseId: string }>()
const emit = defineEmits<{ open: [knowledgeId: string] }>()
const { locale } = useI18n()
const text = (en: string, zh: string) => (locale.value.startsWith('zh') ? zh : en)
interface Hit {
  id: string
  knowledge_id: string
  knowledge_title?: string
  content: string
}
const file = ref<File>()
const query = ref('')
const results = ref<Hit[]>()
const busy = ref(false)
const issue = ref('')
const ranking = ref('')
const dialog = ref<HTMLDialogElement>()
let active: AbortController | undefined
const title = () => text('Find similar images', '以图搜图')
function reset() {
  active?.abort()
  active = undefined
  busy.value = false
  issue.value = ''
  results.value = undefined
  ranking.value = ''
  file.value = undefined
  query.value = ''
}
watch(
  () => props.knowledgeBaseId,
  () => {
    reset()
    dialog.value?.close()
  },
)
onBeforeUnmount(reset)
function preview(content: string) {
  return content
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .trim()
    .slice(0, 150)
}
function open() {
  reset()
  dialog.value?.showModal()
}
function openHit(hit: Hit) {
  dialog.value?.close()
  emit('open', hit.knowledge_id)
}
function choose(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0]
  results.value = undefined
}
async function search() {
  if (!file.value) return
  active?.abort()
  const call = new AbortController()
  active = call
  busy.value = true
  issue.value = ''
  ranking.value = ''
  results.value = undefined
  try {
    if (file.value.size > 8 * 1024 * 1024)
      throw new Error(text('Choose an image smaller than 8 MiB.', '请选择小于 8 MiB 的图片。'))
    const reader = new FileReader()
    const data = await new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file.value!)
    })
    call.signal.throwIfAborted()
    const response = await post<{
      data: Hit[]
      meta?: { rerank?: { outcome: string; images_scored?: number; error?: string } }
    }>(
      '/api/v1/knowledge-search',
      {
        knowledge_base_id: props.knowledgeBaseId,
        query_image: data,
        query: query.value.trim(),
        rerank: { enabled: Boolean(query.value.trim()) },
      },
      { signal: call.signal },
    )
    call.signal.throwIfAborted()
    results.value = response.data
    if (query.value.trim()) {
      const r = response.meta?.rerank
      ranking.value = r?.images_scored
        ? text('Images scored by the reranker', '重排模型已评分的图片') + ' · ' + r.images_scored
        : text(
            'Showing retrieval matches. Images received no reranking scores.',
            '重排模型没有返回图片分数，以下按检索顺序显示。',
          )
      if (r?.error) ranking.value += ' ' + r.error
    }
  } catch (e) {
    if (!call.signal.aborted) issue.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (active === call) busy.value = false
  }
}
</script>
<template>
  <t-button variant="outline" @click="open">{{ title() }}</t-button>
  <dialog ref="dialog" @close="reset" :aria-label="title()">
    <form @submit.prevent="search">
      <h3>{{ title() }}</h3>
      <label
        >{{ text('Query image', '查询图片')
        }}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="choose"
      /></label>
      <label
        >{{ text('Optional text to rerank matches', '按文字重排结果（选填）')
        }}<input v-model="query" type="text"
      /></label>
      <div class="buttons">
        <t-button variant="outline" @click="dialog?.close()">{{ text('Close', '关闭') }}</t-button
        ><t-button type="submit" :disabled="!file || busy" :loading="busy">{{
          text('Search', '搜索')
        }}</t-button>
      </div>
      <p v-if="issue" role="alert">{{ issue }}</p>
      <p v-if="ranking" role="status">{{ ranking }}</p>
      <section v-if="results" aria-live="polite">
        <p>{{ text('Matches', '匹配结果') }} · {{ results.length }}</p>
        <button
          v-for="hit in results"
          :key="hit.id"
          class="hit"
          type="button"
          @click="openHit(hit)"
        >
          {{ hit.knowledge_title || text('Open source document', '打开来源文档')
          }}<small>{{ preview(hit.content) }}</small>
        </button>
      </section>
    </form>
  </dialog>
</template>
<style scoped>
dialog {
  position: fixed;
  inset: 0;
  margin: auto;
  border: 1px solid var(--td-border-level-1-color);
  border-radius: 12px;
  padding: 20px;
  width: min(460px, 90vw);
  max-height: 75vh;
  overflow: auto;
  background: var(--td-bg-color-container);
  color: var(--td-text-color-primary);
}
dialog::backdrop {
  background: #151b1766;
}
form,
label {
  display: grid;
  gap: 8px;
}
form {
  gap: 14px;
}
h3,
p {
  margin: 0;
}
input {
  font: inherit;
  max-width: 100%;
  padding: 0.4rem;
}
.buttons {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.hit {
  display: grid;
  text-align: left;
  width: 100%;
  gap: 4px;
  padding: 8px;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.hit:hover {
  background: var(--td-bg-color-secondarycontainer);
}
small {
  color: var(--td-text-color-secondary);
}
</style>
