<script setup lang="ts">
import { computed } from 'vue'
import { Activity } from 'lucide-vue-next'
import type { Point } from './model'
import { formatTime, formatValue } from './useWorkbench'
import { isValidPoint } from './pointDisplay'
import { equipmentSummary } from './readingEvidence'
import { isSolarProject, isStorageProject } from './projectProfile'

const props = defineProps<{ points:Point[]; interrupted:boolean; at?:number }>()
const flow = computed(() => {
  if (!isSolarProject) return props.points.find(p => p.id === (isStorageProject ? 'ess1.p' : 'in1.p'))
  const power = props.points.filter(p => /^pv\d+\.p$/.test(p.id))
  if (power.length < 2) return power[0]
  const value = power.every(p => isValidPoint(p) && p.unit === 'kW') ? power.reduce((n, p) => n + p.value!, 0) : null
  return { ...power[0], id: 'station.p', value }
})
const valid = computed(() => props.points.filter(isValidPoint))
const devices = computed(() => equipmentSummary(props.points))
</script>
<template>
  <div class="readout" aria-label="本站实时摘要">
    <div v-if="flow" class="power">
      <Activity :size="16" aria-hidden="true"/>
      {{ isSolarProject ? '光伏出力' : isStorageProject ? '充放电功率' : '进线功率' }}
      <b>{{ interrupted || !isValidPoint(flow) ? '—' : formatValue(flow) }}</b>
    </div>
    <div>设备在线<b :class="{warn: !interrupted && devices.partial > 0}">{{ interrupted ? '—' : devices.online }}<small> / {{ devices.total }}</small></b></div>
    <div>有效测点<b :class="{warn: !interrupted && valid.length < points.length}">{{ interrupted ? '—' : valid.length }}<small> / {{ points.length }}</small></b></div>
    <div>最近上报<b>{{ at ? formatTime(at) : '—' }}</b></div>
  </div>
</template>
<style scoped>
.readout{flex:1;min-width:0;display:flex;align-items:center;gap:0;container:readout / inline-size;white-space:nowrap;overflow:hidden;color:var(--theme-topbar-muted);font-size:12px}
.readout div{min-height:18px;display:flex;align-items:center;gap:8px;padding-inline:16px;border-inline-start:1px solid var(--theme-topbar-border)}
.readout b{font-size:14px;color:var(--theme-topbar-text);font-variant-numeric:tabular-nums}
.readout small{color:var(--theme-topbar-muted);font-size:12px;font-weight:400}
.readout .power :is(svg,b){color:var(--theme-nav-accent)}
.readout .warn{color:#ffce75}
@container readout (max-width:635px){.readout div:last-child{display:none}}
@container readout (max-width:480px){.readout div:nth-child(2){display:none}}
@container readout (max-width:350px){.readout div:nth-child(3){display:none}}
@container readout (max-width:195px){.readout div{display:none}}
@media(max-width:900px){.readout{display:none}}
</style>
