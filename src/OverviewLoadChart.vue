<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import ChartDataStatus from './ChartDataStatus.vue'
import ChartTraceReveal from './ChartTraceReveal.vue'

import type { HistorySample as Sample, BackfillRange } from './useMonitoringFeed'
import { backfillBands } from './backfillBands'
type Reading = Sample & { value: number }
const props = withDefaults(defineProps<{
  samples: Sample[]
  backfillRanges?: BackfillRange[]
  hours: number
  empty: string
  loadingMessage?: string
  error?: boolean
  unit: string
  precision?: number
  label?: string
  tone?: 'theme'
  range?: { start: number; end: number }
  markerTime?: number
  selection?: string
}>(), { label: '主进线有功功率曲线' })
const chart = ref<HTMLDivElement>()
const reveal = ref<InstanceType<typeof ChartTraceReveal>>()
const size = ref({ width: 680, height: 182 })
const activeIndex = ref<number | null>(null)
const fillId = useId()
const hour = 3_600_000
const minute = 60_000
const fullTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const shortTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const secondTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const dayTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' })

const plot = computed(() => ({ left: props.precision === 3 ? 60 : size.value.width < 450 ? 46 : 54, top: 22, right: size.value.width - 14, bottom: size.value.height - 25 }))
const values = computed(() => props.samples.flatMap(sample => hasValue(sample) ? [sample.value] : []))
const chartSelection = computed(() => JSON.stringify([props.hours, props.selection]))
const domain = computed(() => {
  if (!values.value.length) return { min: 0, max: 1, step: .25 }
  const low = Math.min(...values.value)
  const high = Math.max(...values.value)
  // Millivolt and power factor readings can vary by only a few thousandths.
  const spread = props.precision === 3
    ? Math.max(high - low, Math.abs(high) * .001, .004)
    : Math.max(high - low, Math.abs(high) * .12, 1)
  const rawStep = spread * 1.18 / 4
  const magnitude = 10 ** Math.floor(Math.log10(rawStep))
  const step = ([1, 2, 2.5, 5, 10].map(value => value * magnitude).find(value => value >= rawStep) ?? rawStep)
  const min = Math.floor((low - spread * .08) / step) * step
  const max = Math.ceil((high + spread * .09) / step) * step
  return { min, max, step }
})
const ticks = computed(() => {
  const { min, max, step } = domain.value
  return Array.from({ length: Math.round((max - min) / step) + 1 }, (_, index) => min + index * step)
})
const span = computed(() => {
  if (props.range) return props.range
  const end = props.samples.at(-1)?.time ?? Date.now()
  const start = Math.min(props.samples[0]?.time ?? end, end - props.hours * hour)
  return { start, end }
})
const bands = computed(() => backfillBands([props], span.value, plot.value.left, plot.value.right))
const timeTicks = computed(() => {
  const { start, end } = span.value
  if (end > start && end - start < 3 * minute) {
    // On a new stream there may be only seconds between the first and latest sample.
    const intervals = Math.max(1, Math.min(5, Math.floor((plot.value.right - plot.value.left) / 104), Math.floor((end - start) / 1000)))
    return Array.from({ length: intervals + 1 }, (_, index) => {
      const time = Math.round(start + (end - start) * index / intervals)
      return { time, x: x(time), label: secondTime.format(time), anchor: index === 0 ? 'start' : index === intervals ? 'end' : 'middle' }
    })
  }
  const count = size.value.width < 500 ? 3 : 6
  const ticks = [1, 2, 5, 10, 15, 20, 30, 60, 90, 120, 180, 240, 360, 480, 720, 1440, 2880, 4320]
  const step = (ticks.find(tick => tick * minute >= (end - start) / count) ?? 4320) * minute
  const dayStart = new Date(start)
  dayStart.setHours(0, 0, 0, 0)
  const origin = dayStart.getTime()
  const format = end - start > 30 * hour ? dayTime : shortTime
  const result = []
  for (let time = origin + Math.ceil((start - origin) / step) * step; time <= end; time += step) {
    const position = x(time)
    result.push({ time, x: position, label: format.format(time), anchor: position - plot.value.left < 25 ? 'start' : plot.value.right - position < 25 ? 'end' : 'middle' })
  }
  return result
})
const segments = computed(() => {
  const lines: Reading[][] = []
  let line: Reading[] = []
  for (const sample of props.samples) {
    if (!hasValue(sample)) {
      if (line.length) lines.push(line)
      line = []
    } else {
      line.push({ time: sample.time, value: sample.value })
    }
  }
  if (line.length) lines.push(line)
  return lines.map(readings => {
    const first = readings[0]!
    const last = readings.at(-1)!
    const trace = smoothTrace(readings)
    const area = `${trace} L${x(last.time)} ${plot.value.bottom} L${x(first.time)} ${plot.value.bottom} Z`
    return { first, last, trace, area, count: readings.length }
  })
})
const current = computed(() => props.samples.at(-1))
const active = computed(() => activeIndex.value === null ? undefined : props.samples[activeIndex.value])
const marker = computed(() => props.markerTime !== undefined &&
  props.markerTime >= span.value.start && props.markerTime <= span.value.end ? x(props.markerTime) : undefined)
