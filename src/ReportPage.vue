<script setup lang="ts">
import './business-page.css'
import { computed, nextTick, ref } from 'vue'
import { StationReports } from './asyncPages'
import { isEnergyProject } from './projectProfile'
import { Clock3, Download, FileText, Printer, RefreshCw } from 'lucide-vue-next'
import CustomReportPanel from './CustomReportPanel.vue'
import CalendarReportPanel from './CalendarReportPanel.vue'
import EnergyIntervalProfile from './EnergyIntervalProfile.vue'
import EnergyMethod from './EnergyMethod.vue'
import { canOpen } from './permissions'
import { energySource, intervalTrend, metrics, readMetric, readingValue, roundReading, type ReviewMetric } from './energyReview'
import ReportViewTabs from './ReportViewTabs.vue'
import CalculatedReport from './CalculatedReport.vue'
import { useCalculatedAccess } from './useCalculatedReadings'
import ReportPdfButton from './ReportPdfButton.vue'
import type { Point } from './model'
import { updateRouteQuery } from './navigation'
import { useMonitorQuery } from './useMonitoringFeed'
import {
  INCOMER, bucketLabel, calculateEnergy, filterHref, circuitList, coverageText, energyBuckets, numberText,
  downloadReportCsv, powerIntervals, readHours, timeText, type EnergyHours, type EnergyReading, type PowerCircuit, type Span,
} from './energy'
import { useEnergyHistory } from './useEnergyHistory'

