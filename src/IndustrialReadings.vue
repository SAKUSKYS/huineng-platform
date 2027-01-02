<script setup lang="ts">
import { computed } from 'vue'
import { Activity } from 'lucide-vue-next'
import MetricValue from './MetricValue.vue'
import type { Point } from './model'
import { formatTime, formatValue } from './useWorkbench'
import { isValidPoint } from './pointDisplay'
import { equipmentSummary } from './readingEvidence'
import { isSolarProject, isStorageProject } from './projectProfile'

const props = defineProps<{ points:Point[]; validCount:number; interrupted:boolean; at?:number | null }>()
const flow = computed(() => {
  if (!isSolarProject) return props.points.find(p => p.id === (isStorageProject ? 'ess1.p' : 'in1.p'))
  const power = props.points.filter(p => /^pv\d+\.p$/.test(p.id))
  if (power.length < 2) return power[0]
  const value = power.every(p => isValidPoint(p) && p.unit === 'kW') ? power.reduce((n, p) => n + p.value!, 0) : null
  return { ...power[0], id: 'station.p', value }
})
const powerValue = computed(() => {
  const point = flow.value
  return !props.interrupted && point && isValidPoint(point) ? formatValue(point) : '—'
})
const devices = computed(() => equipmentSummary(props.points))
</script>
<template>
  <div class="readout" role="group" aria-label="本站实时摘要">
    <div v-if="flow" class="power">
      <Activity :size="16" aria-hidden="true"/>
      {{ isSolarProject ? '光伏出力' : isStorageProject ? '充放电功率' : '进线功率' }}
      <b :title="powerValue"><MetricValue :value="powerValue" /></b>
    </div>
    <div class="devices">设备在线<b :class="{warn: !interrupted && devices.online < devices.total}">{{ interrupted ? '—' : devices.online }}<small> / {{ devices.total }}</small></b></div>
    <div class="valid">有效测点<b :class="{warn: !interrupted && validCount < points.length}">{{ interrupted ? '—' : validCount }}<small> / {{ points.length }}</small></b></div>
    <div class="report">最近上报<b>{{ at ? formatTime(at) : '—' }}</b></div>
  </div>
</template>
<style scoped>
.readout {
  flex:1; min-width:0; display:flex; align-items:center; container:readout / inline-size;
  white-space:nowrap; overflow:hidden; color:var(--theme-topbar-muted); font-size:12px;
}
.readout > div {
  min-height:18px; display:flex; align-items:center; gap:8px; padding-inline:16px;
  border-inline-start:1px solid var(--theme-topbar-border);
}
.readout b { font-size:14px; color:var(--theme-topbar-text); font-variant-numeric:tabular-nums; }
.readout small { color:var(--theme-topbar-muted); font-size:12px; font-weight:400; }
.readout .power :is(svg,b) { color:var(--theme-nav-accent); }
.readout .warn { color:var(--theme-warning); }
:root[data-ui="industrial"] .readout .warn { color:#ffce75; }
@container readout (max-width:635px) {
  :root[data-ui="industrial"] .report { display:none; }
}
@container readout (max-width:480px) {
  :root[data-ui="industrial"] .devices { display:none; }
}
@container readout (max-width:350px) {
  :root[data-ui="industrial"] .valid { display:none; }
}
@container readout (max-width:230px) {
  :root[data-ui="industrial"] .readout .power { padding-inline:8px; }
}
@container readout (max-width:195px) {
  :root[data-ui="industrial"] .readout .power { display:none; }
}

/* Use the space between the brand and the session controls, including after login. */
:root:not([data-ui="industrial"]) .readout > div {
  min-width:0; flex:0 1 clamp(140px,21cqw,148px); padding-inline:clamp(10px,1.6cqw,16px);
  line-height:1.25; gap:7px;
}
:root:not([data-ui="industrial"]) .readout .power { flex-basis:clamp(176px,27cqw,190px); }
.power svg { flex:none; }
.power b { overflow:hidden; text-overflow:ellipsis; }
:root[data-shape="flat"] .readout > div { padding-inline:10px; }
:root[data-shape="flat"] .readout b { font-weight:700; }
:root:is([data-shape="round"],[data-shape^="glass"]) .readout .power {
  min-height:32px; border:0; border-radius:var(--shape-component-radius,8px);
  background:color-mix(in srgb,var(--theme-nav-accent) 10%,transparent);
}
:root:is([data-shape="round"],[data-shape^="glass"]) .power + div { border:0; }
:root[data-shape^="glass"] .readout .power {
  background:var(--theme-topbar-hover);
  box-shadow:inset 0 0 0 1px var(--theme-topbar-border);
}
:root[data-shape="electric-v1"] .readout .power {
  min-height:32px; border-inline-start:2px solid var(--theme-nav-accent);
  background:linear-gradient(90deg,color-mix(in srgb,var(--theme-nav-accent) 14%,transparent),transparent);
}
@container readout (max-width:650px) {
  :root:not([data-ui="industrial"]) .readout > div {
    display:grid; grid-template-columns:minmax(0,1fr); gap:2px 6px;
    flex-basis:clamp(92px,22cqw,126px); padding:4px 10px;
  }
  :root:not([data-ui="industrial"]) .readout .power {
    grid-template-columns:16px minmax(0,1fr); flex-basis:clamp(144px,30cqw,180px);
  }
  .power svg { grid-row:1/3; }
}
@container readout (max-width:420px) {
  :root .readout > div.report { display:none; }
}
@container readout (max-width:330px) {
  :root .readout > div.devices { display:none; }
}
@container readout (max-width:235px) {
  :root .readout > div.valid { display:none; }
}
@container readout (max-width:140px) {
  :root:not([data-ui="industrial"]) .readout .power { grid-template-columns:minmax(0,1fr); }
  .power svg { display:none; }
}
@container readout (max-width:110px) {
  :root .readout > div.power { display:none; }
}
@media (max-width:900px) {
  .readout { display:none; }
}
</style>
