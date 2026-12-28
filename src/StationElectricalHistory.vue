<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { computed, ref, shallowRef, watch } from 'vue'
import { Download, RefreshCw } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import { normalizeQuerySamples, queryStep, queryStatistics, type QueryHours } from './dataQuery'
import { downloadReportCsv, HOUR } from './energy'
import { siteDateTime } from './energyCalendar'
import { pointNumber, pointPrecision, historyLabel } from './pointDisplay'
import { loadRate, type ElectricalLine } from './stationElectrical'
import { useMonitoringFeed, type HistoryFeed } from './useMonitoringFeed'

const props = defineProps<{ lines: ElectricalLine[]; label: string; unit: string; capacity?: number
  hours: QueryHours; end?: number; source: HistoryFeed['source']; station: string }>()
const colors = ['var(--theme-chart-primary)', 'var(--theme-chart-3)', 'var(--theme-chart-2)', 'var(--theme-chart-4)']
const descriptors = computed(() => JSON.stringify(props.lines.map(({id, name, available}) => ({id, name, available}))))
// Keep current readings outside the plot so incoming frames don't reset keyboard / pointer inspection.
const definitions = computed(() => JSON.parse(descriptors.value) as Omit<ElectricalLine, 'current'>[])
const feeds = colors.map((_, index) => useMonitoringFeed<HistoryFeed>(computed(() => {
  const line = definitions.value[index]
  if (!line?.available) return ''
  const params = new URLSearchParams({ point: line.id, hours: String(props.hours) })
  if (props.end) params.set('end', String(props.end))
  return '/api/history?' + params
}), 60_000))
const pending = computed(() => feeds.some(feed => feed.pending.value))
const series = computed(() => definitions.value.map((line, i) => {
  const feed = feeds[i]!
  const data = feed.data.value
  const valid = !feed.error.value && data && data.point === line.id && data.source === props.source &&
    data.unit === (props.capacity ? 'kVA' : props.unit) && Array.isArray(data.samples)
  const samples = normalizeQuerySamples(valid ? data?.samples : []).map(sample =>
    props.capacity ? { time: sample.time, value: loadRate(sample.value, props.capacity) } : sample)
  const error = !line.available ? '未接入' : !valid && !feed.pending.value ? '读取失败' : ''
  return { ...line, samples, error, color: colors[i]!, dash: ['', '7 3', '2 3', '10 4 2 4'][i]! }
}))
const span = computed(() => {
  const end = props.end ?? Math.max(0, ...series.value.map(line => line.samples.at(-1)?.time ?? 0))
  return { start: end - props.hours * HOUR, end }
})
const stats = computed(() => series.value.map(line => ({
  ...line, ...queryStatistics(line.samples, { start: span.value.start, end: span.value.end + 1 }, queryStep(props.hours)),
})))
const valid = computed(() => stats.value.some(line => line.valid))
const failed = computed(() => stats.value.some(line => line.error))
const pin = shallowRef<{ time: number; label: string }>()
const detail = ref(false)
watch([descriptors, () => props.end, () => props.hours, () => props.capacity], () => { pin.value = undefined })
watch(span, range => { if (pin.value && pin.value.time < range.start) pin.value = undefined })
const rows = computed(() => {
  const samples = new Map<number, (number | null)[]>()
  stats.value.forEach((line, index) => {
    for (const { time, value } of line.samples) {
      if (time < span.value.start || time > span.value.end) continue
      if (!samples.has(time)) samples.set(time, Array(stats.value.length).fill(null))
      samples.get(time)![index] = value
    }
  })
  return [...samples.entries()].sort(([a], [b]) => b - a)
})
const precision = computed(() => props.capacity ? 2 : pointPrecision(props.lines[0]?.id ?? ''))
const format = (value?: number | null) => value == null ? '—' : pointNumber(props.capacity ? 'load' : props.lines[0]?.id ?? '', value)
const timeLabel = (time: number) => siteDateTime(time, true).slice(5)
function mark(time: number, label: string) {
  pin.value = pin.value?.time === time ? undefined : { time, label }
}
function download() {
  const source = historyLabel(props.source)
  const data = stats.value
  downloadReportCsv([
    [props.station, source, props.label, props.unit, siteDateTime(span.value.start, true), siteDateTime(span.value.end, true)],
    ...(props.capacity ? [['负载率计算基准 (kVA)', props.capacity]] : []),
    ['曲线', '来源测点', '有效样本', '最大值', '最大值时间', '最小值', '最小值时间', '样本均值', '读取状态'],
    ...data.map(line => [line.name, line.id, line.valid, line.max?.value ?? null, line.max ? siteDateTime(line.max.time, true) : null,
      line.min?.value ?? null, line.min ? siteDateTime(line.min.time, true) : null, line.average, line.error || '已读取']),
    [], ['北京时间', '毫秒时间戳', ...data.map(line => line.name + (props.unit ? ' (' + props.unit + ')' : ''))],
    ...rows.value.slice().reverse().map(([time, values]) => [siteDateTime(time, true), time, ...values]),
  ], props.label + '-' + source + '-' + span.value.end + '.csv')
}
</script>

