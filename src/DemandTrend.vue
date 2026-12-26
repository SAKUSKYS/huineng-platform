<script setup lang="ts">
import { computed } from 'vue'
import { numberText } from './energy'

const props = defineProps<{ readings: { label: string; value: number | null }[]; name: string; selected?: number }>()
const width = 660
const height = 190
const left = 49
const right = 645
const top = 17
const bottom = 160
const values = computed(() => props.readings.flatMap(block => block.value ?? []))
const lower = computed(() => Math.min(0, ...values.value))
const upper = computed(() => {
  const maximum = Math.max(0, ...values.value)
  return maximum === lower.value ? lower.value + 1 : maximum
})
const tickValues = computed(() => Array.from({ length: 5 }, (_, index) => lower.value + (upper.value - lower.value) * index / 4))
const labelIndexes = computed(() => [...new Set(Array.from({ length: 5 }, (_, index) => Math.round(index * (props.readings.length - 1) / 4)))])
const x = (index: number) => props.readings.length > 1 ? left + index / (props.readings.length - 1) * (right - left) : (left + right) / 2
const y = (value: number) => bottom - (value - lower.value) / (upper.value - lower.value) * (bottom - top)
const trace = computed(() => props.readings.flatMap((block, index) => block.value === null ? [] :
  `${index && props.readings[index - 1]?.value != null ? 'L' : 'M'}${x(index)} ${y(block.value)}`).join(' '))
const dots = computed(() => props.readings.flatMap((block, index) => block.value === null ? [] : [{ index, value: block.value }]))
</script>

<template>
  <svg v-if="values.length" class="demand-chart" :viewBox="`0 0 ${width} ${height}`" role="img" :aria-label="name">
    <g v-for="value in tickValues" :key="value">
      <line class="demand-gridline" :x1="left" :x2="right" :y1="y(value)" :y2="y(value)" />
      <text :x="left - 7" :y="y(value) + 4" text-anchor="end">{{ numberText(value) }}</text>
    </g>
    <text v-for="index in labelIndexes" :key="index" :x="x(index)" :y="bottom + 21"
      :text-anchor="readings.length === 1 ? 'middle' : index === 0 ? 'start' : index === readings.length - 1 ? 'end' : 'middle'">{{ readings[index]?.label }}</text>
    <path class="demand-trace" :d="trace" />
    <line v-if="selected !== undefined && selected >= 0" class="demand-crosshair" :x1="x(selected)" :x2="x(selected)" :y1="top" :y2="bottom" />
    <circle v-for="point in dots" :key="point.index" :class="{ 'is-selected': point.index === selected }"
      :cx="x(point.index)" :cy="y(point.value)" :r="point.index === selected ? 4 : 2" />
  </svg>
  <p v-else class="energy-empty" role="status">没有满足覆盖条件的需量采样。</p>
</template>

<style scoped>
.demand-chart { display: block; width: 100%; height: auto; min-height: 136px; max-height: 246px; }
.demand-chart text { fill: var(--theme-chart-axis); font-size: 13px; }
.demand-gridline { stroke: var(--theme-chart-grid); stroke-dasharray: 3 3; }
.demand-crosshair { stroke: var(--theme-text-subtle); stroke-dasharray: 4 4; }
.demand-trace { fill: none; stroke: var(--theme-chart-primary); stroke-width: 2; vector-effect: non-scaling-stroke; }
.demand-chart circle { fill: var(--theme-chart-primary); }
.demand-chart .is-selected { stroke: var(--theme-surface); stroke-width: 1.5; }
</style>
