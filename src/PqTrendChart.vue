<script setup lang="ts">
import './business-page.css'
import './pq-charts.css'
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { Download } from 'lucide-vue-next'
import ChartTraceReveal from './ChartTraceReveal.vue'
import ChartDataStatus from './ChartDataStatus.vue'
import { prefersReducedMotion, subscribeReducedMotion } from './motionPreference'
import { powerQualityLinePairs, powerQualityPhases, type PqEvent, type PqMetric, type PqTrendSample } from './powerQuality'
import { axisTime, isReading, nearestTime, plotScale, pointTime, readingText } from './pqPlot'

type MetricScale = { label: string; unit: string; keys: readonly string[]; totalLabel?: string }

const props = defineProps<{
  samples: readonly PqTrendSample[]
  events?: readonly PqEvent[]
  selectedEventId?: string
  loading?: boolean
  error?: boolean
  emptyMessage?: string
  sourceLabel?: string
  embedded?: boolean
  exportable?: boolean
  samplingInterval?: number
  availableMetrics?: readonly PqMetric[]
  metricOverrides?: Partial<Record<PqMetric, MetricScale>>
}>()
const emit = defineEmits<{ openEvent: [id: string]; export: [samples: readonly PqTrendSample[], keys: readonly string[], label: string, unit: string] }>()
const metric = defineModel<PqMetric>('metric', { default: 'voltage' })
const pickedTime = defineModel<number | undefined>('pickedTime')
const heading = useId()
const plot = ref<HTMLElement>()
const trace = ref<InstanceType<typeof ChartTraceReveal>>()
const traceLayer = ref<SVGGElement>()
const width = ref(800)
const height = ref(305)
const hour = 3_600_000
const ranges = [{ value: .5, label: '30 分钟' }, { value: 2, label: '2 小时' }, { value: 6, label: '6 小时' }, { value: 0, label: '全部时段' }]
const interval = ref(0)
const rangeAnchor = ref<number>()
const hidden = ref<string[]>([])
const phases = powerQualityPhases
const total = ['total'] as const
const metrics = {
  voltage: { label: '相电压', unit: 'kV', keys: phases },
  current: { label: '相电流', unit: 'A', keys: phases },
  activePower: { label: '有功功率', unit: 'kW', keys: [...phases, 'total'] },
  powerFactor: { label: '功率因数', unit: '', keys: total },
  reactivePower: { label: '无功功率', unit: 'kvar', keys: total },
  apparentPower: { label: '视在功率', unit: 'kVA', keys: total },
  frequency: { label: '频率', unit: 'Hz', keys: total },
  voltageThd: { label: '电压总谐波畸变率', unit: '%', keys: phases },
  currentThd: { label: '电流总谐波畸变率', unit: '%', keys: phases },
  voltageUnbalance: { label: '电压不平衡度', unit: '%', keys: total },
  currentUnbalance: { label: '电流不平衡度', unit: '%', keys: total },
  flickerPst: { label: '短时闪变 Pst', unit: '', keys: powerQualityLinePairs },
} satisfies Record<PqMetric, MetricScale>
const definitions = computed<Record<PqMetric, MetricScale>>(() => ({ ...metrics, ...props.metricOverrides }))
const info = computed(() => definitions.value[metric.value])
const offered = computed(() => props.availableMetrics ?? (Object.keys(metrics) as PqMetric[]))
const sorted = computed(() => props.samples.filter(sample => isReading(sample.time)).slice().sort((a, b) => a.time - b.time))
const observedRange = computed(() => (sorted.value.at(-1)?.time ?? 0) - (sorted.value[0]?.time ?? 0))
const offeredRanges = computed(() => ranges.filter(item => !item.value || item.value * hour < observedRange.value))
const view = computed(() => {
  if (!interval.value) return sorted.value
  const earliest = sorted.value[0]?.time ?? 0
  const latest = sorted.value.at(-1)?.time ?? 0
  const duration = interval.value * hour
  const from = Math.max(earliest, Math.min(latest - duration, (rangeAnchor.value ?? latest) - duration / 2))
  return sorted.value.filter(sample => sample.time >= from && sample.time <= from + duration)
})
const span = computed(() => ({ from: view.value[0]?.time ?? 0, to: view.value.at(-1)?.time ?? 0 }))
const active = computed(() => pickedTime.value === undefined ? view.value.at(-1) : nearestTime(view.value, pickedTime.value))
const keys = computed(() => info.value.keys.filter(key => !hidden.value.includes(key)))
const readings = computed(() => view.value.flatMap(sample => keys.value.flatMap(key => {
  const value = sample.values[key]
  return isReading(value) ? [value] : []
})))
const hasValues = computed(() => readings.value.length > 0)
const selectedEvents = computed(() => hasValues.value ? (props.events ?? []).filter(event =>
  event.time >= span.value.from && event.time <= span.value.to).slice().sort((a, b) => a.time - b.time) : [])
