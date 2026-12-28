<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import './business-page.css'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { CircleAlert, RefreshCw, Search } from 'lucide-vue-next'
import TrendReview from './TrendReview.vue'
import { trendRanges as ranges, trendUrl } from './trendReview'
import type { Point } from './model'
import { isEnergyProject, isSolarProject } from './projectProfile'
import { primaryDevice, primaryPower } from './stationDefaults'
import { updateRouteQuery } from './navigation'
import { useMonitorQuery, type HistoryFeed } from './useMonitoringFeed'
import { apiFetch } from './session'
import { isAnalog } from './pointDisplay'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean }>()
const query = useMonitorQuery()
const colors = ['var(--theme-chart-primary)', 'var(--theme-chart-2)', 'var(--theme-chart-3)', 'var(--theme-chart-4)', 'var(--theme-chart-5)']
const dashes = ['', '8 4', '3 4', '9 3 2 3', '2 3']
const powerPoints = isEnergyProject ? [primaryPower, primaryDevice + '.pdc'] : ['in1.p', 'out1.p', 'out2.p']
const hours = computed(() => ranges.find(entry => entry.hours === Number(query.value.get('hours')))?.hours ?? 24)
const search = computed({ get: () => query.value.get('q') ?? '', set: value => updateRouteQuery({ q: value || null }) })
const hidden = computed(() => query.value.get('hide')?.split(',') ?? [])
const data = shallowRef(new Map<string, HistoryFeed>())
const failures = ref<string[]>([])
const pending = ref(false)
const directoryPending = computed(() => !props.points.length && props.timestamp === undefined && !props.telemetryError)
const analog = computed(() => props.points.filter(isAnalog))
const units = computed(() => [...new Set(analog.value.map(point => point.unit))].filter(candidate => analog.value.filter(point => point.unit === candidate).length >= 2))
const byId = computed(() => new Map(analog.value.map(point => [point.id, point])))
const requested = computed(() => [...new Set([...(query.value.get('points')?.split(',') ?? []), query.value.get('point') ?? ''])]
  .flatMap(id => byId.value.get(id) ?? []))
const unit = computed(() => {
  const desired = requested.value[0]?.unit ?? query.value.get('unit')
  return desired !== null && units.value.includes(desired) ? desired : units.value.includes('kW') ? 'kW' : units.value[0] ?? ''
})
const selected = computed(() => {
  const valid = requested.value.filter(point => point.unit === unit.value).slice(0, 5)
  const inverters = isSolarProject && unit.value === 'kW'
    ? analog.value.filter(p => /^pv\d+\.p$/.test(p.id) && p.unit === unit.value).slice(0, 5).map(p => p.id) : []
  const defaults = inverters.length > 1 ? inverters : unit.value === 'kW' ? powerPoints.filter(id => byId.value.get(id)?.unit === unit.value) : []
  if (!query.value.has('points') && valid.length === 1) {
    const companion = companionPoints(valid[0]!)[0]
    if (companion) valid.push(companion)
  }
  if (valid.length || query.value.has('points')) return valid.map(point => point.id)
  return defaults.length >= 2 ? defaults : analog.value.filter(point => point.unit === unit.value).slice(0, 2).map(point => point.id)
})
const available = computed(() => {
  const needle = search.value.trim().toLowerCase()
  return analog.value.filter(point => point.unit === unit.value && `${point.device} ${point.name} ${point.id}`.toLowerCase().includes(needle))
})
const chartSeries = computed(() => selected.value.flatMap((id, index) => {
  const point = byId.value.get(id)
  return point ? [{
    id, point, color: colors[index]!, dash: dashes[index]!, name: `${point.device} · ${point.name}`,
    samples: data.value.get(id)?.samples ?? [], source: data.value.get(id)?.source,
    backfillRanges: data.value.get(id)?.backfillRanges,
  }] : []
}))
const visibleSeries = computed(() => chartSeries.value.filter(series => !hidden.value.includes(series.id)))
const focusTime = computed(() => {
  const at = Number(query.value.get('at'))
  return at > 0 && at < 8.64e15 ? at : undefined
})
const dense = computed(() => query.value.get('resolution') === '5m')
const end = computed(() => Number(query.value.get('end')))
const loadingMessage = computed(() => {
  if (directoryPending.value) return '正在读取测点目录'
  return pending.value && visibleSeries.value.length ? '正在读取历史数据' : ''
})
const empty = computed(() => {
  if (!props.points.length && props.telemetryError) return '测点目录加载失败'
  if (selected.value.length < 2) return '请至少选择两个同单位测点'
  if (!visibleSeries.value.length) return '请在图例中显示至少一条曲线'
  if (failures.value.length && !data.value.size) return '曲线加载失败，请刷新重试'
  return '所选范围没有有效样本'
})