const tooltipStyle = computed(() => {
  if (!active.value) return undefined
  const position = x(active.value.time)
  return position > size.value.width - 163 ? { right: `${size.value.width - position + 9}px` } : { left: `${position + 9}px` }
})

function x(time: number) {
  return plot.value.left + (time - span.value.start) / Math.max(span.value.end - span.value.start, 1) * (plot.value.right - plot.value.left)
}

function y(value: number) {
  const { min, max } = domain.value
  return plot.value.bottom - (value - min) / (max - min) * (plot.value.bottom - plot.value.top)
}

function hasValue(sample: Sample): sample is Reading {
  return sample.value !== null && Number.isFinite(sample.value)
}

function smoothTrace(readings: Reading[]) {
  const positions = readings.map(sample => ({ x: x(sample.time), y: y(sample.value) }))
  const spans = positions.slice(1).map((point, index) => point.x - positions[index]!.x)
  const slopes = spans.map((span, index) => span > 0 ? (positions[index + 1]!.y - positions[index]!.y) / span : 0)
  const tangents = positions.map((_, index) => {
    const before = slopes[index - 1]
    const after = slopes[index]
    if (before === undefined || after === undefined) return before ?? after ?? 0
    if (before * after <= 0) return 0
    const left = spans[index - 1]!
    const right = spans[index]!
    const beforeWeight = 2 * right + left
    const afterWeight = right + 2 * left
    return (beforeWeight + afterWeight) / (beforeWeight / before + afterWeight / after)
  })
  // Monotone cubic interpolation passes through every sample without overshooting a measured peak.
  const fix = (value: number) => value.toFixed(2)
  let trace = `M${fix(positions[0]!.x)} ${fix(positions[0]!.y)}`
  spans.forEach((span, index) => {
    const from = positions[index]!
    const to = positions[index + 1]!
    const offset = span / 3
    trace += ` C${fix(from.x + offset)} ${fix(from.y + tangents[index]! * offset)} ${fix(to.x - offset)} ${fix(to.y - tangents[index + 1]! * offset)} ${fix(to.x)} ${fix(to.y)}`
  })
  return trace
}

function axisValue(value: number) {
  return Math.abs(value) >= 10000 ? `${(value / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 1 })}k` : value.toLocaleString('zh-CN', { maximumFractionDigits: props.precision ?? 2 })
}

function followPointer(event: PointerEvent) {
  if (!chart.value || !props.samples.length || !values.value.length) return
  const position = event.clientX - chart.value.getBoundingClientRect().left
  if (position < plot.value.left || position > plot.value.right) {
    activeIndex.value = null
    return
  }
  let nearest = 0
  for (let index = 1; index < props.samples.length; index++) {
    if (Math.abs(position - x(props.samples[index]!.time)) < Math.abs(position - x(props.samples[nearest]!.time))) nearest = index
  }
  reveal.value?.finish()
  activeIndex.value = nearest
}

