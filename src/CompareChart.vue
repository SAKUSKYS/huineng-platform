<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChartDataStatus from './ChartDataStatus.vue'
import ChartTraceReveal from './ChartTraceReveal.vue'
import { stamp, type HistorySample } from './useMonitoringFeed'
import { backfillBands } from './backfillBands'
import type { TrendSeries } from './trendReview'

const emit = defineEmits<{ select: [time: number]; brush: [span: { start: number; end: number }] }>()
const props = defineProps<{ series: TrendSeries[]; hours: number; unit: string; empty: string; loadingMessage?: string; error?: boolean
  timeZone?: string; sampleInterval?: number; window?: { start: number; end: number }; label?: string; zeroFloor?: boolean; precision?: number
  review?: boolean; selectable?: boolean; cursor?: number; formatTime?: (time: number) => string
  markers?: { time: number; label: string }[]; labelTimes?: number[] }>()
const target = ref<HTMLElement>()
const reveal = ref<InstanceType<typeof ChartTraceReveal>>()
const size = ref({ width: 640, height: 360 })
const activeTime = ref<number>()
const drag = ref<{ pointer: number; from: number; to: number }>()
const dragging = computed(() => drag.value && Math.abs(drag.value.to - drag.value.from) > 5)
const hour = 3_600_000
const intervals: Record<number, number> = { 1: 10_000, 6: 60_000, 24: 240_000, 168: 1_440_000 }
const axisTime = computed(() => new Intl.DateTimeFormat('zh-CN', { timeZone: props.timeZone,
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }))
const axisDate = computed(() => new Intl.DateTimeFormat('zh-CN', { timeZone: props.timeZone, month: '2-digit', day: '2-digit' }))
const tooltipTime = computed(() => props.timeZone && new Intl.DateTimeFormat('zh-CN', { timeZone: props.timeZone,
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }))
const format = computed(() => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: props.precision ?? 2 }))
const flat = computed(() => props.series.flatMap(series => series.samples))
const times = computed(() => [...new Set(flat.value.map(sample => sample.time))].sort((a, b) => a - b))
const right = computed(() => size.value.width - 16)
const bottom = computed(() => size.value.height - 28)
const left = computed(() => props.review ? Math.max(56, ...grid.value.map(v => format.value.format(v).length * 7 + 12)) : 56)
const top = 24
const end = computed(() => props.window?.end ?? times.value.at(-1) ?? Date.now())
const start = computed(() => props.window?.start ?? Math.min(times.value[0] ?? end.value, end.value - props.hours * hour))
const bands = computed(() => backfillBands(props.series, { start: start.value, end: end.value }, left.value, right.value))
const values = computed(() => flat.value.flatMap(sample => sample.value !== null && Number.isFinite(sample.value) ? [sample.value] : []))
const chartSelection = computed(() => JSON.stringify([props.hours, props.unit, props.series.map(series => series.id)]))
const scale = computed(() => {
  if (!values.value.length) return { min: 0, step: 1, max: 4 }
  const observedLow = Math.min(...values.value)
  const fromZero = props.zeroFloor && observedLow >= 0
  const low = fromZero ? 0 : observedLow
  const high = Math.max(...values.value)
  const spread = Math.max(high - low, Math.abs(high) * (props.review && low !== high ? 0 : .1), props.review ? 4 * 10 ** -(props.precision ?? 2) : .1)
  const rawStep = spread / 4
  const magnitude = 10 ** Math.floor(Math.log10(rawStep))
  const step = ([1, 2, 2.5, 5, 10].map(multiplier => multiplier * magnitude).find(tick => tick >= rawStep) ?? rawStep)
  const min = fromZero ? 0 : Math.floor((low - spread * .04) / step) * step
  const max = Math.ceil((high + spread * .04) / step) * step
  return { min, step, max }
})
const grid = computed(() => Array.from({ length: Math.round((scale.value.max - scale.value.min) / scale.value.step) + 1 }, (_, index) => scale.value.min + index * scale.value.step))
const ticks = computed(() => {
  if (props.labelTimes?.length) return props.labelTimes.filter(time => time >= start.value && time <= end.value).map(time => {
    const position = x(time)
    return { time, label: (props.hours > 24 ? axisDate.value : axisTime.value).format(time),
      anchor: position < left.value + 20 ? 'start' : position > right.value - 20 ? 'end' : 'middle' }
  })
  if (props.review) {
    const duration = end.value - start.value
    const seconds = duration < 15 * 60_000
    const days = duration > 24 * hour + 1000
    const format = new Intl.DateTimeFormat('zh-CN', { timeZone: props.timeZone,
      month: days ? '2-digit' : undefined, day: days ? '2-digit' : undefined, hour: '2-digit',
      minute: '2-digit', second: seconds ? '2-digit' : undefined, hourCycle: 'h23' })
    const count = Math.max(1, Math.min(12, Math.floor((right.value - left.value) / (days ? 106 : seconds ? 86 : 66)) - 1))
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 14400, 21600, 43200, 86400, 172800]
    const step = (steps.find(n => n * 1000 >= duration / count) ?? 172800) * 1000
    const offset = 8 * hour
    const ticks = []
    for (let t = Math.ceil((start.value + offset) / step) * step - offset; t <= end.value; t += step) {
      const pixel = x(t)
      ticks.push({ time: t, label: format.format(t), anchor: pixel < left.value + 18 ? 'start' : pixel > right.value - 32 ? 'end' : 'middle' })
    }
    // A seven-minute window on a phone may contain no round ten-minute tick.
    if (seconds && duration >= 1000 && ticks.length < 2 && right.value - left.value >= 130) {
      return [start.value, end.value].map((time, i) => ({ time, label: format.format(time), anchor: i ? 'end' : 'start' }))
    }
    return ticks
  }
  const count = size.value.width < 470 ? 3 : size.value.width < 1050 || props.hours > 24 ? 6 : 12
  return Array.from({ length: count + 1 }, (_, index) => {
    const time = start.value + (end.value - start.value) * index / count
    return { time, label: (props.hours > 24 ? axisDate.value : axisTime.value).format(time), anchor: index === 0 ? 'start' : index === count ? 'end' : 'middle' }
  })
})

