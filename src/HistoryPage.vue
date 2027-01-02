<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import './business-page.css'
import { computed, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, RefreshCw, Search, X } from 'lucide-vue-next'
import type { Point } from './model'
import { deviceCode } from './deviceData'
import { isEnergyProject } from './projectProfile'
import { primaryPower, primaryDeviceName } from './stationDefaults'
import { canCompare, isAnalog } from './pointDisplay'
import { updateRouteQuery } from './navigation'
import TrendReview from './TrendReview.vue'
import HistoryStatistics from './HistoryStatistics.vue'
import HistoryQuality from './HistoryQuality.vue'
import CalculatedHistory from './CalculatedHistory.vue'
import { canTrendCalculated, useCalculatedAccess } from './useCalculatedReadings'
import { DAY, siteDayStart } from './energyCalendar'
import { trendRanges as ranges, trendTime, trendUrl } from './trendReview'
import { useMonitoringFeed, useMonitorQuery, type HistoryFeed } from './useMonitoringFeed'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; screen?: boolean }>()
const query = useMonitorQuery()
const search = computed({ get: () => query.value.get('q') ?? '', set: value => updateRouteQuery({ q: value || null }) })
const searchField = ref<HTMLInputElement>()
function clearSearch() {
  search.value = ''
  searchField.value?.focus({ preventScroll: true })
}
const expanded = ref(new Set([primaryDeviceName]))
const pointId = computed(() => {
  const requested = query.value.get('point')
  const device = query.value.get('device')
  if (requested && ((!props.points.length && !isEnergyProject) || props.points.some(point => point.id === requested))) return requested
  if (isEnergyProject && props.points.some(point => point.id === primaryPower)) return primaryPower
  const devicePoint = props.points.find(point => (point.device === device || deviceCode(point) === device) && isAnalog(point))
  return devicePoint?.id ?? (props.points.some(point => point.id === primaryPower) ? primaryPower : props.points[0]?.id ?? primaryPower)
})
const focusTime = computed(() => {
  const value = Number(query.value.get('at'))
  return query.value.get('point') === pointId.value && value > 0 && value < 8.64e15 ? value : undefined
})
const hours = computed(() => ranges.find(range => range.hours === Number(query.value.get('hours')))?.hours ??
  (focusTime.value && Date.now() - focusTime.value > 24 * 3_600_000 ? 168 : 24))
const selectedPoint = computed(() => props.points.find(point => point.id === pointId.value))
const pointName = computed(() => selectedPoint.value?.name ?? (pointId.value === primaryPower ? '有功功率' : pointId.value))
const deviceName = computed(() => selectedPoint.value?.device ?? (pointId.value === primaryPower ? primaryDeviceName : '测点'))
const statistics = computed(() => query.value.get('view') === 'statistics')
const quality = computed(() => query.value.get('view') === 'quality')
const access = useCalculatedAccess()
const calculated = computed(() => query.value.get('view') === 'calculated' && access.value && canTrendCalculated())
function showQuality() {
  const start = siteDayStart(query.value.get('date') ?? '')
  updateRouteQuery({ view:'quality', date: start != null && Date.now() - start < 31*DAY ? query.value.get('date') : null,
    hour:null, minute:null }, { replace:false })
}
const url = computed(() => statistics.value || quality.value || calculated.value ? '' : trendUrl(pointId.value, hours.value, Number(query.value.get('end')), query.value.get('resolution') === '5m'))
const { data, pending, error, updatedAt, refresh } = useMonitoringFeed<HistoryFeed>(url)
const loadingMessage = computed(() => pending.value && !data.value ? '正在读取历史数据' : undefined)
const directoryMessage = computed(() => {
  if (props.points.length) return '没有匹配的测点'
  if (props.telemetryError) return '测点目录加载失败'
  return props.timestamp === undefined ? '正在获取测点目录' : '暂无可用测点'
})
const unit = computed(() => data.value?.unit ?? selectedPoint.value?.unit ?? (pointId.value === primaryPower ? 'kW' : ''))
const samples = computed(() => data.value?.samples ?? [])
const series = computed(() => [{ id: pointId.value, name: deviceName.value + ' · ' + pointName.value,
  color: 'var(--theme-chart-primary)', dash: '', samples: samples.value, source: data.value?.source, backfillRanges: data.value?.backfillRanges }])
