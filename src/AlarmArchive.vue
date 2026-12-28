<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowRight, ChevronDown, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-vue-next'
import AlarmCapture from './AlarmCapture.vue'
import { alarmLevelNames } from './alarmLevels'
import { siteDateTime } from './energyCalendar'
import { followLink } from './navigation'
import { pointNumber } from './pointDisplay'
import { apiFetch } from './session'
import type { Point } from './model'
import type { AlarmLevel } from './useMonitoringFeed'

type RecordItem = {
  id: string; pointId: string; start: number; level: AlarmLevel; device: string
  message: string; gatewayId: string; value: number; unit: string
}
type Listing = { generatedAt: number; items: RecordItem[]; days: number; nextBefore: string | null }
defineProps<{ points: Point[]; reviewHref: (id: string) => string }>()
const days = ref(30)
const point = ref('')
const pages = ref<string[]>([''])
const refresh = ref(0)
const current = ref('')
const showList = ref(false)
const data = shallowRef<Listing>()
const pending = ref(false)
const error = ref('')
const list = ref<HTMLDivElement>()
const selected = computed(() => data.value?.items.find(item => item.id === current.value) ?? data.value?.items[0])
const params = computed(() => {
  const query = new URLSearchParams({ days: String(days.value) })
  if (point.value) query.set('point', point.value)
  const cursor = pages.value.at(-1)
  if (cursor) query.set('before', cursor)
  return query.toString()
})

function select(item: RecordItem) {
  current.value = item.id
  showList.value = false
}
watch([days, point], () => { pages.value = [''] })
watch([params, refresh], async ([query], old, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  if (query !== old?.[0]) {
    current.value = ''
    data.value = undefined
  }
  pending.value = true
  error.value = ''
  try {
    const result = await apiFetch('/api/alarm-captures?' + query, {
      cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    })
    if (controller.signal.aborted) return
    if ([401, 403, 404, 409].includes(result.status)) {
      data.value = undefined
      error.value = result.status === 401 || result.status === 403 ? '无留档访问权限' : '本站未启用告警留档'
      return
    }
    if (!result.ok) throw new Error()
    const reply = await result.json() as Listing
    if (controller.signal.aborted) return
    if (!Array.isArray(reply.items) || reply.days !== days.value || !Number.isFinite(reply.generatedAt)) throw new Error()
    data.value = reply
    if (list.value && query !== old?.[0]) list.value.scrollTop = 0
  } catch {
    if (!controller.signal.aborted) error.value = data.value ? '刷新失败 · 保留上次目录' : '留档读取失败'
  } finally {
    if (!controller.signal.aborted) pending.value = false
  }
}, { immediate: true })
</script>

<template>
  <div class="archive">
    <div class="business-surface filters">
      <div class="business-segments" role="group" aria-label="留档时段">
        <button v-for="d in [1, 7, 30]" :key="d" type="button" :aria-pressed="days === d" @click="days = d">
          {{ d === 1 ? '24 小时' : '近 ' + d + ' 天' }}
        </button>
      </div>
      <select v-model="point" aria-label="留档测点">
        <option value="">全部测点</option>
        <option v-for="item in points" :key="item.id" :value="item.id">{{ item.device }} · {{ item.name }} · {{ item.id }}</option>
      </select>
      <span v-if="error" role="alert">{{ error }}</span>
      <time v-if="data">查询于 {{ siteDateTime(data.generatedAt, true).slice(5) }}</time>
      <button class="button outline" type="button" aria-label="刷新留档目录" :disabled="pending" @click="refresh++">
        <RefreshCw :size="14" />刷新
      </button>
    </div>
    <div v-if="selected" class="workspace-grid">
      <section aria-label="留档目录" class="business-surface directory" :class="{ expanded: showList }">
        <header class="alarm-analysis-head">
          <h2>留档目录</h2>
          <button class="mobile-menu" type="button" :aria-expanded="showList" :aria-label="showList ? '收起留档目录' : '展开留档目录'"
            @click="showList = !showList">{{ selected.device }}<ChevronDown :size="15" /></button>
          <span>第 {{ pages.length }} 页</span>
        </header>
        <div ref="list" class="rows">
          <button v-for="item in data?.items" :key="item.id" type="button" :data-alarm-id="item.id"
            :aria-pressed="item.id === selected.id" @click="select(item)">
            <span class="alarm-level-tag" :data-alarm-level="item.level">{{ alarmLevelNames[item.level] }}</span>
            <time>{{ siteDateTime(item.start, true).slice(5) }}</time>
            <strong>{{ pointNumber(item.pointId, item.value) }} {{ item.unit }}</strong>
            <span class="name">{{ item.device }} · {{ item.pointId }}</span>
            <span class="message">{{ item.message }}</span>
          </button>
        </div>
        <footer v-if="pages.length > 1 || data?.nextBefore">
          <button class="button outline" type="button" :disabled="pages.length === 1 || pending" @click="pages.pop()">
            <ChevronLeft :size="14" />上一页</button>
          <button class="button outline" type="button" :disabled="!data?.nextBefore || pending"
            @click="data?.nextBefore && pages.push(data.nextBefore)">下一页<ChevronRight :size="14" /></button>
        </footer>
      </section>
      <div class="detail">
        <header class="business-surface heading">
          <div>
            <h2>{{ selected.device }} · {{ selected.message }}</h2>
            <span>{{ siteDateTime(selected.start, true) }} · {{ selected.gatewayId }}</span>
          </div>
          <a :href="reviewHref(selected.id)" @click="followLink($event, reviewHref(selected.id))">事故追忆<ArrowRight :size="15" /></a>
        </header>
        <AlarmCapture :key="selected.id" :point="selected.pointId" :trigger-at="selected.start" :alarm-id="selected.id" initial-open />
      </div>
    </div>
    <div v-else-if="!error" class="business-surface alarm-analysis-empty" role="status">
      {{ pending ? '正在查询留档…' : '所选时段暂无测点告警留档' }}
    </div>
    <button v-if="!selected && pages.length > 1 && !pending" type="button" class="button outline" @click="pages.pop()">返回上一页</button>
  </div>
