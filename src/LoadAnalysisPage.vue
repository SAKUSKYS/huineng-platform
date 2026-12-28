<script setup lang="ts">
import { readPreferences } from './observingPreferences'
const preferredCircuit = readPreferences().circuit
import './business-page.css'
import './energy.css'
import { computed, inject, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import LoadPlanningPage from './LoadPlanningPage.vue'
import DemandAnalysisPage from './DemandAnalysisPage.vue'
import { Activity, CircleAlert, Download, RefreshCw } from 'lucide-vue-next'
import ChartTraceReveal from './ChartTraceReveal.vue'
import LoadAnalysisTabs from './LoadAnalysisTabs.vue'
import type { Point, Telemetry } from './model'
import { circuitList, coverageText, downloadReportCsv, filterHref, numberText, timeText, type EnergyHours } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import { analyzeLoad, loadCsvRows, offsetClock, readPower } from './loadAnalysis'
import { updateRouteQuery } from './navigation'
import { demoStation, projectName } from './projectProfile'
import { useEnergyHistory } from './useEnergyHistory'
import { useMonitorQuery } from './useMonitoringFeed'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; screen?: boolean }>()
const params = useMonitorQuery('load-analysis')
const demand = computed(() => params.value.get('tab') === 'demand')
const planning = computed(() => ['forecast', 'plan', 'response'].includes(params.value.get('tab') ?? ''))
const received = inject<Ref<Telemetry | undefined>>('receivedTelemetry')
const siteKey = computed(() => {
  const { site, delivery } = received?.value ?? {}
  return JSON.stringify([site?.instanceId, site?.projectId ?? projectName, site?.id ?? demoStation, delivery?.gatewayId, delivery?.mode])
})
const circuits = computed(() => circuitList(props.points))
const circuit = computed(() => circuits.value.find(item => item.id === (params.value.get('point') || preferredCircuit)) ?? circuits.value[0]!)
const requested = computed(() => !demand.value && !planning.value && (props.timestamp || props.points.length || props.telemetryError) ? [circuit.value] : [])
const hours = ref<EnergyHours>(168)
const { snapshot, pending, failures, stale, refresh } = useEnergyHistory(requested, hours)
const loading = computed(() => !requested.value.length || pending.value)
const plotMessage = computed(() => {
  if (!requested.value.length) return '正在读取测点目录'
  if (pending.value) return '正在读取功率历史'
  if (failures.value.length && !snapshot.value) return '功率历史读取失败，请刷新重试'
  return '这两个日期没有可绘制的功率区间'
})
const reference = computed(() => snapshot.value?.window.end ?? props.timestamp ?? Date.now())
const today = computed(() => siteDate(reference.value))
const oldest = computed(() => siteDate((snapshot.value?.window.start ?? reference.value - 7 * DAY) + 2 * DAY - 1))
const day = computed(() => {
  const selected = params.value.get('date')
  return selected && siteDayStart(selected) !== null && selected >= oldest.value && selected <= today.value ? selected : today.value
})
const chartSelection = computed(() => JSON.stringify([circuit.value.id, params.value.get('date')]))
const profile = computed(() => {
  const data = snapshot.value
  const feed = data?.reads.get(circuit.value.id)
  return feed && data ? analyzeLoad(feed.samples, hours.value, day.value, data.window) : undefined
})
const offset = ref<number>()
const plot = ref<SVGSVGElement>()
const reveal = ref<InstanceType<typeof ChartTraceReveal>>()
const width = ref(800)
const height = 258
const padding = { left: 50, right: 12, top: 12, bottom: 31 }
const duration = computed(() => profile.value?.duration ?? DAY)
const present = computed(() => Boolean(profile.value?.current.length || profile.value?.previous.length))
const selectedOffset = computed(() => Math.min(offset.value ?? duration.value, duration.value))
const pickedCurrent = computed(() => profile.value ? readPower(profile.value.current, selectedOffset.value) : null)
const pickedPrevious = computed(() => profile.value ? readPower(profile.value.previous, selectedOffset.value) : null)
const chartBounds = computed(() => {
  const intervals = [...(profile.value?.current ?? []), ...(profile.value?.previous ?? [])]
  const values = intervals.flatMap(item => [item.startPower, item.endPower])
  let low = Math.min(0, ...values)
  let high = Math.max(0, ...values)
  if (high === low) high = low + 1
  const rough = (high - low) / 5
  const order = 10 ** Math.floor(Math.log10(rough))
  const step = Number(([1, 2, 2.5, 5, 10].map(part => part * order).find(value => value >= rough) ?? rough).toPrecision(10))
  low = Math.floor(low / step) * step
  high = Math.ceil(high / step) * step
  return { low, high, ticks: Array.from({ length: Math.round((high - low) / step) + 1 }, (_, index) => low + index * step) }
})
const bottom = height - padding.bottom
const chartDuration = computed(() => Math.max(duration.value, 1))
const axisTicks = computed(() => {
  const intervals = width.value < 460 ? 3 : 6
  return Array.from({ length: intervals + 1 }, (_, index) => {
    const time = duration.value * index / intervals
    return { time, anchor: index === 0 ? 'start' : index === intervals ? 'end' : 'middle' }
  })
})
function x(time: number) {
  return padding.left + (width.value - padding.left - padding.right) * time / chartDuration.value
}
function y(value: number) {
  return bottom - (bottom - padding.top) * (value - chartBounds.value.low) / (chartBounds.value.high - chartBounds.value.low)
}
function line(intervals: NonNullable<typeof profile.value>['current']) {
  let end = -Infinity
  return intervals.map(interval => {
    const start = end === interval.start ? '' : 'M' + x(interval.start) + ' ' + y(interval.startPower)
    end = interval.end
    return start + 'L' + x(interval.end) + ' ' + y(interval.endPower)
  }).join(' ')
}
function move(event: PointerEvent) {
  if (!present.value || !plot.value) return
  const rect = plot.value.getBoundingClientRect()
  const local = event.clientX - rect.left - padding.left
  const ratio = Math.max(0, Math.min(1, local / (rect.width - padding.left - padding.right)))
  selectOffset(Math.round(ratio * duration.value / 60_000) * 60_000)
}
function selectOffset(time: number) {
  reveal.value?.finish()
  offset.value = time
}
let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (entry?.contentRect.width) width.value = entry.contentRect.width
  })
  if (plot.value) observer.observe(plot.value)
})
watch(plot, (current, previous) => {
  if (previous) observer?.unobserve(previous)
  if (current) observer?.observe(current)
}, { flush: 'post' })
onBeforeUnmount(() => observer?.disconnect())
watch([day, () => circuit.value.id], () => { offset.value = undefined })

