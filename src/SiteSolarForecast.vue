<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Sun } from 'lucide-vue-next'
import SolarForecastOutlook from './SolarForecastOutlook.vue'
import { demoSolarForecast, demoWeatherLocation, demoWeatherStep, estimatePvPower, type DemoPlant, type PanelOrientation } from './demoWeather'
import { apiFetch } from './session'
import { buildSolarForecastOutlook, type SolarForecastReading as Reading, type SolarForecastSeries as Series } from './solarForecastOutlook'
import { qweatherAttributions } from './weatherAttribution'

type Site = { id: string; name: string; latitude?: number | null; longitude?: number | null; coordinateSystem?: 'WGS84' | 'GCJ02' }
type Forecast = { forecasts?: { forecastTime: string; ghi: number | null; poa: number | null }[]; attributions?: string[] }
type Response = { status: 'ok' | 'unconfigured' | 'unlocated' | 'unavailable'; forecast?: Forecast }
const props = defineProps<{ site: Site; demo?: boolean; initiallyOpen?: boolean; expanded?: boolean; plant?: DemoPlant }>()
const panel = ref<HTMLDetailsElement>()
const chart = ref<SVGSVGElement>()
const chartWidth = ref(600)
const hours = ref<24 | 72>(24)
const includePoa = ref(Boolean(props.plant))
const tilt = ref<string | number>(25)
const azimuth = ref<string | number>(180)
const state = ref<'idle' | 'loading' | 'ready' | 'unconfigured' | 'unlocated' | 'unavailable' | 'missing'>('idle')
const readings = ref<Reading[]>([])
const sample = ref(false)
const pending = ref(false)
const providerUnavailable = ref(false)
const attribution = ref<string[]>([])
const attributions = computed(() => qweatherAttributions(attribution.value))
const error = ref('')
const cursor = ref(0)
const quarter = demoWeatherStep
const plotLeft = 49
const plotTop = 25
const plotBottom = 159
const chartHeight = 192
const plotRight = computed(() => chartWidth.value - 16)
const formatTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const formatNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const formatEstimate = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
let request: AbortController | undefined

const visibleSeries = computed(() => includePoa.value ? ['ghi', 'poa'] as const : ['ghi'] as const)
const summary = computed(() => visibleSeries.value.map(key => {
  const present = readings.value.filter(item => item[key] != null)
  return { key, peak: present.reduce<Reading | undefined>((best, item) => !best || item[key]! > best[key]! ? item : best, undefined),
    integral: present.length ? present.reduce((sum, item) => sum + item[key]!, 0) / 4000 : null,
    missing: readings.value.length - present.length }
}))
const plantModel = computed(() => {
  const plant = props.plant
  return plant && Number.isFinite(plant.installedKwp) && plant.installedKwp > 0 &&
    Number.isFinite(plant.ratedKw) && plant.ratedKw > 0 &&
    Number.isFinite(plant.efficiency) && plant.efficiency > 0 && plant.efficiency <= 1 ? plant : undefined
})
const primaryBasis = computed<Series>(() => includePoa.value && readings.value.some(item => item.poa != null) ? 'poa' : 'ghi')
const outlook = computed(() => buildSolarForecastOutlook(readings.value, primaryBasis.value, plantModel.value))
const estimate = computed(() => {
  const plant = plantModel.value
  if (!plant) return
  const basis = primaryBasis.value
  const selected = active.value?.[basis]
  return { basis, energy: outlook.value.total, peak: outlook.value.peak,
    current: selected == null ? null : estimatePvPower(selected, plant), partial: outlook.value.covered < outlook.value.expected }
})
const yStep = computed(() => {
  const max = Math.max(100, ...summary.value.map(({ key, peak }) => peak?.[key] ?? 0))
  const magnitude = 10 ** Math.floor(Math.log10(max / 4))
  return ([1, 2, 2.5, 5, 10].find(step => step * magnitude >= max / 4) ?? 10) * magnitude
})
const clampCursor = computed(() => Math.max(0, Math.min(cursor.value, readings.value.length - 1)))
const active = computed(() => readings.value[clampCursor.value])
const x = (index: number) => plotLeft + index / Math.max(1, readings.value.length - 1) * (plotRight.value - plotLeft)
const y = (value: number) => plotBottom - value / (4 * yStep.value) * (plotBottom - plotTop)
const label = (key: Series) => key === 'ghi' ? '水平面 GHI' : '阵列平面 POA'
const valueLabel = (value: number | null | undefined) => value == null ? '缺测' : formatNumber.format(value) + ' W/m²'
const estimateLabel = (value: number | null, unit: string) => value == null ? '—' : `${formatEstimate.format(value)} ${unit}`
const xTicks = computed(() => {
  const count = chartWidth.value < 300 ? 2 : chartWidth.value < 520 ? 3 : 5
  return Array.from({ length: count }, (_, index) => Math.round((readings.value.length - 1) * index / (count - 1)))
})
const yTicks = computed(() => Array.from({ length: 5 }, (_, index) => index * yStep.value))