type ReportRow = { circuit: PowerCircuit; span: Span; reading: EnergyReading | null }
const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; screen?: boolean }>()
const params = useMonitorQuery()
const access = useCalculatedAccess()
const calculated = computed(() => params.value.get('view') === 'calculated' && access.value)
const station = computed(() => params.value.get('view') === 'station' || (isEnergyProject && !calendar.value))
const custom = computed(() => !isEnergyProject && params.value.get('view') === 'custom')
const calendar = computed(() => params.value.get('view') === 'calendar')
const hours = computed(() => readHours(params.value))
const circuits = computed(() => circuitList(props.points))
const selected = computed(() => circuits.value.find(circuit => circuit.id === params.value.get('point')))
const requested = computed(() => {
  if (station.value || custom.value || calendar.value || calculated.value || (!props.timestamp && !props.telemetryError && !props.points.length)) return []
  return selected.value ? [selected.value] : circuits.value
})
const { snapshot, pending, failures, stale, refresh } = useEnergyHistory(requested, hours)
const window = computed(() => snapshot.value?.window)
const allRows = computed<ReportRow[]>(() => {
  const span = window.value
  if (!span || !snapshot.value) return []
  return requested.value.map(circuit => {
    const samples = snapshot.value?.reads.get(circuit.id)?.samples
    return { circuit, span, reading: samples ? calculateEnergy(powerIntervals(samples, hours.value), span, samples) : null }
  })
})
const source = computed(() => energySource(snapshot.value, stale.value))
const main = computed(() => allRows.value.find(row => row.circuit.id === (selected.value?.id ?? params.value.get('preview') ?? INCOMER)) ?? allRows.value[0])
const metric = computed(() => readMetric(params.value.get('metric')))
const chart = computed(() => {
  const id = main.value?.circuit.id
  const samples = id ? snapshot.value?.reads.get(id)?.samples : undefined
  if (!samples || !window.value) return []
  return energyBuckets(samples, hours.value, window.value).map(b => ({
    start: b.start, end: b.end, reading: b, label: bucketLabel(b.start, hours.value),
  }))
})
const active = computed(() => {
  const at = Number(params.value.get('at')) || main.value?.reading?.peak?.time
  return chart.value.find(b => at && at >= b.start && at < b.end) ?? chart.value.at(-1)
})
const table = ref<HTMLElement>()
const order = computed(() => params.value.get('order'))
const ascending = computed(() => params.value.get('asc') === '1')
const labels = { energy: '估算用电量', peak: '采样峰值', average: '平均负荷', coverage: '有效覆盖' }
function sort(key: ReviewMetric) {
  updateRouteQuery(order.value === key && ascending.value ? { order: null, asc: null } :
    { order: key, asc: order.value === key ? 1 : null })
}
function arrow(key: ReviewMetric) {
  return key === order.value ? ascending.value ? ' ↑' : ' ↓' : ''
}
function focus(row: ReportRow) {
  updateRouteQuery(selected.value ? { at: Math.round((row.span.start + row.span.end) / 2) } : { preview: row.circuit.id, at: null })
}
async function selectSlot(start: number) {
  const slot = chart.value.find(b => b.start === start)
  if (!slot) return
  updateRouteQuery({ at: Math.round((slot.start + slot.end) / 2) })
  await nextTick()
  const el = table.value
  const row = el?.querySelector('tr.active')
  if (el && row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 2
}
const rows = computed<ReportRow[]>(() => {
  const list = selected.value ? chart.value.map(b => ({ circuit: selected.value!, span: b, reading: b.reading })) : allRows.value
  if (!order.value) return list
  const key = readMetric(order.value)
  return [...list].sort((a,b) => {
    const x = readingValue(a.reading,key), y = readingValue(b.reading,key)
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    return ascending.value ? x - y : y - x
  })
})
const maximum = computed(() => Math.max(0, ...rows.value.map(r => Math.abs(r.reading?.energy ?? 0))))
const hasRows = computed(() => rows.value.length > 0 && [...(snapshot.value?.reads.values() ?? [])].some(feed => feed.samples.length > 0))
const busy = computed(() => pending.value || (!requested.value.length && !props.telemetryError))
const status = computed(() => {
  if (pending.value) return '正在读取历史数据'
  if (!requested.value.length) return '正在读取测点目录'
  if (stale.value) return '刷新失败，保留上次快照'
  if (failures.value.length) return snapshot.value ? '部分回路历史读取失败' : '历史接口暂不可用'
  if (props.telemetryError && !props.points.length) return '支路目录暂不可用'
  return snapshot.value ? '更新于 ' + timeText(snapshot.value.updatedAt) : '等待历史数据'
})
const tableTitle = computed(() => !selected.value ? '回路汇总' : hours.value === 24 ? '逐时明细' : '逐日明细')
const pdfReport = computed(() => {
  const span = window.value
  const reading = main.value?.reading
  return {
    title: '运行报表 · ' + tableTitle.value,
    subtitle: [selected.value?.name ?? '全部回路', source.value, span && timeText(span.start) + ' 至 ' + timeText(span.end)].filter(Boolean).join('   /   '),
    filename: '汇能智能-运行报表-' + (selected.value?.id ?? '全部回路') + '-' + hours.value + '小时',
    metrics: [
      { label: (main.value?.circuit.name ?? '总进线') + '电量 (kWh)', value: numberText(reading?.energy) },
      { label: '采样峰值 (kW)', value: numberText(reading?.peak?.value) },
      { label: '平均负荷 (kW)', value: numberText(reading?.average) },
      { label: '有效覆盖', value: reading ? coverageText(reading.coverage) : '—' },
    ],
    columns: [selected.value ? '统计时段' : '回路 / 测点', '估算用电量 (kWh)', '采样峰值 (kW)', '峰值时间', '平均负荷 (kW)', '有效覆盖'],
    rows: rows.value.map(row => [
      selected.value ? timeText(row.span.start) + '\n至 ' + timeText(row.span.end) : row.circuit.name + ' / ' + row.circuit.id,
      numberText(row.reading?.energy), numberText(row.reading?.peak?.value),
      row.reading?.peak ? timeText(row.reading.peak.time) : null, numberText(row.reading?.average),
      row.reading ? coverageText(row.reading.coverage) : '读取失败',
    ]),
    note: '统计采用浏览器本地时间。按有效功率采样间隔估算用电量，平均负荷按有效时长加权。总进线与支路分别列示，缺测以 — 标记。',
  }
})

function changePeriod(period: EnergyHours) {
  updateRouteQuery({ hours: period, at: null })
}

function chooseCircuit(event: Event) {
  updateRouteQuery({ point: (event.target as HTMLSelectElement).value, preview: null, at: null })
}

function exportCsv() {
  if (!window.value || !rows.value.length) return
  const columns = ['数据来源', '回路', '测点', '开始时间（本地）', '结束时间（本地）', '估算用电量（kWh）', '采样峰值（kW）', '峰值时间（本地）', '有效时段平均负荷（kW）', '有效覆盖（%）']
  const rounded = roundReading
  const data = rows.value.map(row => [
    energySource(snapshot.value, stale.value, row.circuit.id), row.circuit.name, row.circuit.id, timeText(row.span.start), timeText(row.span.end),
    rounded(row.reading?.energy), rounded(row.reading?.peak?.value), row.reading?.peak ? timeText(row.reading.peak.time) : null,
    rounded(row.reading?.average), row.reading ? rounded(row.reading.coverage * 100) : null,
  ])
  downloadReportCsv([columns, ...data], '汇能智能-运行报表-' + (selected.value?.id ?? '全部回路') + '-' + hours.value + '小时.csv')
}

function printReport() {
  globalThis.print()
}
</script>

<template>
  <main v-if="calculated" class="business-page energy-view" aria-labelledby="calculated-report-title">
    <header class="energy-header"><h1 id="calculated-report-title">运行报表</h1></header>
    <ReportViewTabs />
    <CalculatedReport :points="points" :telemetry-error="telemetryError" />
  </main>
  <StationReports v-else-if="station" />
  <CustomReportPanel v-else-if="custom" :points="points" :timestamp="timestamp" :telemetry-error="telemetryError" />
  <CalendarReportPanel v-else-if="calendar" :points="points" :timestamp="timestamp" :telemetry-error="telemetryError" />
  <main v-else class="business-page energy-view energy-report" aria-labelledby="report-title">
    <header class="energy-header">
      <div class="energy-heading"><h1 id="report-title">运行报表</h1><span v-if="source" class="energy-source">{{ source }}</span></div>
      <div class="energy-actions">
        <span class="energy-status" :class="{ warn: failures.length || telemetryError }" aria-live="polite"><i />{{ status }}</span>
        <button class="energy-button" type="button" :disabled="busy" @click="refresh"><RefreshCw :size="15" />刷新</button>
        <button class="energy-button" type="button" :disabled="pending || !hasRows" @click="printReport"><Printer :size="15" />打印</button>
        <ReportPdfButton class="energy-button" :report="pdfReport" :disabled="pending || !hasRows" />
        <button class="energy-button energy-primary" type="button" :disabled="pending || !hasRows" @click="exportCsv"><Download :size="15" />导出 CSV</button>
      </div>
    </header>

    <ReportViewTabs />

    <div class="energy-toolbar">
      <div class="energy-filters">
        <div class="business-segments energy-ranges" role="group" aria-label="运行报表周期">
          <button type="button" :aria-pressed="hours === 24" @click="changePeriod(24)">近 24 小时</button>
          <button type="button" :aria-pressed="hours === 168" @click="changePeriod(168)">近 7 天</button>
        </div>
        <label class="energy-field">回路<select :value="selected?.id ?? 'all'" aria-label="报表回路" @change="chooseCircuit"><option value="all">全部回路</option><option v-for="circuit in circuits" :key="circuit.id" :value="circuit.id">{{ circuit.name }}</option></select></label>
      </div>
      <time v-if="window" class="energy-period"><Clock3 :size="13" />{{ timeText(window.start) }} 至 {{ timeText(window.end) }} · 本地</time>
      <EnergyMethod>按相邻有效有功功率积分，平均负荷按有效时长加权。各回路按自身覆盖统计，缺测时段不补值。</EnergyMethod>
    </div>

    <section class="business-surface energy-summary" aria-label="负荷与用电汇总">
      <article class="energy-metric"><div><span>{{ main?.circuit.name ?? '总进线' }} · 估算用电量</span><strong>{{ numberText(main?.reading?.energy) }} <small v-if="main?.reading?.energy != null">kWh</small></strong></div></article>
      <article class="energy-metric"><div><span>采样峰值</span><strong>{{ numberText(main?.reading?.peak?.value) }} <small v-if="main?.reading?.peak">kW</small></strong><span v-if="main?.reading?.peak" class="metric-time">{{ timeText(main.reading.peak.time) }}</span></div></article>
      <article class="energy-metric"><div><span>有效时段平均负荷</span><strong>{{ numberText(main?.reading?.average) }} <small v-if="main?.reading?.average != null">kW</small></strong></div></article>
      <article class="energy-metric"><div><span>有效数据覆盖</span><strong>{{ main?.reading ? coverageText(main.reading.coverage) : '—' }}</strong></div></article>
    </section>

    <EnergyIntervalProfile v-if="main && chart.length" :rows="chart" :metric="metric" :name="main.circuit.name + (hours === 24 ? ' · 逐时' : ' · 逐日')"
      :active="active?.start" @metric="updateRouteQuery({ metric: $event })" @select="selectSlot">
      <div v-if="active" class="energy-chart-footer">
        <strong>{{ timeText(active.start) }} 至 {{ timeText(active.end) }}</strong>
        <span>{{ numberText(active.reading.energy) }} kWh</span>
        <span>峰值 {{ numberText(active.reading.peak?.value) }} kW</span>
        <span>覆盖 {{ coverageText(active.reading.coverage) }}</span>
        <button v-if="!selected" type="button" class="energy-link" @click="updateRouteQuery({point: main.circuit.id})">展开{{ hours === 24 ? '逐时' : '逐日' }}明细</button>
        <a v-if="canOpen('history')" class="energy-link" :href="intervalTrend(main.circuit.id,hours,active,active.reading.peak?.time)">查看趋势</a>
        <a v-if="canOpen('energy')" class="energy-link" :href="filterHref('energy',hours,main.circuit.id,Math.round((active.start + active.end)/2))">用能分析</a>
      </div>
    </EnergyIntervalProfile>
    <section class="business-surface energy-card report-table-card" aria-labelledby="report-table-title" :aria-busy="busy && !hasRows">
      <header class="energy-panel-head">
        <h2 id="report-table-title">{{ tableTitle }}<small v-if="selected">{{ selected.name }}</small></h2>
        <button type="button" v-if="selected" class="energy-link" @click="updateRouteQuery({ point: null, preview: selected.id })">返回回路汇总</button>
      </header>
      <div v-if="hasRows" ref="table" class="report-table-scroll" tabindex="0" role="region" :aria-label="tableTitle">
        <table class="report-table">
          <thead><tr><th scope="col">{{ selected ? '统计时段' : '回路' }}</th><template v-for="(label,key) in labels" :key="key">
            <th scope="col" :aria-sort="order === key ? ascending ? 'ascending' : 'descending' : 'none'">
              <button type="button" :aria-label="'按' + label + '排序'" @click="sort(key)">{{ label }} {{ metrics[key].unit }}{{ arrow(key) }}</button>
            </th><th v-if="key === 'peak'" scope="col">峰值时间</th>
          </template></tr></thead>
          <tbody>
            <tr v-for="row in rows" :key="row.circuit.id + '-' + row.span.start" :class="{ active: selected ? row.span.start === active?.start : row.circuit.id === main?.circuit.id }" @click="focus(row)">
              <th scope="row"><button type="button" class="energy-link"><template v-if="selected">{{ timeText(row.span.start) }}<small>至 {{ timeText(row.span.end) }}</small></template><template v-else>{{ row.circuit.name }}<small>{{ row.circuit.id }}</small></template></button></th>
              <td class="data-cell">{{ numberText(row.reading?.energy) }}<span class="branch-track"><i v-if="maximum" :style="{ width: 100 * Math.abs(row.reading?.energy ?? 0) / maximum + '%' }" /></span></td>
              <td class="data-cell">{{ numberText(row.reading?.peak?.value) }}</td>
              <td><a v-if="row.reading?.peak && canOpen('history')" class="energy-link" @click.stop :href="intervalTrend(row.circuit.id,hours,row.span,row.reading.peak.time)">{{ timeText(row.reading.peak.time) }}</a>
                <template v-else>{{ row.reading?.peak ? timeText(row.reading.peak.time) : '—' }}</template></td>
              <td class="data-cell">{{ numberText(row.reading?.average) }}</td>
              <td><span v-if="row.reading" class="report-coverage" :class="{ partial: row.reading.coverage < .999 }">{{ coverageText(row.reading.coverage) }}</span><span v-else>读取失败</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="busy" class="energy-empty">{{ requested.length ? '正在生成运行报表…' : '正在读取测点目录' }}</p>
      <p v-else-if="failures.length && !snapshot" class="energy-empty">运行报表加载失败，请刷新重试</p>
      <div v-else class="energy-empty"><FileText :size="24" aria-hidden="true" />当前没有可用的历史报表数据</div>
    </section>

  </main>
</template>

<style scoped src="./energy.css"></style>

<style scoped>
.report-table-card { margin-top: var(--business-section-gap); }
.report-table :is(td,th) { padding-inline: 12px; }
.report-table th button, .energy-report button.energy-link { border: 0; background: transparent; padding: 0; }
.report-table th button { color: inherit; font: inherit; }
.report-table thead button:hover, .report-table thead th:not([aria-sort="none"]) button { color: var(--energy-accent); }
.report-table tbody button.energy-link { display: block; text-align: left; color: var(--energy-accent); }
.report-table tbody tr { cursor: pointer; }
.report-table tbody tr.active { background: var(--energy-hover); }
.report-table td { white-space: nowrap; }
.energy-chart-footer .energy-link + .energy-link { margin-left: 8px; }
@media screen and (max-width: 570px) {
  .energy-actions { gap: 4px; }
  .energy-actions .energy-button { padding-inline: 8px; }
  .energy-report .report-view-tabs { gap: 2px; justify-content: space-between; }
  .energy-report .report-view-tabs :deep(a) { padding-inline: 2px; }
}
@media screen {
  .report-table-scroll { max-height: max(228px, 36dvh); }
  .report-table thead th { position: sticky; top: 0; z-index: 1; }
}
</style>