const focusedEvent = computed(() => selectedEvents.value.find(event =>
  event.id === props.selectedEventId || (!props.selectedEventId && event.peakTime === pickedTime.value)))
const domain = computed(() => plotScale(readings.value))
const edge = computed(() => ({ left: width.value < 420 ? 43 : 54, right: width.value - 12, top: 23, bottom: height.value - 29 }))
const timeScale = computed(() => {
  const { from, to } = span.value
  if (!view.value.length) return []
  if (from === to) return [{ time: from, anchor: 'middle' }]
  const target = (to - from) / (width.value < 460 ? 3 : 6)
  const increments = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720, 1440, 2880, 7200]
  const step = (increments.find(minutes => minutes * 60_000 >= target) ?? 14_400) * 60_000
  const padding = (to - from) * 45 / Math.max(1, edge.value.right - edge.value.left)
  const offset = 8 * hour
  const ticks = [{ time: from, anchor: 'start' }]
  for (let time = Math.ceil((from + offset) / step) * step - offset; time < to; time += step) {
    if (time > from + padding && time < to - padding) ticks.push({ time, anchor: 'middle' })
  }
  ticks.push({ time: to, anchor: 'end' })
  return ticks
})
const longestGap = computed(() => {
  if (props.samplingInterval && props.samplingInterval > 0) return 2.5 * props.samplingInterval
  const steps = view.value.slice(1).map((sample, index) => sample.time - view.value[index]!.time).filter(step => step > 0).sort((a, b) => a - b)
  if (steps.length < 3) return Infinity
  return 2.5 * steps[Math.floor(steps.length / 2)]!
})
const traces = computed(() => keys.value.map(key => {
  const segments: { time: number; value: number }[][] = []
  let segment: { time: number; value: number }[] = []
  for (const sample of view.value) {
    const value = sample.values[key]
    if (!isReading(value) || (segment.length && sample.time - segment.at(-1)!.time > longestGap.value)) {
      if (segment.length) segments.push(segment)
      segment = []
    }
    if (isReading(value)) segment.push({ time: sample.time, value })
  }
  if (segment.length) segments.push(segment)
  return { key, segments }
}))
const dataStatus = computed(() => {
  if (props.loading) return { state: 'loading' as const, message: '正在读取质量趋势…' }
  if (props.error) return { state: 'error' as const, message: '质量趋势读取失败' }
  return { state: 'empty' as const, message: props.emptyMessage || '所选指标或时段没有有效样本' }
})
const selectionKey = computed(() => metric.value + ':' + interval.value)

function phaseClass(key: string) {
  return 'pq-phase-' + (key === 'AB' ? 'a' : key === 'BC' ? 'b' : key === 'CA' ? 'c' : key.toLowerCase())
}

function seriesLabel(key: string) {
  if (key === 'total') return info.value.totalLabel ?? (info.value.keys.length === 1 ? info.value.label : '总有功')
  return key.length === 2 ? key + ' 线' : key + ' 相'
}

function x(time: number) {
  const { from, to } = span.value
  const { left, right } = edge.value
  return from === to ? (left + right) / 2 : left + (right - left) * (time - from) / (to - from)
}

function y(value: number) {
  const { minimum, maximum } = domain.value
  const { top, bottom } = edge.value
  return bottom - (bottom - top) * (value - minimum) / (maximum - minimum)
}

function line(segment: { time: number; value: number }[]) {
  return segment.map((point, index) => (index ? 'L' : 'M') + x(point.time).toFixed(2) + ' ' + y(point.value).toFixed(2)).join(' ')
}

function fill(segment: { time: number; value: number }[]) {
  return line(segment) + ' L' + x(segment.at(-1)!.time) + ' ' + edge.value.bottom +
    ' L' + x(segment[0]!.time) + ' ' + edge.value.bottom + ' Z'
}

function toggle(key: string) {
  if (hidden.value.includes(key)) hidden.value = hidden.value.filter(item => item !== key)
  else if (keys.value.length > 1) hidden.value = [...hidden.value, key]
  trace.value?.finish()
}

function chooseTime(time: number) {
  trace.value?.finish()
  pickedTime.value = time
}

function chooseEvent(event: PqEvent) {
  chooseTime(event.peakTime)
  if (event.phase) hidden.value = hidden.value.filter(key => key !== event.phase)
  emit('openEvent', event.id)
}