<template>
  <div class="eh-tools">
    <div class="station-monitor-legend">
      <span v-for="(line, i) in stats" :key="line.id" :title="line.id">
        <i :style="{ background: line.color }" />{{ line.name }}
        <b>{{ format(lines[i]?.current) }}</b>{{ unit }}
        <em v-if="line.error">{{ line.error }}</em>
      </span>
    </div>
    <div class="eh-actions">
      <button class="station-monitor-link" type="button" aria-label="刷新趋势" :disabled="pending" @click="feeds.forEach(feed => feed.refresh())"><RefreshCw :size="14" /></button>
      <button class="station-monitor-link" type="button" :disabled="!valid" :aria-pressed="detail" @click="detail = !detail">{{ detail ? '收起明细' : '采样明细' }}</button>
      <button class="station-monitor-link" type="button" :disabled="pending || !valid" @click="download"><Download :size="14" />导出 CSV</button>
    </div>
  </div>
  <CompareChart class="station-monitor-plot" :series="series" :hours="hours" :unit="unit" :label="label" time-zone="Asia/Shanghai"
    :window="span.end ? span : undefined" :precision="precision" :markers="pin ? [pin] : []"
    :error="failed" :empty="failed ? '趋势读取失败，请刷新' : '所选时段没有有效样本'" :loading-message="pending && !valid ? '正在查询趋势…' : undefined" />
  <div class="eh-period">
    <span>{{ historyLabel(source) }}<template v-if="span.end"> · {{ timeLabel(span.start) }} 至 {{ timeLabel(span.end) }} 北京时间</template></span>
    <button v-if="pin" type="button" class="station-monitor-link" @click="pin = undefined">取消定位 · {{ timeLabel(pin.time) }}</button>
    <span v-else-if="capacity">视在功率 ÷ {{ capacity }} kVA</span>
  </div>
  <div class="station-monitor-table-scroll" role="region" aria-label="趋势极值统计" tabindex="0">
    <table class="station-monitor-table eh-stats">
      <thead><tr><th>曲线 {{ unit ? '(' + unit + ')' : '' }}</th><th>样本数</th><th>最大值</th><th>发生时刻</th><th>最小值</th><th>发生时刻</th><th>样本均值</th></tr></thead>
      <tbody><tr v-for="line in stats" :key="line.id">
        <th scope="row">{{ line.name }}</th><td>{{ line.valid }}</td>
        <template v-for="edge in (['max', 'min'] as const)" :key="edge">
          <td>{{ format(line[edge]?.value) }}</td>
          <td><button v-if="line[edge]" type="button" class="station-monitor-link" :aria-pressed="pin?.time === line[edge]?.time"
            @click="mark(line[edge]!.time, edge === 'max' ? '峰' : '谷')">{{ timeLabel(line[edge]!.time) }}</button><template v-else>—</template></td>
        </template>
        <td>{{ format(line.average) }}</td>
      </tr></tbody>
    </table>
  </div>
  <div v-if="detail && valid" class="station-monitor-table-scroll eh-detail" role="region" aria-label="采样明细" tabindex="0">
    <table class="station-monitor-table">
      <thead><tr><th>北京时间</th><th v-for="line in stats" :key="line.id">{{ line.name }} {{ unit }}</th></tr></thead>
      <tbody><tr v-row-selection v-for="[time, values] in rows" :key="time" :data-selected="time === pin?.time">
        <th><button type="button" data-row-select class="station-monitor-link" @click="mark(time, '采样')">{{ siteDateTime(time, true) }}</button></th>
        <td v-for="(value, index) in values" :key="index">{{ format(value) }}</td>
      </tr></tbody>
    </table>
  </div>
</template>

<style scoped>
.eh-tools, .eh-period, .eh-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.eh-tools, .eh-period { justify-content: space-between; padding: 4px 16px 8px; font-size: 12px; color: var(--theme-text-muted); }
.eh-tools .station-monitor-legend { padding: 0; }
.eh-tools b { color: var(--theme-text); font-size: 14px; }
.eh-tools em { font-style: normal; color: var(--theme-warning); }
.eh-actions button { min-height: 28px; }
button:disabled { opacity: .55; cursor: default; }
.eh-stats { min-width: 650px; }
.station-monitor-table :is(th, td) { white-space: nowrap; text-align: right; padding: 8px; }
.station-monitor-table :is(th, td):first-child { text-align: left; padding-inline-start: 16px; }
.station-monitor-table :is(th, td):last-child { padding-inline-end: 16px; }
.eh-detail { max-height: 340px; border-top: 1px solid var(--business-rule); }
.eh-detail thead { position: sticky; top: 0; }
.eh-stats [aria-pressed=true] { text-decoration: underline; }
</style>