</template>

<style scoped>
.archive { container-type: inline-size; display: flex; flex-direction: column; flex: 1 0 auto; min-width: 0; font-variant-numeric: tabular-nums; }
.filters, .heading, .directory footer, .heading a, .mobile-menu {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
}
.filters { padding: 8px 12px; }
.filters select { min-height: 32px; width: min(100%, 280px); }
.filters time, .rows time, .message, .heading span { font-size: 12px; color: var(--theme-text-muted); }
.filters time { margin-left: auto; }
.workspace-grid {
  display: grid; grid-template-columns: clamp(295px, 28%, 395px) minmax(0, 1fr);
  gap: var(--business-section-gap); align-items: start;
}
.workspace-grid, .archive > .alarm-analysis-empty { margin-top: var(--business-section-gap); }
.directory, .detail { min-width: 0; }
.rows { max-height: clamp(280px, 61vh, 860px); overflow: auto; }
.rows button {
  width: 100%; display: grid; grid-template-columns: auto 1fr auto; align-items: center;
  gap: 4px 8px; background: transparent; text-align: left; color: inherit; border: 0; padding: 10px 12px;
  border-bottom: 1px solid var(--business-rule); font: inherit; overflow-wrap: anywhere; cursor: pointer;
}
.rows button[aria-pressed=true], .rows button:hover { background: color-mix(in srgb, var(--theme-link) 12%, transparent); }
.rows button[aria-pressed=true] { box-shadow: inset 3px 0 var(--theme-link); }
.rows button:focus-visible { outline: 2px solid var(--theme-link); outline-offset: -2px; }
.rows strong, .heading a, .mobile-menu { color: var(--theme-link); }
.name, .message { grid-column: 1 / -1; }
.name { font-weight: 600; }
.directory footer { justify-content: space-between; padding: 8px 12px; }
.heading { margin: 0 0 var(--business-section-gap); padding: 10px 12px; justify-content: space-between; overflow-wrap: anywhere; }
.heading h2 { margin: 0 0 4px; font-size: 16px; }
.mobile-menu { display: none; font: inherit; background: transparent; border: 0; cursor: pointer; }
@container (min-width: 871px) {
  .workspace-grid { flex: 1 0 auto; align-items: stretch; }
  .directory, .detail, .detail .capture { display: flex; flex-direction: column; }
  .rows { flex: 1 0 200px; height: 0; max-height: none; }
  .detail .capture { flex: 1 0 auto; }
  .detail :deep(.capture .plot) { flex: 1 0 190px; }
}
@container (max-width: 870px) {
  .workspace-grid { grid-template-columns: minmax(0, 1fr); }
  .mobile-menu { display: flex; min-height: 34px; }
  .directory:not(.expanded) :is(.rows, footer) { display: none; }
  .expanded .mobile-menu svg { transform: rotate(180deg); }
  .rows { max-height: 42vh; }
  .filters time { margin-left: 0; margin-right: auto; }
}
@container (max-width: 510px) {
  .filters select { width: 100%; }
  .filters .business-segments { display: flex; width: 100%; }
  .filters .business-segments button { flex: 1; }
}
</style>