const groups = computed(() => {
  const devices = new Map<string, Point[]>()
  const filter = search.value.trim().toLowerCase()
  for (const point of props.points) {
    if (!`${point.device} ${point.name} ${point.id}`.toLowerCase().includes(filter)) continue
    if (!devices.has(point.device)) devices.set(point.device, [])
    devices.get(point.device)!.push(point)
  }
  return [...devices.entries()]
})
const matchCount = computed(() => groups.value.reduce((sum, [, entries]) => sum + entries.length, 0))
const emptyMessage = computed(() => {
  if (error.value && !data.value) return '历史数据加载失败'
  return samples.value.length ? '当前时段无有效样本' : '当前时段暂无样本'
})

function selectPoint(point: Point) {
  if (pointId.value !== point.id) updateRouteQuery({ point: point.id, device: null, at: null, cursor: null, minute: null, hours: hours.value })
  expanded.value.add(point.device)
}

function toggleDevice(device: string) {
  if (expanded.value.has(device)) expanded.value.delete(device)
  else expanded.value.add(device)
}

watch([pointId, deviceName], () => {
  if (selectedPoint.value) expanded.value.add(selectedPoint.value.device)
}, { immediate: true })

</script>

<template>
  <main class="business-page trend-view" aria-labelledby="trend-title">
    <header class="trend-heading">
      <h1 id="trend-title">历史趋势</h1>
      <div class="business-segments" role="group" aria-label="趋势视图">
        <button type="button" :aria-pressed="!statistics && !quality && !calculated" @click="updateRouteQuery({ view: null, hour: null, minute: null })">采样曲线</button>
        <button type="button" :aria-pressed="statistics" @click="updateRouteQuery({ view: 'statistics' })">历史统计</button>
        <button type="button" :aria-pressed="quality" @click="showQuality">采集质量</button>
        <button v-if="access && canTrendCalculated()" type="button" :aria-pressed="calculated" @click="updateRouteQuery({ view:'calculated' })">虚拟测点</button>
      </div>
      <div v-if="!statistics && !quality && !calculated" class="trend-actions">
        <span class="trend-sync" :class="{ failed: error }" aria-live="polite"><i />
          {{ error ? (data ? '刷新失败 · 保留上次记录' : '同步失败') : updatedAt ? `更新于 ${trendTime(updatedAt).slice(6)}` : '等待同步' }}
        </span>
        <button class="trend-button" type="button" :disabled="pending" @click="refresh"><RefreshCw :size="15" />刷新</button>
      </div>
    </header>

    <HistoryQuality v-if="quality" :points="points" />
    <CalculatedHistory v-else-if="calculated" :points="points" :telemetry-error="telemetryError" />
    <div v-else class="trend-workspace">
      <aside class="business-surface trend-directory" aria-label="趋势测点目录">
        <div class="directory-title"><h2>测点目录</h2><small>{{ search.trim() ? matchCount + ' / ' : '' }}{{ points.length }} 项</small></div>
        <div class="directory-search" @click.self="searchField?.focus()">
          <Search :size="15" aria-hidden="true" />
          <input ref="searchField" v-model="search" type="search" placeholder="搜索设备或测点" aria-label="搜索设备或测点"
            @keydown.esc="clearSearch">
          <button v-if="search" type="button" aria-label="清空测点搜索" @click="clearSearch"><X :size="15" aria-hidden="true" /></button>
        </div>
        <div class="directory-list">
          <p v-if="!groups.length" class="directory-empty">{{ directoryMessage }}</p>
          <div v-for="[device, entries] in groups" :key="device" class="directory-device">
            <button type="button" class="device-toggle business-option" :aria-expanded="Boolean(search.trim()) || expanded.has(device)" @click="toggleDevice(device)">
              <ChevronDown v-if="search.trim() || expanded.has(device)" :size="14" />
              <ChevronRight v-else :size="14" />
              <span><SearchHit :text="device" :query="search" /></span><small>{{ entries.length }}</small>
            </button>
            <div v-if="search.trim() || expanded.has(device)" class="directory-points">
              <button v-for="point in entries" :key="point.id" type="button" class="directory-point business-option" :aria-pressed="pointId === point.id" @click="selectPoint(point)">
                <i /><span><SearchHit :text="point.name" :query="search" /></span><small>{{ isAnalog(point) ? point.unit || '无量纲' : '状态' }}</small>
              </button>
            </div>
          </div>
        </div>
      </aside>

      <HistoryStatistics v-if="statistics" :point="pointId" :name="deviceName + ' · ' + pointName" />
      <TrendReview v-else :series="series" :hours="hours" :unit="unit" :empty="emptyMessage" :loading-message="loadingMessage"
        :error="error && !data" :focus-time="focusTime" :link-compare="selectedPoint && canCompare(selectedPoint, points)">
        <div class="chart-title-group">
          <h2 id="trend-chart-title">{{ deviceName }} · {{ pointName }}</h2><code>{{ pointId }}</code>
        </div>
      </TrendReview>
    </div>
  </main>