function x(time: number) {
  return left.value + (right.value - left.value) * (time - start.value) / Math.max(1, end.value - start.value)
}

function y(value: number) {
  return bottom.value - (bottom.value - top) * (value - scale.value.min) / (scale.value.max - scale.value.min)
}

const markers = computed(() => (props.markers ?? []).filter(mark => mark.time >= start.value && mark.time <= end.value)
  .sort((a, b) => a.time - b.time).map((mark, index, values) => ({ ...mark, x: x(mark.time), labelY: top + 11 +
    (index && Math.abs(x(mark.time) - x(values[index - 1]!.time)) < 36 ? 14 : 0) })))

const lines = computed(() => props.series.map(series => {
  const segments: Array<Array<{ time: number; value: number }>> = []
  let segment: Array<{ time: number; value: number }> = []
  let gaps = 0
  for (const sample of series.samples) {
    if (sample.breakBefore || sample.value === null || !Number.isFinite(sample.value)) {
      if (segment.length) segments.push(segment)
      segment = []
      gaps++
    }
    if (sample.value !== null && Number.isFinite(sample.value)) {
      segment.push({ time: sample.time, value: sample.value })
    }
  }
  if (segment.length) segments.push(segment)
  return { ...series, segments, gaps }
}))

function path(segment: Array<{ time: number; value: number }>) {
  return segment.map(({ time, value }, index) => `${index ? 'L' : 'M'}${x(time).toFixed(2)} ${y(value).toFixed(2)}`).join(' ')
}

function closestReading(samples: HistorySample[], time: number) {
  if (!samples.length) return undefined
  if (props.review) return samples.find(sample => sample.time === time)
  const step = props.sampleInterval ?? intervals[props.hours] ?? 60_000
  const first = samples[0]!.time
  const last = samples.at(-1)!.time
  if (time < first - 1000 || time > last + 1000) return undefined
  let closest = samples[0]!
  for (const sample of samples) {
    if (Math.abs(sample.time - time) < Math.abs(closest.time - time)) closest = sample
  }
  return Math.abs(closest.time - time) <= step / 2 ? closest : undefined
}

const readings = computed(() => {
  const time = activeTime.value
  if (time === undefined) return []
  return props.series.map(series => {
    const sample = closestReading(series.samples, time)
    return { ...series, sample, value: sample?.value }
  })
})
const cursorDots = computed(() => {
  if (props.cursor == null) return []
  const time = props.cursor
  return props.series.flatMap(series => {
    const value = series.samples.find(sample => sample.time === time)?.value
    return value == null ? [] : [{ id: series.id, color: series.color, y: y(value) }]
  })
})
const tipPosition = computed(() => {
  const position = x(activeTime.value ?? end.value)
  return position > size.value.width - 220 ? { right: `${Math.min(size.value.width - position + 8, 56)}px` } : { left: `${position + 8}px` }
})

function begin(event: PointerEvent) {
  follow(event)
  if (!props.review || event.button !== 0 || !event.isPrimary || !target.value || activeTime.value == null) return
  const position = event.clientX - target.value.getBoundingClientRect().left
  target.value.setPointerCapture(event.pointerId)
  drag.value = { pointer: event.pointerId, from: position, to: position }
}