function chooseEventId(id: string) {
  const event = selectedEvents.value.find(item => item.id === id)
  if (event) chooseEvent(event)
}

function pointer(event: PointerEvent) {
  if (!plot.value || !hasValues.value || event.button !== 0) return
  const bounds = plot.value.getBoundingClientRect()
  const localX = (event.clientX - bounds.left) * width.value / bounds.width
  const localY = (event.clientY - bounds.top) * height.value / bounds.height
  if (localX < edge.value.left || localX > edge.value.right) return
  const marker = selectedEvents.value.find(item => localY < edge.value.top + 16 && Math.abs(x(item.time) - localX) < 8)
  if (marker) { chooseEvent(marker); return }
  const ratio = (localX - edge.value.left) / (edge.value.right - edge.value.left)
  const target = nearestTime(view.value, span.value.from + (span.value.to - span.value.from) * ratio)
  if (target) chooseTime(target.time)
}

function step(amount: number) {
  const current = active.value ? view.value.indexOf(active.value) : 0
  const target = view.value[Math.max(0, Math.min(view.value.length - 1, current + amount))]
  if (target) chooseTime(target.time)
}

function jump(end: boolean) {
  const target = end ? view.value.at(-1) : view.value[0]
  if (target) chooseTime(target.time)
}

function selectRange(next: number) {
  rangeAnchor.value = pickedTime.value
  interval.value = next
}

watch(metric, () => { hidden.value = [] })
watch(() => props.selectedEventId, eventId => {
  const phase = props.events?.find(event => event.id === eventId)?.phase
  if (phase) hidden.value = hidden.value.filter(key => key !== phase)
})
watch(pickedTime, time => {
  if (time !== undefined && interval.value && (time < span.value.from || time > span.value.to)) rangeAnchor.value = time
})
watch(offeredRanges, values => { if (!values.some(item => item.value === interval.value)) interval.value = 0 })

let observer: ResizeObserver | undefined
let updateAnimation: Animation | undefined
let stopMotionPreference: (() => void) | undefined
const settleUpdate = () => { updateAnimation?.cancel(); updateAnimation = undefined }
watch([selectionKey, () => props.samples], ([selection, latest], [previousSelection, previous]) => {
  if (selection !== previousSelection) { settleUpdate(); return }
  if (!stopMotionPreference || prefersReducedMotion() || !traceLayer.value || !hasValues.value || latest.length !== previous.length ||
    !latest.every((sample, index) => sample.time === previous[index]?.time)) return
  const updated = latest.some((sample, index) => keys.value.some(key =>
    isReading(sample.values[key]) && isReading(previous[index]?.values[key]) && sample.values[key] !== previous[index]?.values[key]))
  if (!updated) return
  settleUpdate()
  updateAnimation = traceLayer.value.animate([{ opacity: .62 }, { opacity: 1 }], {
    duration: 270, easing: 'cubic-bezier(.22,.68,.25,1)',
  })
}, { flush: 'post' })
onMounted(() => {
  stopMotionPreference = subscribeReducedMotion(settleUpdate)
  observer = new ResizeObserver(([entry]) => {
    if (!entry?.contentRect.width || !entry.contentRect.height) return
    width.value = entry.contentRect.width
    height.value = entry.contentRect.height
  })
  if (plot.value) observer.observe(plot.value)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  stopMotionPreference?.()
  settleUpdate()
})
</script>

