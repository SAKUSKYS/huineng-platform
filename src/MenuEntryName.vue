<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { Check, Pencil } from 'lucide-vue-next'
import { normalizeMenuName } from './menuPreferences'
import SearchHit from './SearchHit.vue'

const props = defineProps<{ original: string; name: string; query: string; group?: boolean; toggleId?: string }>()
const emit = defineEmits<{ rename: [name: string] }>()
const field = ref<HTMLInputElement>()
const pencil = ref<HTMLButtonElement>()
const editing = ref(false)
const draft = ref('')
async function start() {
  draft.value = props.name
  editing.value = true
  await nextTick()
  field.value?.select()
}
function finish(commit: boolean, focus = true) {
  if (!editing.value) return
  editing.value = false
  if (commit) emit('rename', normalizeMenuName(draft.value) || props.original)
  if (focus) void nextTick(() => pencil.value?.focus())
}
</script>

<template>
  <div class="entry-name" :class="{ group }">
    <template v-if="editing">
      <input ref="field" v-model="draft" :aria-label="group ? '分组名称' : '入口名称'" :placeholder="original"
        maxlength="16" title="最多 16 个字，留空恢复原名" @blur="finish(true, false)"
        @keydown.enter="!$event.isComposing && finish(true)" @keydown.esc.stop="!$event.isComposing && finish(false)" />
      <button type="button" aria-label="确认名称" title="确认名称" @mousedown.prevent @click="finish(true)"><Check :size="16"/></button>
    </template>
    <template v-else>
      <span>
        <label v-if="toggleId" :for="toggleId"><SearchHit :text="name" :query="query" /></label>
        <SearchHit v-else :text="name" :query="query" />
        <small v-if="name !== original">原名 <SearchHit :text="original" :query="query" /></small>
      </span>
      <button ref="pencil" type="button" :aria-label="'重命名'+original" title="重命名" @click="start"><Pencil :size="14" /></button>
    </template>
  </div>
</template>

<style scoped>
.entry-name { flex:1; display:flex; align-items:center; min-width:0; gap:4px; overflow-wrap:anywhere }
label { display:inline-flex; align-items:center; min-height:32px; cursor:pointer }
label:hover { color:var(--theme-link) }
.group { font-size:16px; font-weight:650 }
small { display:inline-block; margin-inline-start:8px; color:var(--theme-text-muted); font-size:12px; font-weight:400 }
button { flex:none; display:grid; place-items:center; width:32px; height:32px; padding:0; color:var(--theme-text-muted); border:0; border-radius:var(--business-control-radius); background:none }
button:hover,button:focus-visible { color:var(--theme-link); background:var(--theme-accent-soft) }
input { width:min(100%, 20em); min-width:0; height:32px; padding:0 8px; font:inherit; color:var(--theme-text); border:1px solid var(--theme-link); border-radius:var(--business-control-radius); background:var(--theme-bg) }
@media (pointer:coarse) { button { width:40px; height:40px } }
</style>
