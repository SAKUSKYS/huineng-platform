<script setup lang="ts">
import { computed } from 'vue'
import OverviewLoadChart from './OverviewLoadChart.vue'
import { allows } from './permissions'
import { useMonitoringFeed, type HistoryFeed } from './useMonitoringFeed'
import type { DashboardWidget } from './dashboardWidgets'

const props = defineProps<{ widget: DashboardWidget; title: string; unit?: string }>()
const canRead = computed(() => allows('analysis.view'))
const url = computed(() => canRead.value && props.widget.points[0]
  ? `/api/history?point=${encodeURIComponent(props.widget.points[0])}&hours=${props.widget.hours}` : '')
const { data, pending, error } = useMonitoringFeed<HistoryFeed>(url, 60_000)
</script>

<template>
  <p v-if="!canRead" class="history-placeholder">此账号未开通历史分析。</p>
  <div v-else class="dashboard-plot">
    <OverviewLoadChart :samples="data?.samples ?? []" :hours="widget.hours" :selection="widget.points[0]" :unit="data?.unit ?? unit ?? ''" :label="title" tone="theme"
      :empty="error ? '暂时无法读取历史数据' : '所选时段暂无有效采样'"
      :loading-message="pending && !data ? '读取历史数据…' : undefined" :error="error" />
    <p v-if="error && data" role="status">刷新失败，显示上次采样。</p>
  </div>
</template>

<style scoped>
.dashboard-plot { flex: 1 0 190px; display: grid; grid-template-rows: minmax(190px, 1fr); position: relative; }
.dashboard-plot p { position: absolute; inset: 0 4px auto auto; margin: 0; color: var(--theme-warning); font-size: 12px; }
.history-placeholder { min-height: 104px; color: var(--theme-text-muted); }
</style>