<template>
  <section class="business-surface pq-chart-panel pq-trend" :class="{ 'pq-chart-embedded': embedded }" data-route-motion="off" :aria-labelledby="heading">
    <header class="pq-chart-head">
      <div :class="{ 'sr-only': embedded }"><h2 :id="heading">质量趋势</h2><p v-if="sourceLabel">{{ sourceLabel }}</p></div>
      <div class="pq-chart-tools">
        <label class="pq-chart-field">趋势指标
          <select v-model="metric" aria-label="趋势指标">
            <option v-for="key in offered" :key="key" :value="key">{{ definitions[key].label }}</option>
          </select>
        </label>
        <div class="business-segments pq-trend-ranges" role="group" aria-label="趋势时间范围">
          <button v-for="rangeOption in offeredRanges" :key="rangeOption.value" type="button" :aria-pressed="interval === rangeOption.value" @click="selectRange(rangeOption.value)">{{ rangeOption.label }}</button>
        </div>
      </div>
      <button v-if="exportable" type="button" class="pq-control pq-chart-export" aria-label="导出趋势 CSV" :disabled="!hasValues" @click="emit('export', view, keys, info.label, info.unit)">
        <Download :size="15" :stroke-width="1.5" aria-hidden="true" /><span>导出 CSV</span>
      </button>
    </header>
    <div class="pq-chart-filters">
      <div v-if="info.keys.length > 1" class="pq-series-filter" role="group" aria-label="趋势曲线">
        <button v-for="key in info.keys" :key="key" type="button" :class="phaseClass(key)" :aria-pressed="keys.includes(key)"
          :disabled="keys.length === 1 && keys.includes(key)" @click="toggle(key)">
          <i class="pq-series-dot" aria-hidden="true" />{{ seriesLabel(key) }}
        </button>
      </div>
      <span v-if="view.length && !embedded" class="pq-reading-label">站点时间 · {{ pointTime(span.from) }} 至 {{ pointTime(span.to) }}</span>
      <label v-if="selectedEvents.length" class="pq-chart-field pq-trend-event">
        <span>事件定位</span>
        <select aria-label="事件定位" :value="focusedEvent?.id ?? ''" @change="chooseEventId(($event.target as HTMLSelectElement).value)">
          <option value="" disabled>选择事件</option>
          <option v-for="event in selectedEvents" :key="event.id" :value="event.id">{{ axisTime(event.time, 0) }} {{ event.label }}</option>
        </select>
      </label>
    </div>
    <div ref="plot" class="pq-trend-plot" role="group" :tabindex="hasValues ? 0 : undefined"
      :aria-label="hasValues ? '质量趋势图，可用左右键逐点查看，Home 和 End 跳到首尾' : '质量趋势图'"
      :aria-busy="loading && !hasValues" @keydown.left.prevent="step(-1)" @keydown.right.prevent="step(1)"
      @keydown.home.prevent="jump(false)" @keydown.end.prevent="jump(true)">
      <svg class="pq-trend-canvas" :viewBox="`0 0 ${width} ${height}`" aria-hidden="true" @pointerdown="pointer">
        <text :x="edge.left - 7" y="12" text-anchor="end">{{ info.unit || 'Pst' }}</text>
        <g v-for="tick in domain.ticks" :key="tick">
          <line class="pq-trend-grid" :x1="edge.left" :x2="edge.right" :y1="y(tick)" :y2="y(tick)" />
          <text v-if="hasValues" :x="edge.left - 7" :y="y(tick) + 4" text-anchor="end">{{ readingText(tick) }}</text>
        </g>
        <g v-for="mark in timeScale" :key="mark.time">
          <line class="pq-trend-grid pq-trend-vertical" :x1="x(mark.time)" :x2="x(mark.time)" :y1="edge.top" :y2="edge.bottom" />
          <text :x="x(mark.time)" :y="height - 8" :text-anchor="mark.anchor">{{ axisTime(mark.time, span.to - span.from) }}</text>
        </g>
        <ChartTraceReveal ref="trace" :selection="selectionKey" :ready="hasValues" :left="edge.left" :right="edge.right" :height="height">
          <g ref="traceLayer" class="pq-trend-traces">
            <g v-for="series in traces" :key="series.key" :class="phaseClass(series.key)" :data-pq-series="series.key">
              <template v-for="segment in series.segments" :key="segment[0]!.time">
                <path v-if="segment.length > 1 && keys.length === 1" class="pq-trend-fill" :d="fill(segment)" />
                <path v-if="segment.length > 1" class="pq-trend-line" :d="line(segment)" />
                <circle v-else class="pq-trend-point" :cx="x(segment[0]!.time)" :cy="y(segment[0]!.value)" r="2.8" />
              </template>
            </g>
          </g>
        </ChartTraceReveal>
        <g v-for="event in selectedEvents" :key="event.id" :data-pq-event-marker="event.id" class="pq-trend-marker" :class="{ 'is-current': focusedEvent?.id === event.id }">
          <title>{{ event.label }}</title>
          <line :x1="x(event.time)" :x2="x(event.time)" :y1="edge.top" :y2="edge.bottom" />
          <path :d="`M ${x(event.time) - 4} ${edge.top} h 8 l -4 6 z`" />
          <rect class="pq-marker-target" :x="x(event.time) - 8" :y="edge.top - 8" width="16" height="24" />
        </g>
        <g v-if="active && hasValues && pickedTime !== undefined">
          <line class="pq-trend-cursor" :x1="x(active.time)" :x2="x(active.time)" :y1="edge.top" :y2="edge.bottom" />
          <template v-for="key in keys" :key="key">
            <circle v-if="isReading(active.values[key])" class="pq-trend-point" :class="phaseClass(key)" :cx="x(active.time)" :cy="y(active.values[key])" r="4" />
          </template>
        </g>
      </svg>
      <ChartDataStatus v-if="!hasValues" :state="dataStatus.state" :message="dataStatus.message" />
    </div>
    <div v-if="active && hasValues" class="pq-trend-readings" role="status" aria-label="同一时刻读数">
      <div><span class="pq-reading-label">同刻读数</span><time :datetime="new Date(active.time).toISOString()">{{ pointTime(active.time) }}</time></div>
      <div v-for="key in keys" :key="key" class="pq-trend-reading" :class="phaseClass(key)">
        <span class="pq-reading-label"><i class="pq-series-dot" aria-hidden="true" />{{ seriesLabel(key) }}</span>
        <strong class="pq-reading-value">{{ isReading(active.values[key]) ? readingText(active.values[key]) : '缺测' }}
          <small v-if="isReading(active.values[key]) && info.unit">{{ info.unit }}</small>
        </strong>
      </div>
    </div>
  </section>
