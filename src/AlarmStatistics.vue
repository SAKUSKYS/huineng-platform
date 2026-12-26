<script setup lang="ts">
import { computed } from 'vue'
import { ChartNoAxesColumnIncreasing } from 'lucide-vue-next'
import { alarmLevelNames, alarmState, alarmStateNames } from './alarmLevels'
import { alarmBins, alarmDuration, alarmTime, alarmType, alarmTypeNames, breakdown, medianRestoration, type AlarmRange } from './alarmAnalysis'
import { followLink } from './navigation'
import type { AlarmEvent } from './useMonitoringFeed'

type Selection = Record<string, string | number | null | undefined>
const props = defineProps<{ events: AlarmEvent[]; lower?: number; upper: number; drillHref: (filter: Selection) => string; loading?: boolean; error?: boolean }>()
const total = computed(() => props.events.length)
const trend = computed(() => alarmBins(props.events, props.lower, props.upper))
const maximum = computed(() => Math.max(1, ...trend.value.map(item => item.count)))
const partitions = computed(() => [
  { key: 'level', title: '告警级别', rows: breakdown(props.events, event => String(event.level), alarmLevelNames).reverse() },
  { key: 'device', title: '设备分布', rows: breakdown(props.events, event => event.device) },
  { key: 'type', title: '告警类型', rows: breakdown(props.events, alarmType, alarmTypeNames) },
  { key: 'state', title: '处置状态', rows: [
    ...breakdown(props.events, alarmState, alarmStateNames).map(row => ({ ...row, dimension: 'status' })),
    ...breakdown(props.events, event => event.acknowledgedAt == null ? 'unacknowledged' : 'acknowledged',
      { unacknowledged: '未确认', acknowledged: '已确认' }).map(row => ({ ...row, dimension: 'ack' })),
  ] },
])
const cards = computed(() => [
  { label: '告警总数', value: total.value, filters: {} },
  { label: '未恢复', value: props.events.filter(event => event.end === null).length, filters: { status: 'active' } },
  { label: '未确认', value: props.events.filter(event => event.acknowledgedAt == null).length, filters: { ack: 'unacknowledged' } },
  { label: '恢复中位时长', value: alarmDuration(medianRestoration(props.events)) },
])

const pct = (count: number) => total.value ? Math.round(count / total.value * 100) : 0
const dimension = (part: string, row: AlarmRange & { dimension?: string }) => row.dimension ?? part
</script>

<template>
  <div v-if="loading || error || !total" class="business-surface alarm-analysis-empty" role="status">
    {{ loading ? '正在读取告警记录…' : error ? '告警记录暂时无法读取。' : '此范围暂无告警。' }}
  </div>
  <div v-else class="alarm-analysis-content">
    <dl class="alarm-analysis-metrics" aria-label="告警统计指标">
      <div v-for="card in cards" :key="card.label"><dt>{{ card.label }}</dt><dd>
        <a v-if="card.filters && card.value" class="detail-link" :href="drillHref(card.filters)" @click="followLink($event, drillHref(card.filters))">{{ card.value }}</a>
        <strong v-else>{{ card.value }}</strong>
      </dd></div>
    </dl>
    <section class="business-surface alarm-analysis-surface" aria-labelledby="alarm-trend-title">
      <header class="alarm-analysis-head"><h2 id="alarm-trend-title"><ChartNoAxesColumnIncreasing :size="16" aria-hidden="true" />发生趋势</h2><span>北京时间</span></header>
      <div class="alarm-trend" :style="{ '--alarm-bin-count': trend.length }">
        <div v-for="item in trend" :key="item.key" class="alarm-trend-bin">
          <a v-if="item.count" class="alarm-trend-bar" :href="drillHref({ from: item.start, to: item.end })"
            :aria-label="`${alarmTime(item.start)} 至 ${alarmTime(item.end)}，${item.count} 条`" :title="`${alarmTime(item.start)} 至 ${alarmTime(item.end)} · ${item.count} 条`"
            @click="followLink($event, drillHref({ from: item.start, to: item.end }))">
            <span :style="{ '--alarm-fill': `${item.count / maximum * 100}%` }"><strong>{{ item.count }}</strong></span>
          </a>
          <div v-else class="alarm-trend-bar" aria-hidden="true"><span style="--alarm-fill: 0"></span></div>
          <small>{{ item.label }}</small>
        </div>
      </div>
    </section>
    <div class="alarm-breakdown-grid">
      <section v-for="part in partitions" :key="part.key" class="business-surface alarm-analysis-surface" :aria-labelledby="`alarm-breakdown-${part.key}`">
        <header class="alarm-analysis-head"><h2 :id="`alarm-breakdown-${part.key}`">{{ part.title }}</h2></header>
        <ul class="alarm-breakdown" :class="{ 'is-ranked': part.key === 'device' }">
          <li v-for="row in part.rows" :key="row.key">
            <component :is="row.count ? 'a' : 'span'" :href="row.count ? drillHref({ [dimension(part.key, row)]: row.key }) : undefined" class="alarm-breakdown-row"
              @click="row.count && followLink($event, drillHref({ [dimension(part.key, row)]: row.key }))">
              <span class="alarm-breakdown-label">{{ row.label }}</span>
              <span class="alarm-breakdown-track" aria-hidden="true"><i :style="{ width: `${pct(row.count)}%` }" /></span>
              <strong>{{ row.count }}</strong>
            </component>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>
