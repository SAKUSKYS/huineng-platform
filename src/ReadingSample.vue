<script setup lang="ts">
import { computed } from 'vue'
import type { Point } from './model'
import { lastReading } from './readingEvidence'
import { siteDateTime } from './energyCalendar'
import { isAnalog, pointNumber } from './pointDisplay'

const props = defineProps<{ point: Point; timestamp?: number }>()
const sample = computed(() => lastReading(props.point))
const date = computed(() => sample.value ? siteDateTime(sample.value.time, true) : '')
const clock = computed(() => {
  if (!date.value) return '—'
  const sameDay = props.timestamp && date.value.startsWith(siteDateTime(props.timestamp).slice(0, 10))
  return sameDay ? date.value.slice(11) : date.value.slice(5)
})
const age = computed(() => {
  if (!sample.value || !props.timestamp) return ''
  const seconds = Math.floor((props.timestamp - sample.value.time) / 1000)
  if (seconds < 1) return ''
  if (seconds < 60) return seconds + ' 秒前'
  if (seconds < 3600) return Math.floor(seconds / 60) + ' 分前'
  return Math.floor(seconds / 3600) + ' 小时前'
})
</script>

<template>
  <span class="sample" :title="date && date + ' 北京时间'">
    {{ clock }}
    <span v-if="sample && point.quality === 'stale'" class="previous">
      上次 {{ isAnalog(point) ? pointNumber(point.id, sample.value) + (point.unit ? ' ' + point.unit : '') : sample.value ? '合闸' : '分闸' }}
    </span>
    <span v-else-if="age" class="previous">{{ age }}</span>
  </span>
</template>

<style scoped>
.sample { display:inline-block; white-space:normal; overflow-wrap:anywhere; font-variant-numeric:tabular-nums }
.previous { display:block; font-size:12px; color:var(--business-muted) }
@media(max-width:600px) { .sample { max-width:9em } }
</style>
