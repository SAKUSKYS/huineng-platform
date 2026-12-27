<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { MapPin, Pin, RefreshCw, Search } from 'lucide-vue-next'
import type { Point } from './model'
import { calculatedHref, date, fmt, sourceName, trendHref, useCalculatedReadings } from './useCalculatedReadings'
import SearchHit from './SearchHit.vue'
import './calculatedRead.css'

const props = defineProps<{
  points: Point[]; telemetryError: boolean; boardId?: string; choosing?: boolean
  device?: string; equipment?: string[]; point?: string
}>()
const emit = defineEmits<{ pick: [id:string]; close: [] }>()
const twin = computed(() => props.boardId === undefined)
const pinned = ref<string[]>([])
const localError = ref(false)
const scoped = ref(true)
const opened = () => twin.value || !!props.choosing || pinned.value.length > 0
const { catalog, owner, pending, failure, query, items, visible, sources, history, lost, reason, refresh } = useCalculatedReadings(props, opened)
const key = computed(() => 'huineng.calc-cards.v1.' + owner.value + '.' + props.boardId)

// A local board option, deliberately separate from layouts that reference physical point ids.
watch(key, value => {
  if (twin.value) return
  localError.value = false
  try {
    const data = JSON.parse(localStorage.getItem(value) || '[]')
    pinned.value = Array.isArray(data) ? [...new Set<string>(data.filter(id => typeof id === 'string' && /^calc-[a-f0-9]{32}$/.test(id)))] : []
  } catch {
    pinned.value = []
    localError.value = true
  }
}, { immediate:true, flush:'sync' })
watch(() => props.choosing, () => { query.value = '' })
watch(() => props.device, () => { scoped.value = true; query.value = '' })
function persist(ids: string[]) {
  pinned.value = ids
  try {
    if (ids.length) localStorage.setItem(key.value, JSON.stringify(ids))
    else localStorage.removeItem(key.value)
    localError.value = false
  } catch { localError.value = true }
}
const allowedPins = computed(() => pinned.value.filter(id => items.value.some(p => p.id === id)))
const missing = computed(() => catalog.value && !failure.value ? pinned.value.length - allowedPins.value.length : 0)
const list = computed(() => {
  if (twin.value) return !props.device || !scoped.value ? visible.value :
    visible.value.filter(p => p.inputs.some(i => i.pointId.startsWith(props.device + '.')))
  if (props.choosing) return visible.value
  return allowedPins.value.flatMap(id => items.value.find(p => p.id === id) ?? [])
})
function toggle(id: string) {
  persist(pinned.value.includes(id) ? pinned.value.filter(i => i !== id) : [...pinned.value, id])
}
function canLocate(id: string) {
  return sources.value.has(id) && props.equipment?.includes(id.split('.')[0])
}
</script>

<template>
  <aside v-if="opened()" class="calc-read" :class="twin ? 'twin-readings cr-twin' : 'cr-board'" aria-label="虚拟测点">
    <div class="cr-tools">
      <h2>虚拟测点 <small>{{ list.length }}</small></h2>
      <template v-if="twin || choosing">
        <label class="cr-search"><Search :size="15" />
          <input v-model="query" type="search" aria-label="查找虚拟测点" placeholder="名称、来源或公式" />
        </label>
        <label v-if="twin && device"><input v-model="scoped" type="checkbox" />当前设备</label>
        <small v-if="choosing">本机固定 {{ pinned.length }} 项</small>
        <a :href="calculatedHref()">目录</a>
      </template>
      <button type="button" class="button outline" title="刷新虚拟测点" aria-label="刷新虚拟测点" :disabled="pending" @click="refresh"><RefreshCw :size="15" /></button>
      <button v-if="choosing" type="button" class="button primary" @click="emit('close')">完成</button>
    </div>
    <p v-if="failure" class="cr-bad" role="alert">{{ failure }}</p>
    <p v-if="localError" class="cr-bad" role="status">浏览器未保存本次固定项</p>
    <p v-if="missing" class="cr-bad" role="status">{{ missing }} 项已删除或不可见
      <button v-if="choosing" type="button" class="button outline" @click="persist(allowedPins)">清理失效固定项</button>
    </p>
    <div v-if="list.length" class="cr-cards">
      <article v-for="p in list" :key="p.id" class="business-surface">
        <div class="cr-caption">
          <a :href="calculatedHref(p.id)"><SearchHit :text="p.name" :query="query" /></a>
          <button type="button" v-if="choosing" class="button outline" :aria-pressed="pinned.includes(p.id)" @click="toggle(p.id)">
            <Pin :size="14" />{{ pinned.includes(p.id) ? '取消固定' : '固定' }}
          </button>
          <a v-else-if="history" :href="trendHref(p.id)">趋势</a>
        </div>
        <strong :class="{ 'cr-bad':reason(p) }">{{ reason(p) || fmt(p.value) }} <small v-if="!reason(p)">{{ p.unit }}</small></strong>
        <code>{{ p.formula }}</code>
        <small>{{ sourceName(p) }} · V{{ p.version }}</small>
        <small>最近接收 {{ date(p.lastReceivedAt) }}</small>
        <div v-if="twin" class="cr-locate">
          <component v-for="src in p.inputs" :key="src.pointId" :is="canLocate(src.pointId) ? 'button' : 'span'"
            :type="canLocate(src.pointId) ? 'button' : undefined" :aria-pressed="canLocate(src.pointId) ? point === src.pointId : undefined"
            :title="src.pointId" @click="canLocate(src.pointId) && emit('pick',src.pointId)">
            <MapPin v-if="canLocate(src.pointId)" :size="14" />
            {{ sources.get(src.pointId)?.device }} · {{ sources.get(src.pointId)?.name || src.pointId }}
            <b>{{ lost || src.stale || sources.get(src.pointId)?.quality === 'stale' ? '—' : fmt(src.value) + ' ' + src.unit }}</b>
          </component>
        </div>
      </article>
    </div>
    <p v-else-if="!failure && !missing" class="cr-empty">{{ !catalog ? '读取中…' : !items.length ? '暂无虚拟测点' :
      query || !twin ? '无匹配测点' : '当前设备未关联虚拟测点' }}</p>
  </aside>
</template>