</template>

<style scoped>
.pq-trend-ranges { flex-wrap: wrap; }
.pq-trend-ranges button:active { scale: none; }
.pq-trend-plot { position: relative; height: clamp(240px, 39vh, 390px); min-width: 0; }
.pq-chart-embedded .pq-trend-plot { height: clamp(220px, calc(100dvh - 454px), 530px); }
.pq-chart-embedded .pq-chart-filters:empty { display: none; }
.pq-chart-export { margin-inline-start: auto; }
.pq-trend-plot:focus-visible { outline-offset: -3px; }
.pq-trend-canvas { display: block; width: 100%; height: 100%; touch-action: pan-y; }
.pq-trend-plot[tabindex] .pq-trend-canvas { cursor: crosshair; }
.pq-trend-canvas text { fill: var(--theme-chart-axis); font-size: 11px; font-variant-numeric: tabular-nums; }
.pq-trend-grid { stroke: var(--theme-chart-grid); stroke-width: 1; opacity: .64; }
.pq-trend-vertical { stroke-dasharray: 2 5; opacity: .48; }
.pq-trend-line { fill: none; stroke: var(--pq-series); stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: var(--pq-line-dash, none); }
.pq-trend-fill { fill: color-mix(in srgb, var(--pq-series) 14%, transparent); }
.pq-trend-point { fill: var(--pq-series); stroke: var(--theme-surface); stroke-width: 1.2; }
.pq-trend-marker { fill: var(--theme-warning); stroke: var(--theme-warning); }
.pq-trend-marker line { stroke-dasharray: 3 4; opacity: .66; }
.pq-marker-target { fill: transparent; stroke: transparent; cursor: pointer; }
.pq-trend-marker:hover path, .pq-trend-marker.is-current path { stroke-width: 2; }
.pq-trend-marker.is-current line { opacity: 1; }
.pq-trend-cursor { stroke: var(--theme-text-muted); stroke-width: 1; stroke-dasharray: 2 4; }
.pq-trend-readings {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(108px, 1fr));
  gap: 4px 14px;
  padding: 4px 16px;
  border-block-start: 1px solid var(--business-rule);
  background: var(--theme-surface-muted);
}
.pq-trend-readings > div { display: grid; align-content: center; gap: 2px; min-height: 38px; }
.pq-trend-readings span { display: flex; align-items: center; gap: 6px; }
.pq-trend-readings strong { font-size: 16px; }
.pq-trend-readings time { white-space: nowrap; font-size: 12px; }
.pq-trend-event { margin-inline-start: auto; }
.pq-trend-event > span::before {
  display: inline-block;
  margin-inline-end: 4px;
  border: 4px solid transparent;
  border-block-start-color: var(--theme-warning);
  transform: translateY(3px);
  content: '';
}
@media (max-width: 560px) {
  .pq-chart-embedded .pq-chart-head:has(.pq-chart-export) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) max-content;
  }
  .pq-chart-embedded .pq-chart-head:has(.pq-chart-export) .pq-chart-tools { display: contents; }
  .pq-chart-embedded .pq-trend-ranges { grid-column: 1 / -1; grid-row: 2; justify-self: start; }
  .pq-chart-embedded .pq-chart-export { grid-column: 2; grid-row: 1; }
  .pq-chart-embedded .pq-chart-filters { flex-direction: row; align-items: center; }
  .pq-chart-embedded .pq-trend-event { gap: 4px; }
  .pq-chart-embedded .pq-trend-event > span { font-size: 0; }
  .pq-chart-embedded .pq-trend-event > span::before { margin-inline-end: 0; }
  .pq-trend-plot, .pq-chart-embedded .pq-trend-plot { height: 244px; }
  .pq-trend-readings { padding-inline: 8px; }
}
</style>
