<script setup lang="ts">
import { computed } from 'vue'
import { type Delivery, type Point } from './model'
import { facilities, suggested, type Facility } from './facilityAnalysis'
import FacilityAnalysis from './FacilityAnalysis.vue'
import { projectName } from './projectProfile'
import { routeHref } from './navigation'
import './business-page.css'

const props = defineProps<{kind:Facility;points:Point[];timestamp?:number;delivery?:Delivery;error:boolean}>()
// Only a unique instrument group can be suggested. Other mappings require a selection.
const source = computed(() => {
  const ids = new Set(props.points.filter(p=>p.unit==='kW').map(p=>p.id.split('.')[0]))
  const groups = [...ids].filter(id=>Object.values(suggested(props.kind,id,props.points)).every(Boolean))
  return groups.length===1 ? groups[0] : '@station-'+props.kind
})
</script>

<template>
  <main class="business-page facility-home" aria-labelledby="facility-title">
    <header><h1 id="facility-title">{{ facilities[kind].name }}监测</h1><span>{{ projectName }}</span>
      <a :href="routeHref('overview',{view:'status'})">运行概况</a>
      <a :href="routeHref('devices')">设备台账</a>
    </header>
    <FacilityAnalysis :key="source" :fixed="kind" :device="source" :points="points" :timestamp="timestamp" :delivery="delivery" :error="error" />
  </main>
</template>

<style scoped>
.facility-home > header { display:flex; align-items:center; flex-wrap:wrap; gap:8px 16px; margin-bottom:12px; }
h1 { margin:0; font-size:clamp(20px,2vw,26px); }
span { margin-right:auto; overflow-wrap:anywhere; color:var(--theme-text-muted); }
a { color:var(--theme-link); }
</style>
