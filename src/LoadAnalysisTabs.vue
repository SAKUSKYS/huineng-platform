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
  <nav aria-label="需求侧分析">
    <a v-for="item in tabs" :key="item.key" :href="href(item.key)" :aria-current="active === item.key ? 'page' : undefined">{{ item.label }}</a>
  </nav>
</template>
<style scoped>
nav { display: flex; flex-wrap: wrap; max-width: 100%; border-bottom: 1px solid var(--energy-rule); }
a { padding: 8px clamp(6px, 1vw, 16px); white-space: nowrap; font-size: 13px; color: var(--energy-soft); border-bottom: 2px solid transparent; }
a:hover, a[aria-current] { color: var(--energy-accent); }
a[aria-current] { font-weight: 650; border-color: currentColor; }
@media (max-width: 520px) {
  nav { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: 100%; }
  a { text-align: center; padding-inline: 5px; font-size: 12px; }
}
</style>