function companionPoints(point: Point) {
  const same = analog.value.filter(other => other.id !== point.id && other.unit === point.unit)
  const measure = point.id.split('.').at(-1)
  return same.sort((a, b) =>
    Number(b.id.split('.').at(-1) === measure) - Number(a.id.split('.').at(-1) === measure) ||
    Number(b.device === point.device) - Number(a.device === point.device))
}

function setUnit(event: Event) {
  const nextUnit = (event.target as HTMLSelectElement).value
  updateRouteQuery({ unit: nextUnit, point: null, points: '', hide: null, q: null })
}

function togglePoint(id: string) {
  if (selected.value.includes(id)) {
    const points = selected.value.filter(point => point !== id)
    const hide = hidden.value.filter(point => point !== id)
    updateRouteQuery({ unit: unit.value, point: null, points: points.join(','), hide: hide.join(',') || null })
  } else if (selected.value.length < 5) {
    updateRouteQuery({ unit: unit.value, point: null, points: [...selected.value, id].join(',') })
  }
}

function toggleSeries(id: string) {
  const hide = hidden.value.includes(id) ? hidden.value.filter(point => point !== id) : [...hidden.value, id]
  updateRouteQuery({ hide: hide.join(',') || null })
}

let currentRequest: AbortController | undefined
async function load() {
  currentRequest?.abort()
  data.value = new Map()
  failures.value = []
  pending.value = false
  const ids = selected.value
  if (ids.length < 2) return
  const filterHours = hours.value
  const filterUnit = unit.value
  const request = new AbortController()
  currentRequest = request
  pending.value = true
  const responses = await Promise.allSettled(ids.map(async id => {
    const response = await apiFetch(trendUrl(id, filterHours, end.value, dense.value), {
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(6000)]), cache: 'no-store',
    })
    if (!response.ok) throw new Error(String(response.status))
    const result: HistoryFeed = await response.json()
    if (result.point !== id || result.unit !== filterUnit || !Array.isArray(result.samples)) throw new Error('历史数据格式异常')
    return [id, result] as const
  }))
  if (request.signal.aborted) return
  data.value = new Map(responses.flatMap(result => result.status === 'fulfilled' ? [result.value] : []))
  failures.value = ids.filter(id => !data.value.has(id))
  pending.value = false
}

watch([() => selected.value.join(','), hours, unit, end, dense], load, { immediate: true })
onBeforeUnmount(() => currentRequest?.abort())
</script>

<template>
  <main class="business-page compare-page" aria-labelledby="compare-title">
    <header class="compare-heading">
      <h1 id="compare-title">曲线对比</h1>
      <button type="button" class="compare-action" :disabled="pending || selected.length < 2" @click="load"><RefreshCw :size="15" />刷新数据</button>
    </header>
    <div class="compare-grid">
      <div class="compare-sidebar">
        <section class="business-surface picker-panel compare-panel" aria-labelledby="picker-title">
          <header class="compare-panel-title"><h2 id="picker-title">测点选择</h2><span>已选 {{ selected.length }} / 5</span></header>
          <div class="picker-filters">
            <label>单位<select :value="unit" aria-label="测点单位" @change="setUnit"><option v-for="option in units" :key="option" :value="option">{{ option || '无量纲' }}</option></select></label>
            <label class="picker-search"><Search :size="15" /><input v-model="search" type="search" aria-label="搜索对比测点" placeholder="搜索设备、测点或编号" /></label>
          </div>
          <div class="picker-list">
            <label v-for="point in available" :key="point.id" class="picker-point business-option">
              <input type="checkbox" :checked="selected.includes(point.id)" :disabled="selected.length >= 5 && !selected.includes(point.id)" :aria-label="`${point.device} ${point.name} ${point.id}`" @change="togglePoint(point.id)" />
              <span><strong><SearchHit :text="point.device+' · '+point.name" :query="search" /></strong><small><SearchHit :text="point.id" :query="search" /></small></span>
            </label>
            <p v-if="!available.length" class="picker-empty">{{ directoryPending ? '正在获取测点' : telemetryError && !points.length ? '测点目录加载失败' : points.length ? '没有匹配测点' : '暂无可用测点' }}</p>
          </div>
        </section>
      </div>
      <TrendReview compare :series="chartSeries" :hours="hours" :unit="unit" :hidden="hidden" :empty="empty" :focus-time="focusTime"
        :loading-message="loadingMessage" :error="Boolean(failures.length && !data.size)" @toggle="toggleSeries">
        <h2 id="series-title">历史曲线 <span v-if="unit">· {{ unit }}</span></h2>
        <template #warning>
          <div v-if="failures.length" class="compare-warning" role="status"><CircleAlert :size="15" />未读取到 {{ failures.join('、') }} 的历史记录</div>
        </template>
      </TrendReview>
    </div>
  </main>