const metrics = computed(() => {
  const value = profile.value
  const a = value?.currentReading
  const b = value?.previousReading
  return [
    { title: '峰值功率', current: numberText(a?.peak?.value), previous: numberText(b?.peak?.value), unit: 'kW',
      note: [a?.peak && '本日 ' + offsetClock(a.peak.time), b?.peak && '对照 ' + offsetClock(b.peak.time)].filter(Boolean).join(' · ') },
    { title: '谷值功率', current: numberText(a?.minimum?.value), previous: numberText(b?.minimum?.value), unit: 'kW',
      note: [a?.minimum && '本日 ' + offsetClock(a.minimum.time), b?.minimum && '对照 ' + offsetClock(b.minimum.time)].filter(Boolean).join(' · ') },
    { title: '平均功率', current: numberText(a?.average), previous: numberText(b?.average), unit: 'kW' },
    { title: '负荷率', current: a?.factor == null ? '—' : (100 * a.factor).toFixed(1), previous: b?.factor == null ? '—' : (100 * b.factor).toFixed(1), unit: '%' },
  ]
})
const coverage = computed(() => [
  { title: '本日覆盖', value: profile.value?.currentReading.coverage },
  { title: '对照日覆盖', value: profile.value?.previousReading.coverage },
  { title: '双方共同覆盖', value: profile.value?.overlap },
])
const syncedLabel = computed(() => {
  if (pending.value) return '正在读取功率历史'
  if (stale.value) return '刷新失败，保留上次数据'
  if (failures.value.length) return '功率历史暂不可用'
  return snapshot.value ? '更新于 ' + timeText(snapshot.value.updatedAt) : '正在读取测点目录'
})
const historyHref = computed(() => filterHref('history', 168, circuit.value.id, profile.value ? profile.value.start + selectedOffset.value : reference.value))
function exportCsv() {
  if (profile.value) downloadReportCsv(loadCsvRows(profile.value), '负荷分析-' + circuit.value.id + '-' + day.value + '.csv')
}
</script>

