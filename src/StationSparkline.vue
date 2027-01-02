<script setup lang="ts">
import { computed, useId } from 'vue'
import type { stationSeries } from './enterpriseOperations'

const props = defineProps<{ series: ReturnType<typeof stationSeries> }>()
const gradient = 'trace-' + useId()
// Use the same time bins and gaps as the main chart. Coordinates are
// local to each card, so the miniature is only a trend, never a scale.
const strokes = computed(() => {
  const bins = props.series.data
  const valid = bins.flatMap(({ powerKw }) => powerKw == null ? [] : [powerKw])
  if (valid.length < 2) return []
  const min = Math.min(...valid), span = Math.max(...valid) - min
  const groups: { first: number; last: number; line: string }[] = []
  let drawing = false
  bins.forEach(({ powerKw }, i) => {
    if (powerKw == null) { drawing = false; return }
    const x = +(i / (bins.length - 1) * 100).toFixed(2)
    const y = span ? (30 - (powerKw - min) / span * 26).toFixed(2) : 17
    if (!drawing) groups.push({ first: x, last: x, line: 'M' + x + ' ' + y })
    else {
      const path = groups[groups.length - 1]
      path.line += 'L' + x + ' ' + y
      path.last = x
    }
    drawing = true
  })
  return groups.filter(item => item.first !== item.last)
})
</script>

<template>
  <svg v-if="strokes.length" class="station-sparkline" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient :id="gradient" x1="0" x2="0" y1="0" y2="1">
      <stop stop-color="currentColor" stop-opacity=".24" /><stop offset="1" stop-color="currentColor" stop-opacity="0" />
    </linearGradient></defs>
    <g v-for="stroke in strokes" :key="stroke.first">
      <path :d="stroke.line+'L'+stroke.last+' 40H'+stroke.first+'Z'" :fill="'url(#'+gradient+')'" />
      <path :d="stroke.line" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
    </g>
  </svg>
</template>