const paths = computed(() => visibleSeries.value.map(key => {
  const segments: string[] = []
  const points: { x: number; y: number }[] = []
  readings.value.forEach((item, index, values) => {
    const value = item[key]
    if (value == null) return
    const point = { x: x(index), y: y(value) }
    const start = values[index - 1]?.[key] == null
    if (start && values[index + 1]?.[key] == null) points.push(point)
    else segments.push((start ? 'M' : 'L') + point.x.toFixed(1) + ',' + point.y.toFixed(1))
  })
  return { key, line: segments.join(' '), points }
}))

function clear() {
  request?.abort()
  request = undefined
  pending.value = false
  providerUnavailable.value = false
  state.value = 'idle'
  readings.value = []
  attribution.value = []
  sample.value = false
  error.value = ''
  cursor.value = 0
}

function arrayParams(): Record<string, string> | undefined {
  if (!includePoa.value) return {}
  const accepts = (value: string | number, maximum: number) => /^[0-9]{1,3}$/.test(String(value)) && Number(value) <= maximum
  if (!accepts(tilt.value, 90) || !accepts(azimuth.value, 359)) {
    error.value = '请填写整数倾角 0–90° 和方位角 0–359°，正北为 0°。'
    return undefined
  }
  return { tilt: String(tilt.value), azimuth: String(azimuth.value) }
}

function normalize(forecast: Forecast) {
  const scalar = (value: number | null) => typeof value === 'number' && value >= 0 && value <= 3000 ? value : null
  const parsed = new Map<number, Reading>()
  for (const item of Array.isArray(forecast.forecasts) ? forecast.forecasts : []) {
    if (!item || typeof item.forecastTime !== 'string') continue
    const time = Date.parse(item.forecastTime)
    if (Number.isFinite(time) && time % quarter === 0) parsed.set(time, { time, ghi: scalar(item.ghi), poa: scalar(item.poa) })
  }
  if (!parsed.size) return []
  const first = Math.min(...parsed.keys())
  return Array.from({ length: hours.value * 4 }, (_, index) => {
    const time = first + index * quarter
    return parsed.get(time) ?? { time, ghi: null, poa: null }
  })
}

function selectInitialReading() {
  const positive = readings.value.findIndex(item => visibleSeries.value.some(key => (item[key] ?? 0) > 0))
  const first = readings.value.findIndex(item => visibleSeries.value.some(key => item[key] != null))
  cursor.value = positive >= 0 ? positive : Math.max(0, first)
}