<template>
  <DemandAnalysisPage v-if="demand" :points="points" :timestamp="timestamp" :telemetry-error="telemetryError" />
  <LoadPlanningPage v-else-if="planning" :key="siteKey" :site-key="siteKey" :circuits="circuits" :circuit="circuit"
    :timestamp="timestamp" :telemetry-error="telemetryError" :site-name="received?.site?.name" />
  <main v-else class="business-page energy-view load-analysis" aria-labelledby="load-title">
    <header class="energy-header">
      <div class="energy-heading"><h1 id="load-title">负荷分析</h1></div>
      <div class="energy-actions">
        <span class="energy-status" :class="{ warn: failures.length || telemetryError }" role="status"><i />{{ syncedLabel }}</span>
        <button class="energy-button" type="button" :disabled="pending || !requested.length" @click="refresh"><RefreshCw :size="15" />刷新</button>
        <button class="energy-button energy-primary" type="button" :disabled="!profile" @click="exportCsv"><Download :size="15" />导出 CSV</button>
      </div>
    </header>
    <LoadAnalysisTabs active="load" :point="circuit.id" :date="day" />

    <div class="energy-toolbar">
      <div class="energy-filters">
        <label class="energy-field">回路<select :value="circuit.id" @change="updateRouteQuery({ point: ($event.target as HTMLSelectElement).value })">
          <option v-for="item in circuits" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select></label>
        <label class="energy-field">分析日期<input :value="day" type="date" :min="oldest" :max="today"
          @change="updateRouteQuery({ date: ($event.target as HTMLInputElement).value })"></label>
      </div>
      <p class="load-window">
        <span v-if="profile">对照 {{ profile.previousDate }} · 两日均取 00:00–{{ offsetClock(profile.duration) }}（站点时间）</span>
      </p>
    </div>

    <section class="business-surface energy-summary load-metrics" aria-label="负荷指标">
      <div v-for="metric in metrics" :key="metric.title" class="energy-metric">
        <div><span>{{ metric.title }}</span><strong>{{ metric.current }} <small v-if="metric.current !== '—'">{{ metric.unit }}</small></strong>
          <span>对照 {{ metric.previous }}<template v-if="metric.previous !== '—'"> {{ metric.unit }}</template></span>
          <span v-if="metric.note !== undefined" class="metric-time"><span v-if="metric.note">{{ metric.note }}</span></span>
        </div>
      </div>
    </section>

    <div class="energy-grid load-grid">
      <section class="business-surface load-chart" data-route-motion="off" aria-labelledby="load-chart-title">
        <header class="energy-panel-head"><h2 id="load-chart-title"><Activity :size="16" />两日负荷曲线 <small>kW</small></h2>
          <div class="load-legend"><span><i />{{ day }}</span><span><i />{{ profile?.previousDate || '对照日' }}</span></div>
        </header>
        <div class="load-plot" :aria-busy="loading && !present">
          <svg ref="plot" class="load-canvas" :class="{ 'has-traces': present }" :viewBox="'0 0 ' + width + ' ' + height" aria-hidden="true" @pointermove="move" @pointerdown="move">
            <g v-for="value in chartBounds.ticks" :key="value">
              <line class="load-gridline" :x1="padding.left" :x2="width - padding.right" :y1="y(value)" :y2="y(value)" />
              <text v-if="present" :x="padding.left - 7" :y="y(value) + 4" text-anchor="end">{{ numberText(value) }}</text>
            </g>
            <text v-for="tick in axisTicks" :key="tick.time" :x="x(tick.time)" :y="height - 8" :text-anchor="tick.anchor">{{ offsetClock(tick.time) }}</text>
            <ChartTraceReveal ref="reveal" :selection="chartSelection" :ready="present" :left="padding.left" :right="width - padding.right" :height="height">
              <g v-if="profile">
                <path class="load-line previous" :d="line(profile.previous)" />
                <path class="load-line current" :d="line(profile.current)" />
              </g>
              <template #foreground="{ revealing }">
                <g v-if="present && !revealing">
                  <line class="load-crosshair" :x1="x(selectedOffset)" :x2="x(selectedOffset)" :y1="padding.top" :y2="bottom" />
                  <circle v-if="pickedCurrent !== null" class="load-dot current" :cx="x(selectedOffset)" :cy="y(pickedCurrent)" r="4" />
                  <circle v-if="pickedPrevious !== null" class="load-dot previous" :cx="x(selectedOffset)" :cy="y(pickedPrevious)" r="4" />
                </g>
              </template>
            </ChartTraceReveal>
          </svg>
          <p v-if="!present" class="energy-empty">
            <CircleAlert v-if="!loading && !failures.length" :size="19" aria-hidden="true" />{{ plotMessage }}
          </p>
        </div>
        <label class="load-slider">查看时刻 <output>{{ offsetClock(selectedOffset) }}</output>
          <input aria-label="查看时刻" type="range" min="0" :max="duration" step="60000" :value="selectedOffset" :disabled="!present"
            @input="selectOffset(Number(($event.target as HTMLInputElement).value))">
        </label>
      </section>

      <section class="business-surface load-readings" aria-label="时刻读数与覆盖率">
        <header class="energy-panel-head"><h2>时刻读数 <small>{{ offsetClock(selectedOffset) }}</small></h2><a class="energy-link" :href="historyHref">查看历史</a></header>
        <dl class="load-facts">
          <div><dt>{{ day }}</dt><dd>{{ !present ? '—' : pickedCurrent === null ? '缺测' : numberText(pickedCurrent) + ' kW' }}</dd></div>
          <div><dt>{{ profile?.previousDate || '对照日' }}</dt><dd>{{ !present ? '—' : pickedPrevious === null ? '缺测' : numberText(pickedPrevious) + ' kW' }}</dd></div>
        </dl>
        <header class="energy-panel-head"><h2>数据覆盖</h2></header>
        <dl class="load-facts">
          <div v-for="row in coverage" :key="row.title"><dt>{{ row.title }}</dt><dd>{{ row.value === undefined ? '—' : coverageText(row.value) }}</dd></div>
          <div><dt>共同覆盖时段平均功率差</dt><dd>{{ profile?.difference == null ? '—' : (profile.difference > 0 ? '+' : '') + numberText(profile.difference) + ' kW' }}</dd></div>
        </dl>
      </section>
    </div>
    <p class="energy-note load-note"><template v-if="snapshot?.reads.get(circuit.id)?.source === 'ingest'">网关采集 · </template>按有效时长加权 · 负荷率 = 平均功率 / 峰值功率</p>
  </main>
