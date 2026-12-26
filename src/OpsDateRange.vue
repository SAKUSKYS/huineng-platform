<script setup lang="ts">
import { updateRouteQuery } from './navigation'
defineProps<{ label: string; from: string; to: string }>()
</script>
<template>
  <div class="date-filter">
    <label>{{ label }} <input type="date" :aria-label="label + '开始日期'" :value="from" @change="updateRouteQuery({from:($event.target as HTMLInputElement).value || null})" /></label>
    <span class="separator">至</span>
    <input type="date" :aria-label="label + '结束日期'" :value="to" @change="updateRouteQuery({to:($event.target as HTMLInputElement).value || null})" />
    <span v-if="from && to && from > to" role="alert">日期范围无效</span>
  </div>
</template>
<style scoped>
.date-filter,.date-filter label { display:inline-flex; align-items:center; flex-wrap:wrap; gap:4px; color:var(--ops-muted); font-size:12px }
.date-filter input { min-height:34px; width:132px; border:1px solid var(--theme-border); padding:4px; border-radius:var(--business-control-radius); background:var(--theme-row); color:var(--ops-ink); font:inherit }
[role=alert] { color:var(--theme-danger) }
@media (max-width:680px) {
  .date-filter { display:grid; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); gap:4px; align-items:center }
  .date-filter label { display:contents }
  .date-filter input,.separator { grid-row:2 }
  .date-filter input { min-width:0; width:100%; min-height:40px }
  .date-filter [role=alert] { grid-column:1/-1 }
}
</style>