async function queryForecast() {
  clear()
  const array = arrayParams()
  if (!array) return
  if (props.demo) {
    const orientation: PanelOrientation | undefined = includePoa.value ? { tilt: Number(tilt.value), azimuth: Number(azimuth.value) } : undefined
    readings.value = demoSolarForecast(Date.now(), demoWeatherLocation(props.site.id, props.site), hours.value, orientation)
    sample.value = true
    state.value = 'ready'
    cursor.value = readings.value.findIndex(item => item === summary.value[0].peak)
    if (props.site.latitude == null || props.site.longitude == null) return
  }
  const params = new URLSearchParams({ siteId: props.site.id, hours: String(hours.value), ...array })
  if (props.demo && props.site.latitude != null && props.site.longitude != null) {
    params.set('latitude', String(props.site.latitude))
    params.set('longitude', String(props.site.longitude))
    params.set('coordinateSystem', props.site.coordinateSystem ?? 'WGS84')
  }
  const operation = new AbortController()
  request = operation
  pending.value = true
  if (!props.demo) state.value = 'loading'
  try {
    const response = await apiFetch('/api/site-solar?' + params,
      { signal: AbortSignal.any([operation.signal, AbortSignal.timeout(7500)]), cache: 'no-store' })
    if (!response.ok) throw new Error()
    const data = await response.json() as Response
    if (operation.signal.aborted) return
    if (data.status !== 'ok' || !data.forecast) {
      if (props.demo) providerUnavailable.value = data.status === 'unavailable'
      else state.value = data.status === 'unconfigured' || data.status === 'unlocated' ? data.status : 'unavailable'
      return
    }
    const official = normalize(data.forecast)
    const available = official.some(item => visibleSeries.value.some(key => item[key] != null))
    if (!available && props.demo) { providerUnavailable.value = true; return }
    sample.value = false
    readings.value = official
    attribution.value = Array.isArray(data.forecast.attributions) ? data.forecast.attributions : []
    state.value = available ? 'ready' : 'missing'
    selectInitialReading()
  } catch {
    if (!operation.signal.aborted) {
      if (props.demo) providerUnavailable.value = true
      else state.value = 'unavailable'
    }
  } finally {
    if (request === operation) { request = undefined; pending.value = false }
  }
}

function loadWhenOpen() {
  if ((props.expanded || (props.demo && panel.value?.open)) && state.value === 'idle') void queryForecast()
}

function seek(event: PointerEvent) {
  const chart = event.currentTarget as SVGSVGElement
  const transform = chart.getScreenCTM()
  if (!transform) return
  const local = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse())
  const relative = (local.x - plotLeft) / (plotRight.value - plotLeft)
  cursor.value = Math.round(Math.max(0, Math.min(relative, 1)) * Math.max(0, readings.value.length - 1))
}

watch([hours, includePoa, tilt, azimuth, () => props.demo, () => props.site.id, () => props.site.latitude, () => props.site.longitude,
  () => props.site.coordinateSystem], () => { clear(); loadWhenOpen() })