function selectSample(direction: number) {
  if (!values.value.length) return
  reveal.value?.finish()
  const next = activeIndex.value === null ? props.samples.length - 1 : activeIndex.value + direction
  activeIndex.value = Math.min(props.samples.length - 1, Math.max(0, next))
}

let observer: ResizeObserver | undefined
onMounted(() => {
  if (!chart.value) return
  observer = new ResizeObserver(([entry]) => {
    if (entry && entry.contentRect.width && entry.contentRect.height) {
      size.value = { width: entry.contentRect.width, height: entry.contentRect.height }
    }
  })
  observer.observe(chart.value)
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => props.samples, () => { activeIndex.value = null })
</script>

<template>
  <div ref="chart" class="load-chart" data-route-motion="off" :class="{ 'is-themed': tone === 'theme' }" :tabindex="values.length ? 0 : undefined"
    :aria-label="label + (bands.length ? '，含离线补传' : '') + (values.length ? '，可用方向键查看采样值' : '')"
    @pointermove="followPointer" @pointerdown="followPointer" @pointerleave="activeIndex = null"
    @keydown.left.prevent="selectSample(-1)" @keydown.right.prevent="selectSample(1)"
    @keydown.esc="activeIndex = null" @blur="activeIndex = null">
    <svg class="load-svg" :viewBox="`0 0 ${size.width} ${size.height}`" aria-hidden="true">
      <defs>
        <linearGradient :id="fillId" x1="0" x2="0" y1="0" y2="1">
          <stop class="area-start" offset="0%" />
          <stop class="area-end" offset="100%" />
        </linearGradient>
      </defs>
      <text class="unit" :x="plot.left - 9" y="10" text-anchor="end">{{ unit }}</text>
      <rect v-for="band in bands" :key="band.x" class="backfill-band" v-bind="band" :y="plot.top" :height="plot.bottom - plot.top" />
      <text v-if="bands.length" class="backfill-label" :x="plot.right" y="12" text-anchor="end">离线补传</text>
      <g v-for="value in ticks" :key="value">
        <line class="gridline" :x1="plot.left" :x2="plot.right" :y1="y(value)" :y2="y(value)" />
        <text v-if="values.length" class="tick" :x="plot.left - 9" :y="y(value) + 3.7" text-anchor="end">{{ axisValue(value) }}</text>
      </g>
      <g v-for="tick in timeTicks" :key="tick.time">
        <line class="gridline vertical" :x1="tick.x" :x2="tick.x" :y1="plot.top" :y2="plot.bottom" />
        <text v-if="samples.length" class="tick" :x="tick.x" :y="size.height - 7" :text-anchor="tick.anchor">{{ tick.label }}</text>
      </g>
      <line class="baseline" :x1="plot.left" :x2="plot.right" :y1="plot.bottom" :y2="plot.bottom" />
      <ChartTraceReveal ref="reveal" :selection="chartSelection" :ready="Boolean(values.length)" :left="plot.left" :right="plot.right" :height="size.height">
        <g v-for="segment in segments" :key="segment.first.time">
          <path v-if="segment.count > 1" :d="segment.area" :fill="`url(#${fillId})`" />
          <path v-if="segment.count > 1" class="trace" :d="segment.trace" />
          <circle v-else class="marker" :cx="x(segment.first.time)" :cy="y(segment.first.value)" r="3.4" />
        </g>
        <circle v-if="!active && current && hasValue(current)" class="marker" :cx="x(current.time)" :cy="y(current.value)" r="3.5" />
      </ChartTraceReveal>
      <line v-if="marker !== undefined" class="event-marker" :x1="marker" :x2="marker" :y1="plot.top" :y2="plot.bottom" />
      <g v-if="active">
        <line class="crosshair" :x1="x(active.time)" :x2="x(active.time)" :y1="plot.top" :y2="plot.bottom" />
        <circle v-if="hasValue(active)" class="marker" :cx="x(active.time)" :cy="y(active.value)" r="4.4" />
      </g>
    </svg>
    <ChartDataStatus v-if="!values.length" class="chart-empty" :message="loadingMessage || empty"
      :state="loadingMessage ? 'loading' : error ? 'error' : 'empty'" />
    <div v-if="active" class="chart-tooltip" :style="tooltipStyle" role="status">
      <time :datetime="new Date(active.time).toISOString()">{{ fullTime.format(active.time) }}</time>
      <span v-if="active.backfilled">离线补传<template v-if="active.receivedAt"> · {{ secondTime.format(active.receivedAt) }} 收到</template></span>
      <strong>{{ !hasValue(active) ? '采集断流' : `${active.value.toLocaleString('zh-CN', { maximumFractionDigits: precision ?? 2 })} ${unit}` }}</strong>
    </div>
  </div>
</template>

<style scoped>
.load-chart { position: relative; min-width: 0; min-height: 150px; width: 100%; height: 100%; outline-offset: -2px; }
.load-chart:focus-visible { outline: 1px solid var(--load-focus, #579ff2); }
.load-svg { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.gridline { stroke: var(--load-grid, #2d3d53); stroke-width: 1; opacity: .65; }
.vertical { stroke-dasharray: 3 5; opacity: var(--load-vertical-opacity, .43); }
.baseline { stroke: var(--load-baseline, #3b516b); stroke-width: 1; }
.backfill-band { fill:var(--load-event,#f2a866); fill-opacity:.18; stroke:var(--load-event,#f2a866); stroke-opacity:.65 }
.backfill-label { fill:var(--load-event,#f2a866); font-size:12px }
.tick, .unit { font: var(--chart-tick-size, 11px) var(--ov-mono, var(--mono)); fill: var(--load-axis, #a1b4ca); }
.unit { fill: var(--load-axis, #b6c8dc); font-size: 10px; }
.trace { fill: none; stroke: var(--load-trace, #79b9ed); stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.area-start { stop-color: var(--load-fill, #79b9ed); stop-opacity: var(--load-area-opacity, .19); }
.area-end { stop-color: var(--load-fill, #79b9ed); stop-opacity: .015; }
.marker { fill: var(--load-marker, #8bd7ff); stroke: var(--load-marker-edge, #192c42); stroke-width: 1.7; }
.crosshair { stroke: var(--load-crosshair, #a8c7e6); stroke-width: 1; stroke-dasharray: 4 4; }
.event-marker { stroke: var(--load-event, #f2a866); stroke-width: 1.4; stroke-dasharray: 5 3; }
.chart-empty { inset: 12% 14px 20% 50px; --chart-status-color: var(--load-axis, #a4b5c9); }
.chart-tooltip { position: absolute; top: 12px; display: grid; gap: 6px; min-width: 105px; padding: 8px 11px; background: var(--load-tooltip, #1a2027); border: 1px solid var(--load-tooltip-box, #46515d); border-radius: 8px; color: var(--load-tooltip-text, #b4c6db); font: 11px var(--ov-mono, var(--mono)); box-shadow: 0 4px 12px #080f1b2e; pointer-events: none; }
.chart-tooltip strong { color: var(--load-tooltip-text, #e4f4ff); font-size: 14px; font-weight: 650; }
.load-chart.is-themed {
  --load-grid: var(--theme-chart-grid);
  --load-baseline: var(--theme-chart-grid);
  --load-axis: var(--theme-chart-axis);
  --load-trace: var(--theme-chart-primary);
  --load-marker: var(--theme-chart-primary);
  --load-fill: var(--theme-chart-primary);
  --load-marker-edge: var(--theme-surface);
  --load-tooltip: var(--theme-surface-raised);
  --load-tooltip-box: var(--theme-input-border);
  --load-tooltip-text: var(--theme-text);
  --load-focus: var(--theme-focus);
  --load-crosshair: var(--theme-text-subtle);
  --load-event: var(--theme-warning);
  --chart-tick-size: 12px;
}
</style>