</template>

<style scoped>
.trend-view { min-width: 0; min-height: 0; overflow: auto; color: var(--business-ink); background: var(--business-bg); }
.trend-heading, .trend-actions { display: flex; align-items: center; gap: 10px; }
.trend-heading { flex-wrap: wrap; min-height: 36px; margin-bottom: var(--business-section-gap); }
.trend-heading .business-segments { flex-wrap: wrap; }
.trend-actions { margin-left: auto; flex-wrap: wrap; }
.trend-sync { color: var(--business-muted); font-size: 13px; }
.trend-sync.failed { color: var(--business-error); }
.trend-button { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 12px; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); color: var(--business-blue); background: var(--theme-surface); }
.trend-button:hover:not(:disabled) { background: var(--business-hover); }
.trend-button:disabled { opacity: .56; }
.trend-workspace { display: grid; grid-template-columns: clamp(216px, 14vw, 320px) minmax(0, 1fr); gap: var(--business-section-gap); align-items: start; }
.trend-directory { min-width: 0; display: flex; flex-direction: column; max-height: max(195px, calc(100dvh - 118px)); }
.directory-title { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 40px; padding: 0 12px; }
.directory-title h2, .chart-title-group h2 { margin: 0; font-size: 15px; }
.directory-title small, .directory-empty, .device-toggle small, .directory-point small { color: var(--business-muted); font-size: 13px; }
.directory-search {
  display: flex; flex: none; align-items: center; gap: 8px;
  margin: 10px 10px 8px; padding-inline: 10px 4px; min-height: 36px;
  border: 1px solid var(--theme-input-border); border-radius: var(--shape-component-radius, 0);
  color: var(--business-muted); background: var(--theme-surface-muted); cursor: text;
}
.directory-search > svg { flex: none; pointer-events: none; }
.directory-search:focus-within { color: var(--business-blue); border-color: var(--theme-focus); outline: 1px solid var(--theme-focus); outline-offset: -1px; }
.directory-search input { flex: 1; width: 0; height: 32px; padding: 0; min-width: 0; outline: none; border: 0; background: none; color: var(--business-ink); font: inherit; }
.directory-search input::-webkit-search-cancel-button { appearance: none; }
.directory-search button { display: grid; place-items: center; width: 28px; height: 28px; border: 0; padding: 0; background: transparent; color: var(--business-muted); }
.directory-search button:is(:hover, :focus-visible) { color: var(--business-ink); background: var(--business-hover); }
.directory-list, .directory-device, .directory-points { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: 4px; }
.directory-list { padding: 0 8px 8px; overflow: auto; scrollbar-width: thin; }
.directory-empty { padding: 7px; }
.device-toggle, .directory-point { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 32px; padding: 4px 8px; border: 0; text-align: left; }
.device-toggle span, .directory-point span { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.directory-points { margin-left: 8px; border-left: 1px solid var(--business-line); }
.directory-point i { width: 5px; height: 5px; background: var(--theme-text-subtle); border-radius: 50%; }
.directory-point[aria-pressed="true"] i { background: var(--business-blue); }
.chart-title-group { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; }
.chart-title-group code { color: var(--business-muted); font: inherit; font-size: 13px; }
@media (min-width: 851px) {
  .trend-view { display: flex; flex-direction: column; }
  .trend-heading { flex: none; }
  .trend-workspace { flex: 1 0 auto; align-items: stretch; }
  .trend-directory { max-height: none; }
  .directory-list { flex: 1 0 120px; height: 0; }
  .trend-workspace .trend-review, .trend-workspace :deep(.review-data) { display: flex; flex-direction: column; }
  .trend-workspace :deep(.trend-plot) { flex: 1 0 230px; }
  .trend-workspace :deep(.review-data) { flex: 1 0 auto; }
  .trend-workspace :deep(.details) { flex: 1 0 140px; height: 0; max-height: none; }
}
@media (max-width: 850px) {
  .trend-workspace { grid-template-columns: minmax(0, 1fr); }
  .trend-directory { max-height: 185px; }
}
</style>
