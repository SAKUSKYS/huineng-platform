<script setup lang="ts">
import { ref, useId } from 'vue'
import { revealTrace, useChartEntrance } from './useChartEntrance'

const props = defineProps<{ selection: string | number; ready: boolean; left: number; right: number; height: number }>()
const clipId = useId()
const edge = ref<SVGRectElement>()
const revealing = ref(false)
const finish = useChartEntrance(() => props.selection, () => props.ready, () => {
  if (!edge.value) return []
  revealing.value = true
  const animation = revealTrace(edge.value)
  animation.onfinish = () => { revealing.value = false }
  return [animation]
})

defineExpose({ finish })
</script>

<template>
  <defs>
    <clipPath :id="clipId">
      <rect ref="edge" class="chart-reveal-edge" :x="left - 5" :width="Math.max(1, right - left + 10)" :height="height" />
    </clipPath>
  </defs>
  <g data-chart-traces :clip-path="revealing ? 'url(#' + clipId + ')' : undefined"><slot /></g>
  <slot name="foreground" :revealing="revealing" />
</template>

<style scoped>
.chart-reveal-edge { transform-box: fill-box; transform-origin: left center; }
</style>
