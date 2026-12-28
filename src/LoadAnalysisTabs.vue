<script setup lang="ts">
import { routeHref } from './navigation'

const props = defineProps<{ active: 'load' | 'demand' | 'contract' | 'forecast' | 'plan' | 'response'; point: string; date?: string; slot?: number }>()
const tabs = [
  { key: 'load', label: '负荷分析' }, { key: 'demand', label: '需量分析' },
  { key: 'contract', label: '合同需量' }, { key: 'forecast', label: '负荷预测' }, { key: 'plan', label: '用电计划' },
  { key: 'response', label: '需求响应' },
]
function href(key: string) {
  if (key === 'contract') return routeHref('load-analysis', { tab: 'demand', demandView: 'contract', point: props.point })
  const planning = key === 'forecast' || key === 'plan'
  return routeHref('load-analysis', {
    tab: key === 'load' ? null : key, point: props.point,
    date: (planning && ['load', 'demand', 'contract'].includes(props.active)) || key === 'response' ? null : props.date,
    slot: planning || key === 'response' ? props.slot : null,
  })
}
</script>
<template>
  <nav class="load-view-tabs section-tabs" aria-label="需求侧分析">
    <a v-for="item in tabs" :key="item.key" :href="href(item.key)" :aria-current="active === item.key ? 'page' : undefined">{{ item.label }}</a>
  </nav>
</template>
