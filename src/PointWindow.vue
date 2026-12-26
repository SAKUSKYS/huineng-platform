<script setup lang="ts">
import { computed } from 'vue'
import type { Point } from './model'
import { isAnalog, pointNumber } from './pointDisplay'

export type WindowStats = { min:number; max:number; mean:number; count:number; changes:number; lastAt:number; last:number; bins:(number|null)[] }
const props = defineProps<{ point: Point; stats?: WindowStats }>()
const analog = computed(() => isAnalog(props.point))
const number = (value:number) => pointNumber(props.point.id, value)
const summary = computed(() => {
  const s = props.stats
  if (!s) return '近 5 分钟无有效采样'
  const unit = props.point.unit
  return (analog.value ? '最小 '+number(s.min)+' · 最大 '+number(s.max)+' · 均值 '+number(s.mean)+' '+unit :
    '变位 '+s.changes+' 次') + ' · '+s.count+' 个样本'
})
// One value per 10 s slot, preserving the actual time axis and interruptions.
const paths = computed(() => {
  const s = props.stats
  if (!s) return []
  const lo = analog.value ? s.min : 0
  const spread = analog.value ? s.max-s.min : 1
  const lines:string[] = []
  let active = false
  s.bins.forEach((v, i) => {
    if(v === null) { active = false; return }
    const x = +(i*96/(s.bins.length-1)).toFixed(1)
    const y = spread ? +(22-(v-lo)/spread*20).toFixed(1) : 12
    if (!active) lines.push('M'+x+' '+y+'h.4')
    else lines[lines.length-1] += analog.value ? 'L'+x+' '+y : 'H'+x+'V'+y
    active=true
  })
  return lines
})
</script>
<template>
  <div class="window-cell" :title="summary" :aria-label="summary">
    <svg v-if="stats" viewBox="-1 0 99 24" preserveAspectRatio="none" aria-hidden="true" :class="point.quality">
      <path v-for="(d, index) in paths" :key="index" :d="d" vector-effect="non-scaling-stroke" />
    </svg>
    <span v-if="!stats">—</span>
    <span v-else-if="!analog">变位 {{ stats.changes }} 次</span>
    <span v-else>{{ number(stats.min) }} <i>–</i> {{ number(stats.max) }}</span>
  </div>
</template>
<style scoped>
.window-cell{display:flex;align-items:center;gap:8px;color:var(--business-muted);font-size:12px;line-height:1.35;white-space:nowrap;font-variant-numeric:tabular-nums}
.window-cell svg{display:block;width:76px;height:24px;color:var(--business-blue);overflow:visible}
.window-cell path{stroke:currentColor;stroke-width:1.5;fill:none;stroke-linecap:round;stroke-linejoin:round}
.window-cell .alarm{color:var(--business-error)}
.window-cell .stale{color:var(--business-muted)}
.window-cell i{font-style:normal;opacity:.7}
@container points (max-width:950px){.window-cell{align-items:flex-start;flex-direction:column;gap:3px}.window-cell svg{width:90px;height:17px}}
@container points (min-width:531px) and (max-width:740px){.window-cell svg{width:70px}.window-cell span{font-size:11px;max-width:83px;white-space:normal}}
@container points (max-width:530px){.window-cell{align-items:center;flex-direction:row;gap:6px}.window-cell svg{width:48px;height:16px}}
</style>