</template>

<style scoped>
.load-window { color: var(--energy-soft); font-size: 12px; }
.load-metrics { border-radius: var(--business-panel-radius); }
.load-metrics .metric-time { color: var(--energy-accent); }
.load-window, .load-metrics .metric-time { display: grid; font-variant-numeric: tabular-nums; }
.load-window > span, .load-metrics .metric-time > span,
.load-window::before, .load-metrics .metric-time::before { grid-area: 1 / 1; }
.load-window::before, .load-metrics .metric-time::before { visibility: hidden; }
.load-window::before { content: '对照 0000-00-00 · 两日均取 00:00–00:00（站点时间）'; }
.load-metrics .metric-time::before { content: '本日 00:00 · 对照 00:00'; }
.load-grid { grid-template-columns: minmax(0, 1.75fr) minmax(270px, 1fr); }
.load-legend, .load-legend span { display: flex; align-items: center; gap: 7px; color: var(--energy-soft); font-size: 12px; }
.load-legend { gap: 12px; }
.load-legend i { display: block; width: 14px; border-top: 2px solid var(--theme-chart-primary); }
.load-legend span + span i { border-top-color: var(--theme-chart-2); border-top-style: dashed; }
.load-plot { min-width: 0; position: relative; }
.load-canvas { display: block; width: 100%; height: 258px; touch-action: pan-y; }
.load-canvas.has-traces { cursor: crosshair; }
.load-canvas text { fill: var(--theme-chart-axis); font-size: 11px; font-variant-numeric: tabular-nums; }
.load-gridline { stroke: var(--theme-chart-grid); stroke-dasharray: 2 4; }
.load-crosshair { stroke: var(--energy-soft); stroke-dasharray: 4 4; }
.load-line { fill: none; stroke-width: 2; }
.load-line.current { stroke: var(--theme-chart-primary); }
.load-line.previous { stroke: var(--theme-chart-2); stroke-dasharray: 5 3; }
.load-dot.current { fill: var(--theme-chart-primary); }
.load-dot.previous { fill: var(--theme-chart-2); }
.load-plot .energy-empty { position: absolute; inset: 0 0 28px; pointer-events: none; }
.load-slider { display: flex; align-items: center; gap: 8px; min-height: 45px; padding: 8px 16px; color: var(--energy-soft); border-top: 1px solid var(--energy-rule); }
.load-slider input { flex: 1; min-width: 0; accent-color: var(--energy-accent); }
.load-slider output { color: var(--energy-text); font-variant-numeric: tabular-nums; }
.load-facts { margin: 0; padding: 0 16px 10px; }
.load-facts div { display: flex; gap: 12px; justify-content: space-between; padding: 9px 0; border-top: 1px solid var(--energy-rule); }
.load-facts dt { color: var(--energy-soft); }
.load-facts dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
.load-note { margin-top: 4px; }
@media (max-width: 1000px) {
  .load-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 520px) {
  .load-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .load-metrics .energy-metric:nth-child(3) { border-left: 0; }
  .load-metrics .energy-metric:nth-child(n+3) { border-top: 1px solid var(--energy-rule); }
}
</style>