function finish(event: PointerEvent) {
  if (drag.value?.pointer !== event.pointerId) return
  follow(event)
  const { from, to } = drag.value
  const convert = (position: number) => Math.round(start.value +
    (position - left.value) * (end.value - start.value) / (right.value - left.value))
  const span = { start: convert(Math.min(from, to)), end: convert(Math.max(from, to)) }
  if (dragging.value && span.end > span.start) emit('brush', span)
  else if (activeTime.value != null) emit('select', activeTime.value)
  drag.value = undefined
  activeTime.value = undefined
}

function follow(event: PointerEvent) {
  if (!target.value || !times.value.length) return
  const position = event.clientX - target.value.getBoundingClientRect().left
  if (drag.value?.pointer === event.pointerId) {
    drag.value.to = Math.min(right.value, Math.max(left.value, position))
    if (dragging.value) {
      activeTime.value = undefined
      return
    }
  }
  activeTime.value = nearestTime(position)
  if (activeTime.value != null) reveal.value?.finish()
}

function nearestTime(position: number) {
  if (!times.value.length || position < left.value || position > right.value) return
  let nearest = times.value[0]!
  for (const time of times.value) {
    if (Math.abs(position - x(time)) < Math.abs(position - x(nearest))) nearest = time
  }
  return nearest
}

// An ordinary click also works after touch pointerleave and keeps native scrolling.
function pick(event: MouseEvent) {
  if (!props.selectable || props.review || !target.value) return
  const time = nearestTime(event.clientX - target.value.getBoundingClientRect().left)
  if (time != null) emit('select', time)
}

function step(direction: number) {
  if (!times.value.length) return
  reveal.value?.finish()
  const from = activeTime.value ?? props.cursor
  const previous = from === undefined ? times.value.length : times.value.indexOf(from)
  activeTime.value = times.value[Math.min(times.value.length - 1, Math.max(0, previous + direction))]
  if ((props.review || props.selectable) && activeTime.value != null) emit('select', activeTime.value)
}

let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (entry?.contentRect.width) size.value = { width: entry.contentRect.width, height: entry.contentRect.height }
  })
  if (target.value) observer.observe(target.value)
})
onBeforeUnmount(() => observer?.disconnect())
watch(times, () => {
  if (!props.review || activeTime.value == null || !times.value.includes(activeTime.value)) activeTime.value = undefined
})
</script>

<template>
  <div ref="target" class="comparison-plot" data-route-motion="off" :tabindex="times.length ? 0 : undefined"
    :aria-label="(label || '多测点趋势图') + (bands.length ? '，含离线补传' : '') + '，可用左右方向键读取'"
    @click="pick" @pointermove="follow" @pointerdown="begin" @pointerup="finish" @pointercancel="drag = undefined" @lostpointercapture="drag = undefined" @pointerleave="activeTime = undefined"
    @keydown.left.prevent="step(-1)" @keydown.right.prevent="step(1)" @keydown.esc="drag = undefined; activeTime = undefined" @blur="activeTime = undefined">
    <svg class="comparison-canvas" :viewBox="`0 0 ${size.width} ${size.height}`" aria-hidden="true">
      <text :x="left - 6" y="12" text-anchor="end">{{ unit }}</text>
      <rect v-for="band in bands" :key="band.x" class="backfill-band" v-bind="band" :y="top" :height="bottom - top" />
      <text v-if="!review && bands.length" :x="right" y="12" text-anchor="end" class="backfill-label">离线补传</text>
      <g v-for="value in grid" :key="value"><line :x1="left" :x2="right" :y1="y(value)" :y2="y(value)" /><text v-if="values.length" :x="left - 7" :y="y(value) + 4" text-anchor="end">{{ format.format(value) }}</text></g>
      <g v-for="tick in ticks" :key="tick.time"><text v-if="times.length" :x="x(tick.time)" :y="bottom + 18" :text-anchor="tick.anchor">{{ tick.label }}</text></g>
      <ChartTraceReveal ref="reveal" :selection="chartSelection" :ready="Boolean(values.length)" :left="left" :right="right" :height="size.height">
        <g v-for="series in lines" :key="series.id" :data-series="series.id" :data-gap-count="series.gaps">
          <template v-for="segment in series.segments" :key="segment[0]!.time">
            <path v-if="segment.length > 1" :class="{ trace: review }" :d="path(segment)" :stroke="series.color" :stroke-dasharray="series.dash || undefined" />
            <circle v-else :cx="x(segment[0]!.time)" :cy="y(segment[0]!.value)" r="2.5" :fill="series.color" />
          </template>
        </g>
      </ChartTraceReveal>
      <g v-for="mark in markers" :key="mark.time + mark.label" class="comparison-reference">
        <line :x1="mark.x" :x2="mark.x" :y1="top" :y2="bottom" />
        <text :x="mark.x + (mark.x > right - 33 ? -4 : 4)" :y="mark.labelY" :text-anchor="mark.x > right - 33 ? 'end' : 'start'">{{ mark.label }}</text>
      </g>
      <g v-if="cursor != null" class="review-cursor">
        <line :x1="x(cursor)" :x2="x(cursor)" :y1="top" :y2="bottom" />
        <circle v-for="dot in cursorDots" :key="dot.id" :cx="x(cursor)" :cy="dot.y" :fill="dot.color" r="4" />
      </g>
      <rect v-if="drag && dragging" class="review-selection" :x="Math.min(drag.from, drag.to)" :width="Math.abs(drag.from - drag.to)" :y="top" :height="bottom - top" />
      <line v-if="activeTime !== undefined" class="comparison-crosshair" :x1="x(activeTime)" :x2="x(activeTime)" :y1="top" :y2="bottom" />
    </svg>
    <ChartDataStatus v-if="loadingMessage || !values.length" class="comparison-state" :class="{ 'comparison-empty': !loadingMessage }"
      :message="loadingMessage || empty" :state="loadingMessage ? 'loading' : error ? 'error' : 'empty'" />
    <div v-if="activeTime !== undefined" class="comparison-tooltip" :style="tipPosition" role="status">
      <time :datetime="new Date(activeTime).toISOString()">{{ formatTime ? formatTime(activeTime) : tooltipTime ? tooltipTime.format(activeTime) : stamp(activeTime) }}</time>
      <div v-for="reading in readings" :key="reading.id">
        <i :style="{ background: reading.color }" /><span>{{ reading.name }}</span>
        <strong>{{ reading.value === undefined && review ? '无同刻值' : reading.value == null ? '缺测' : `${format.format(reading.value)} ${unit}` }}</strong>
        <small v-if="reading.sample?.backfilled">离线补传<template v-if="reading.sample.receivedAt"> · {{ (formatTime ?? stamp)(reading.sample.receivedAt) }} 收到</template></small>
      </div>
    </div>
  </div>