watch(() => props.initiallyOpen, value => { if (value && panel.value) panel.value.open = true })
watch(chart, (element, _, cleanup) => {
  if (!element) return
  const observer = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width > 0) chartWidth.value = Math.round(entry.contentRect.width)
  })
  observer.observe(element)
  cleanup(() => observer.disconnect())
})
onMounted(loadWhenOpen)
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <component :is="expanded ? 'section' : 'details'" ref="panel" class="solar-panel" :open="!expanded && initiallyOpen || undefined" @toggle="loadWhenOpen">
    <component :is="expanded ? 'h2' : 'summary'" class="solar-heading"><Sun :size="17" aria-hidden="true" /><span>太阳辐射预报</span></component>
    <div class="solar-body">
      <form class="solar-controls" @submit.prevent="queryForecast">
        <div class="business-segments" role="group" aria-label="预报时长">
          <button v-for="period in ([24, 72] as const)" :key="period" type="button" :aria-pressed="hours === period" @click="hours = period">未来 {{ period }} 小时</button>
        </div>
        <label class="solar-array-toggle"><input v-model="includePoa" type="checkbox" />阵列平面 POA</label>
        <div v-if="includePoa" class="solar-array-fields">
          <label>倾角（°）<input v-model="tilt" type="number" min="0" max="90" step="1" required /></label>
          <label>方位角（°）<input v-model="azimuth" type="number" min="0" max="359" step="1" required /></label>
        </div>
        <button type="submit" class="button outline" :disabled="pending">{{ pending ? '查询中' : '查询预报' }}</button>
      </form>
      <p v-if="error" class="solar-error" role="alert">{{ error }}</p>
      <p v-else-if="state === 'unconfigured'" class="solar-status" role="status">正式太阳辐射预报尚未配置。</p>
      <p v-else-if="state === 'unlocated'" class="solar-status" role="status">该站点未登记坐标，暂无法查询预报。</p>
      <p v-else-if="state === 'unavailable'" class="solar-status" role="status">暂时无法取得太阳辐射预报，可重新查询。</p>
      <p v-else-if="state === 'missing'" class="solar-status" role="status">预报返回了空数据或全部缺测。</p>
      <template v-else-if="state === 'ready' && active">
        <dl class="solar-estimates" aria-label="预报累计与发电估算">
          <div v-for="series in summary" :key="series.key"><dt>{{ series.key.toUpperCase() }} 累计辐照</dt>
            <dd><strong>{{ estimateLabel(series.integral, 'kWh/m²') }}</strong><small v-if="series.missing && series.integral !== null">覆盖部分时段</small></dd></div>
          <template v-if="estimate && plant">
            <div><dt>预估发电量</dt><dd><strong>{{ estimateLabel(estimate.energy, 'kWh') }}</strong><small v-if="estimate.partial && estimate.energy !== null">覆盖部分时段</small></dd></div>
            <div v-if="expanded" class="solar-estimated-peak"><dt>预估峰值功率</dt>
              <dd><strong>{{ estimateLabel(estimate.peak?.value ?? null, 'kW') }}</strong>
                <small v-if="estimate.peak">{{ estimate.peak.value > 0 ? formatTime.format(estimate.peak.time) : '未预估到正出力' }}</small>
              </dd>
            </div>
            <div v-else class="solar-estimated-power"><dt>所选时刻预估功率</dt><dd><strong>{{ estimateLabel(estimate.current, 'kW') }}</strong><small>{{ formatTime.format(active.time) }}</small></dd></div>
          </template>
        </dl>
        <p v-if="estimate && plant" class="solar-status">估算按 {{ plant.installedKwp }} kWp · 效率 {{ formatNumber.format(plant.efficiency * 100) }}% ·
          逆变上限 {{ plant.ratedKw }} kW · {{ estimate.basis.toUpperCase() }}</p>
        <div class="solar-summary">
          <span v-if="sample" class="solar-sample">辐照估算<span v-if="providerUnavailable"> · 实况预报未获取</span></span>
          <span v-for="series in summary" :key="series.key" :data-series="series.key" :class="'solar-' + series.key">
            <i class="solar-key-line" aria-hidden="true" />
            <strong>{{ label(series.key) }}</strong>
            <span v-if="series.peak">峰值 {{ valueLabel(series.peak[series.key]) }} · {{ formatTime.format(series.peak.time) }}</span>
            <span v-if="series.missing">{{ series.missing }} 点缺测</span>
          </span>
        </div>
        <svg ref="chart" :viewBox="`0 0 ${chartWidth} ${chartHeight}`" :height="chartHeight" class="solar-chart" role="img"
          aria-label="太阳辐射预报曲线" @pointermove="seek" @pointerdown="seek">
          <g v-for="tick in yTicks" :key="tick">
            <line :x1="plotLeft" :x2="plotRight" :y1="y(tick)" :y2="y(tick)" class="solar-grid" />
            <text :x="plotLeft - 7" :y="y(tick) + 4" text-anchor="end">{{ formatNumber.format(tick) }}</text>
          </g>
          <text :x="plotLeft" y="17">W/m²</text>
          <template v-for="series in paths" :key="series.key">
            <path :d="series.line" :class="'solar-line solar-' + series.key" />
            <circle v-for="point in series.points" :key="point.x" :cx="point.x" :cy="point.y" r="2.5" :class="'solar-point solar-' + series.key" />
          </template>
          <line :x1="x(clampCursor)" :x2="x(clampCursor)" :y1="plotTop" :y2="plotBottom" class="solar-cursor" />
          <template v-for="key in visibleSeries" :key="key">
            <circle v-if="active[key] != null" :cx="x(clampCursor)" :cy="y(active[key]!)" r="4" :class="'solar-point solar-' + key" />
          </template>
          <text v-for="index in xTicks" :key="index" :x="x(index)" y="186"
            :text-anchor="index ? index === readings.length - 1 ? 'end' : 'middle' : 'start'">{{ formatTime.format(readings[index].time) }}</text>
        </svg>
        <div class="solar-cursor-row">
          <label>预报时刻<input v-model.number="cursor" type="range" min="0" :max="readings.length - 1" step="1"
            :aria-valuetext="formatTime.format(active.time) + ' 北京时间'" /></label>
          <div class="solar-time-values"><strong>{{ formatTime.format(active.time) }} 北京时间</strong>
            <span v-for="key in visibleSeries" :key="key">{{ label(key) }} {{ valueLabel(active[key]) }}</span>
            <span v-if="expanded && estimate" class="solar-estimated-power">预估功率 <strong>{{ estimateLabel(estimate.current, 'kW') }}</strong></span>
          </div>
        </div>
        <SolarForecastOutlook v-if="expanded" :outlook="outlook" />
      </template>
      <p v-if="state === 'ready' || state === 'missing'" class="solar-status">15 分钟间隔 · 北京时间<span v-if="!sample"> ·
        <a href="https://www.qweather.com/" target="_blank" rel="noopener noreferrer">和风天气</a>
        <template v-for="item in attributions" :key="item.value"> ·
          <a v-if="item.href" :href="item.href" target="_blank" rel="noopener noreferrer">{{ item.label }}</a>
          <span v-else>{{ item.label }}</span>
        </template>
      </span></p>
    </div>
  </component>
