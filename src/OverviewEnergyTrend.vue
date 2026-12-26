<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { DAY } from './energyCalendar'
import { maxEnergyInterval } from './renewablesDemo'
import { solarTime, solarValue } from './solarEnergy'

const props = defineProps<{ samples: { timestamp: number; value: number; gapBefore?: boolean }[]; start: number; label: string
  type: 'solar' | 'grid'; ceiling?: number }>()
const inspected = ref<number>()
const width = 420
const left = 31
const right = 400
const top = 8
const bottom = 64
const isGrid = computed(() => props.type === 'grid')
const high = computed(() => props.ceiling ?? Math.max(50, Math.ceil(Math.max(0, ...props.samples.map(sample => Math.abs(sample.value))) / 50) * 50))
const low = computed(() => isGrid.value ? -high.value : 0)
const x = (time: number) => left + (time - props.start) / DAY * (right - left)
const y = (value: number) => bottom - (value - low.value) / (high.value - low.value) * (bottom - top)
const segments = computed(() => {
  const groups: { x: string; y: string }[][] = []
  props.samples.forEach((sample, index) => {
    if (!index || sample.gapBefore || sample.timestamp - props.samples[index - 1].timestamp > maxEnergyInterval) groups.push([])
    groups.at(-1)!.push({ x: x(sample.timestamp).toFixed(2), y: y(sample.value).toFixed(2) })
  })
  return groups.map(points => ({ first: points[0].x, last: points.at(-1)!.x,
    path: 'M' + points.map(point => point.x + ' ' + point.y).join('L') }))
})
const line = computed(() => segments.value.map(segment => segment.path).join(''))
const area = computed(() => segments.value.map(({ path, first, last }) =>
  `${path}L${last} ${y(0)}L${first} ${y(0)}Z`).join(''))
const current = computed(() => inspected.value === undefined ? props.samples.at(-1) : props.samples[inspected.value])
const readings = computed(() => current.value ? solarTime(current.value.timestamp).slice(-5) + ' · ' + solarValue(current.value.value, 'kW') : '—')
const ticks = [0, 6, 12, 18, 24]
const yTicks = computed(() => [high.value, isGrid.value ? 0 : Math.round(high.value / 2), low.value])

function focus(event: PointerEvent) {
  if (!props.samples.length) return
  const bounds = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
  const position = (event.clientX - bounds.left) / bounds.width * width
  const offset = (position - left) / (right - left)
  const target = props.start + offset * DAY
  inspected.value = props.samples.reduce((best, sample, index) =>
    Math.abs(sample.timestamp - target) < Math.abs(props.samples[best].timestamp - target) ? index : best, 0)
}

function increment(value: number) {
  if (props.samples.length) inspected.value = Math.max(0, Math.min(props.samples.length - 1, (inspected.value ?? props.samples.length - 1) + value))
}
watch(() => props.samples, () => { inspected.value = undefined })
</script>

<template>
  <div class="run-energy-trend" :data-trend="type" :aria-label="label" tabindex="0"
    @keydown.left.prevent="increment(-1)" @keydown.right.prevent="increment(1)"
    @keydown.esc="inspected = undefined" @blur="inspected = undefined">
    <svg :viewBox="`0 0 ${width} 91`" aria-hidden="true" preserveAspectRatio="none"
      @pointermove="focus" @pointerleave="inspected = undefined">
      <line v-for="level in [0, .5, 1]" :key="level" class="run-energy-gridline" :x1="left" :x2="right"
        :y1="top + (bottom - top) * level" :y2="top + (bottom - top) * level" />
      <path v-if="area" class="run-energy-trend-area" :d="area" />
      <path v-if="line" class="run-energy-trend-line" :d="line" />
      <line v-if="current" class="run-energy-cursor" :x1="x(current.timestamp)" :x2="x(current.timestamp)" :y1="top" :y2="bottom" />
      <circle v-if="current" :cx="x(current.timestamp)" :cy="y(current.value)" r="3" class="run-energy-trend-dot" />
      <text v-for="hour in ticks" :key="hour" :x="left + hour / 24 * (right - left)" y="84" text-anchor="middle">
        {{ solarTime(start + hour / 24 * DAY).slice(-5) }}
      </text>
      <text v-for="value in yTicks" :key="value" :x="left - 6" :y="y(value) + 4" text-anchor="end">{{ value }}</text>
    </svg>
    <span v-if="inspected !== undefined" class="run-energy-trend-tip" role="status">{{ readings }}</span>
  </div>
</template>