</template>

<style scoped>
.comparison-plot { position: relative; min-width: 0; height: clamp(235px, 52vh, 505px); }
.comparison-plot:focus-visible { outline: 2px solid var(--theme-focus); outline-offset: -2px; }
.comparison-canvas { display: block; width: 100%; height: 100%; touch-action: pan-y; }
.comparison-canvas line { stroke: color-mix(in srgb, var(--theme-chart-grid) 66%, transparent); stroke-width: 1; stroke-dasharray: 2 4; }
.comparison-canvas .comparison-crosshair { stroke: var(--theme-text-subtle); stroke-dasharray: 4 4; }
.comparison-canvas .comparison-reference line { stroke: var(--theme-warning); stroke-dasharray: 4 3; }
.comparison-canvas .comparison-reference text { fill: var(--theme-text); }
.comparison-canvas text { fill: var(--theme-chart-axis); font-family: inherit; font-size: 11px; font-variant-numeric: tabular-nums; }
.comparison-canvas path { fill: none; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.comparison-state { --chart-status-color: var(--business-muted); }
.comparison-tooltip { position: absolute; z-index: 1; top: 11px; max-width: min(225px, 86%); padding: 8px 12px; border: 1px solid var(--theme-border); border-radius: 8px; background: var(--theme-surface-raised); box-shadow: 0 8px 24px rgb(0 0 0 / .18); color: var(--business-ink); pointer-events: none; }
.comparison-tooltip time { display: block; margin-bottom: 4px; color: var(--business-muted); font-size: 12px; }
.comparison-tooltip div { display: grid; grid-template-columns: 7px minmax(0, 1fr) auto; align-items: center; gap: 6px; padding-block: 3px; font-size: 13px; }
.comparison-tooltip i { width: 7px; height: 7px; border-radius: 50%; }
.comparison-tooltip strong { font-variant-numeric: tabular-nums; white-space: nowrap; }
.backfill-band { fill:var(--theme-warning); fill-opacity:.18; stroke:var(--theme-warning); stroke-opacity:.65 }
.comparison-canvas .backfill-label { fill:var(--theme-warning) }
.comparison-tooltip small { grid-column:1/-1; color:var(--theme-warning); font-size:12px; font-variant-numeric:tabular-nums }
.comparison-canvas .review-cursor line { stroke: var(--theme-text-muted); stroke-dasharray: 3 3; }
.review-cursor circle { stroke: var(--theme-surface); stroke-width: 1.5; }
.review-selection { fill: color-mix(in srgb, var(--theme-link) 14%, transparent); stroke: var(--theme-link); }
</style>