</template>

<style scoped>
.compare-page { min-width: 0; min-height: 0; overflow: auto; color: var(--business-ink); background: var(--business-bg); }
.compare-heading { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: var(--business-section-gap); }
.compare-action { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 12px; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); color: var(--business-blue); background: var(--theme-surface); white-space: nowrap; }
.compare-action:hover:not(:disabled) { background: var(--business-hover); }
.compare-action:disabled { opacity: .5; }
.compare-grid { display: grid; grid-template-columns: minmax(184px, 220px) minmax(0, 1fr); gap: var(--business-section-gap); align-items: start; }
.compare-sidebar { display: grid; min-width: 0; gap: var(--business-section-gap); }
.compare-panel { min-width: 0; }

.compare-panel-title { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; min-height: 40px; gap: 8px; padding: var(--business-header-space); }
.compare-panel-title h2, #series-title { margin: 0; font-size: 15px; }
.compare-panel-title span, #series-title span { color: var(--business-muted); font-size: 13px; }
.picker-filters { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 0 8px 8px; border-bottom: 1px solid var(--business-rule); }
.picker-filters label { display: flex; align-items: center; min-width: 0; gap: 6px; color: var(--business-muted); }
.picker-filters :is(input, select) { min-width: 0; min-height: 36px; flex: 1; padding: 0 8px; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); background: var(--theme-row); color: var(--business-ink); font: inherit; font-size: 13px; }
.picker-filters .picker-search { padding: 0 8px; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); background: var(--theme-row); }
.picker-search input { min-height: 34px; padding: 0; border: 0; background: transparent; outline: 0; }
.picker-search:focus-within { outline: 2px solid var(--theme-focus); outline-offset: 1px; }
.picker-list { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: 4px; overflow: auto; scrollbar-width: thin; padding: 4px 8px; }
.picker-point { display: flex; align-items: center; gap: 6px; min-height: 40px; padding: 4px 8px; cursor: pointer; }
.picker-point:has(input:disabled) { cursor: default; }
.picker-point input:disabled + span { opacity: .6; }
.picker-point strong, .picker-point small { display: block; overflow-wrap: anywhere; }
.picker-point strong { font-size: 13px; font-weight: 550; }
.picker-point small { color: var(--business-muted); font-size: 12px; }
.picker-empty { padding: 8px; color: var(--business-muted); }

.compare-warning { display: flex; align-items: center; gap: 6px; padding: 8px 10px; color: var(--business-warn); overflow-wrap: anywhere; }
@media (min-width: 851px) {
  .compare-page, .picker-panel { display: flex; flex-direction: column; }
  .compare-grid { flex: 1; min-height: 350px; grid-template-rows: minmax(0, 1fr); align-items: stretch; }
  .compare-sidebar { grid-template-rows: minmax(0, 1fr); }
  .compare-grid > .trend-review { display: flex; flex-direction: column; overflow: auto; }
  .compare-grid :deep(.trend-plot) { flex: 1 0 270px; }
  .picker-list { min-height: 0; }
}
@media (max-width: 850px) {
  .compare-grid { grid-template-columns: minmax(0, 1fr); }
  .picker-list { grid-template-columns: repeat(2, minmax(0, 1fr)); max-height: 168px; }
  .picker-filters { grid-template-columns: minmax(80px, .45fr) minmax(0, 1fr); }
}
</style>
