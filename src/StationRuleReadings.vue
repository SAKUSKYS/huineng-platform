<script setup lang="ts">
import { computed } from 'vue'
import type { Point } from './model'
import { highlightName } from './pointDisplay'
import { siteDateTime } from './energyCalendar'
import { groupLabel, limits, type StationCondition, type StationReadings } from './stationRules'

const props = defineProps<{
  primary: string
  points?: Point[]
  derived?: import('./stationRules').DerivedInput[]
  rule: Omit<StationCondition, 'pointId'> & { conditions?: StationCondition[]; logic?: 'all' | 'any' }
  readings?: StationReadings | null
  ended?: StationReadings | null
  event?: boolean
}>()
const list = computed(() => {
  const points = new Map(props.points?.map(p => [p.id, p]))
  return [{ ...props.rule, pointId: props.primary }, ...props.rule.conditions ?? []].map((c, i) => {
    const p = points.get(c.pointId)
    const virtual = props.derived?.find(d => d.pointId === c.pointId)
    const unit = p?.unit ?? virtual?.unit
    const value = props.readings?.[c.pointId]
    const end = props.ended?.[c.pointId]
    return {
      id: c.pointId, primary: i === 0, name: p ? p.device + ' · ' + highlightName(p) : virtual ? '虚拟 · '+virtual.name : c.pointId,
      limit: limits(c, unit), unit, value, end,
      crossed: value && (c.operator === 'gt' ? value[1] > c.threshold : value[1] < c.threshold),
    }
  })
})
</script>

<template>
  <section class="station-evidence" aria-label="组合条件">
    <header><b>{{ groupLabel(rule) }}</b><span>{{ rule.logic === 'all' ? '任一恢复后结束' : '全部恢复后结束' }}</span></header>
    <div v-for="item in list" :key="item.id" class="station-clause">
      <b>{{ item.name }}</b>
      <span :class="{ crossed: item.crossed }">
        {{ event ? '触发时' : '' }} {{ item.value ? item.value[1] : '—' }} {{ item.value ? item.unit : '' }}
      </span>
      <small>{{ item.primary ? '主测点 · ' : '' }}{{ item.id }}</small>
      <small v-if="item.value" class="stamp">{{ siteDateTime(item.value[0], true) }}</small>
      <small class="bounds">触发 / 恢复　{{ item.limit }}</small>
      <small v-if="item.end" class="bounds">恢复时　{{ item.end[1] }} {{ item.unit }} · {{ siteDateTime(item.end[0], true) }}</small>
    </div>
  </section>
</template>

<style scoped>
.station-evidence { min-width: 0; padding: 12px 14px 0; font-size: 13px; font-variant-numeric: tabular-nums; }
.ops-section .station-evidence { padding-inline: 0; }
.station-evidence header {
  display: flex; gap: 4px 10px; align-items: baseline; justify-content: space-between; flex-wrap: wrap;
  color: var(--theme-link); padding-bottom: 6px;
}
.station-evidence header span, .station-clause small { font-size: 12px; color: var(--theme-text-muted); margin: 0; }
.station-clause {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, auto); gap: 3px 8px;
  padding: 8px 0; border-top: 1px solid var(--theme-border); overflow-wrap: anywhere;
}
.station-clause span, .station-clause .stamp { text-align: right; }
.station-clause span { font-weight: 600; }
.station-clause .crossed { color: var(--theme-warning); }
.station-clause .bounds { grid-column: 1 / -1; }
</style>