</template>

<style scoped>
.solar-panel { border-block-end: 1px solid var(--business-rule); color: var(--theme-text); font-variant-numeric: tabular-nums; }
.solar-heading { display: flex; align-items: center; gap: 8px; min-height: 44px; margin: 0; padding: 8px 12px; font-size: 15px; font-weight: 650; }
.solar-panel summary { cursor: pointer; }
.solar-panel summary::after { content: '+'; margin-inline-start: auto; color: var(--theme-link); }
.solar-panel[open] summary::after { content: '−'; }
.solar-heading svg { color: var(--theme-link); }
.solar-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 0 12px 12px; }
.solar-controls, .solar-summary, .solar-cursor-row, .solar-time-values { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.solar-array-toggle, .solar-array-fields, .solar-array-fields label { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
.solar-array-fields input { width: 64px; min-height: 32px; padding: 4px 6px; color: var(--theme-text); background: var(--theme-row); border: 1px solid var(--theme-input-border); }
.solar-estimates { display: flex; flex-wrap: wrap; gap: 4px 9px; margin: 0; }
.solar-estimates > div { display: grid; flex: 1 1 133px; align-content: center; gap: 2px; min-width: 0; max-width: 250px; padding: 5px 8px; background: var(--theme-row); border-inline-start: 2px solid var(--business-rule); }
.solar-estimates dt, .solar-estimates small { color: var(--theme-text-muted); font-size: 12px; }
.solar-estimates dd { margin: 0; display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 6px; }
.solar-estimates strong { font-size: 17px; font-weight: 660; }
.solar-summary > span { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 12px; color: var(--theme-text-muted); }
.solar-summary strong { color: var(--series-color); }
.solar-summary .solar-sample { padding: 2px 6px; border: 1px solid var(--theme-input-border); color: var(--theme-text); }
.solar-key-line { width: 16px; border-top: 2px solid var(--series-color); }
.solar-poa .solar-key-line { border-top-style: dashed; }
.solar-chart { display: block; box-sizing: content-box; width: calc(100% - 2px); background: var(--theme-row); border: 1px solid var(--business-rule); cursor: crosshair; touch-action: pan-y; }
.solar-chart text { fill: var(--theme-text-muted); font-size: 12px; }
.solar-grid, .solar-cursor { stroke: var(--theme-border); stroke-width: 1; vector-effect: non-scaling-stroke; }
.solar-cursor { stroke: var(--theme-text-muted); stroke-dasharray: 3 3; }
.solar-ghi { --series-color: var(--theme-link); }
.solar-poa { --series-color: var(--theme-warning); }
.solar-line { fill: none; stroke: var(--series-color); stroke-width: 2; vector-effect: non-scaling-stroke; }
.solar-line.solar-poa { stroke-dasharray: 4 3; }
.solar-point { fill: var(--series-color); }
.solar-cursor-row label { display: grid; flex: 1 1 180px; max-width: 340px; gap: 2px; color: var(--theme-text-muted); font-size: 12px; }
.solar-cursor-row input { width: 100%; accent-color: var(--theme-accent); }
.solar-time-values, .solar-status { font-size: 12px; color: var(--theme-text-muted); }
.solar-status, .solar-error { margin: 0; }
.solar-status { overflow-wrap: anywhere; }
.solar-status a { color: var(--theme-link); text-decoration: underline; }
.solar-error { color: var(--theme-danger); }
</style>
