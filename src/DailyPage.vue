<script setup lang="ts">
import './business-page.css'
import { computed, nextTick, ref } from 'vue'
import { Download, RefreshCw } from 'lucide-vue-next'
import EnergyIntervalProfile from './EnergyIntervalProfile.vue'
import EnergyBranchMix from './EnergyBranchMix.vue'
import EnergyMethod from './EnergyMethod.vue'
import { canOpen } from './permissions'
import { branchMix, energySource, intervalTrend, metrics, readMetric, readingValue, roundReading } from './energyReview'
import ReportPdfButton from './ReportPdfButton.vue'
import type { Point } from './model'
import { updateRouteQuery } from './navigation'
import { useMonitorQuery } from './useMonitoringFeed'
import { useEnergyHistory } from './useEnergyHistory'
import { INCOMER, calculateEnergy, circuitList, coverageText, downloadReportCsv, numberText, powerIntervals, type EnergyHours } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart, siteHourLabels } from './energyCalendar'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; screen?: boolean }>()
const params = useMonitorQuery()
const historyHours = ref<EnergyHours>(168)
const requested = computed(() => props.timestamp || props.telemetryError || props.points.length ? circuitList(props.points) : [])
const { snapshot, pending, failures, stale, refresh } = useEnergyHistory(requested, historyHours)
const hasHistory = computed(() => [...(snapshot.value?.reads.values() ?? [])].some(feed => feed.samples.length > 0))
const dateReference = computed(() => snapshot.value?.window.end ?? props.timestamp ?? Date.now())
const today = computed(() => siteDate(dateReference.value))
const oldest = computed(() => siteDate(dateReference.value - 6 * DAY))
const selectedDate = computed(() => {
  const date = params.value.get('date')
  return date && siteDayStart(date) !== null && date >= oldest.value && date <= today.value ? date : today.value
})
const hourColumns = computed(() => siteHourLabels(selectedDate.value))
const window = computed(() => {
  const start = siteDayStart(selectedDate.value)
  if (start === null || !snapshot.value) return undefined
  return { start, end: Math.min(start + DAY, snapshot.value.window.end) }
})
const rows = computed(() => requested.value.map(circuit => {
  const samples = snapshot.value?.reads.get(circuit.id)?.samples
  const intervals = samples ? powerIntervals(samples, historyHours.value) : []
  const reportWindow = window.value
  const total = samples && reportWindow && reportWindow.end > reportWindow.start
    ? calculateEnergy(intervals, reportWindow, samples)
    : null
  const cells = hourColumns.value.map(hour => {
    const end = Math.min(hour.end, reportWindow?.end ?? hour.end)
    const later = Boolean(reportWindow && end <= hour.start)
    const reading = samples && !later ? calculateEnergy(intervals, { start: hour.start, end }, samples, end !== hour.end) : null
    return { ...hour, label: hour.hour, end, later, reading }
  })
  return { ...circuit, total, cells }
}))
const source = computed(() => energySource(snapshot.value, stale.value))
const metric = computed(() => readMetric(params.value.get('metric')))
const unit = computed(() => metrics[metric.value].unit)
const matrix = ref<HTMLElement>()
const hourMix = ref(false)
const focused = computed(() => {
  const row = rows.value.find(item => item.id === params.value.get('point')) ?? rows.value[0]
  const active = row?.cells.filter(c => !c.later) ?? []
  const cell = active.find(c => c.start === Number(params.value.get('slot'))) ??
    [...active].sort((a,b) => (b.reading?.peak?.value ?? -Infinity) - (a.reading?.peak?.value ?? -Infinity))[0]
  return row && cell ? { row, cell } : undefined
})
const ranking = computed(() => branchMix(snapshot.value, requested.value, 168, hourMix.value ? focused.value?.cell : window.value))
const heat = computed(() => Math.max(0, ...rows.value.flatMap(row => row.cells.map(c => Math.abs(readingValue(c.reading, metric.value) ?? 0)))))
function tone(reading: typeof rows.value[number]['total']) {
  const value = readingValue(reading, metric.value)
  if (value == null || !heat.value) return undefined
  return { backgroundColor: `color-mix(in srgb, var(--energy-chart) ${Math.round(28 * Math.abs(value) / heat.value)}%, transparent)` }
}
async function selectSlot(id: string, start: number, byHour = true) {
  updateRouteQuery({ point: id, slot: start })
  if (byHour) hourMix.value = true
  await nextTick()
  const list = matrix.value
  const cell = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
  if (list && cell) list.scrollLeft += cell.getBoundingClientRect().left - list.getBoundingClientRect().left - list.clientWidth / 2
}
const valueText = (reading: typeof rows.value[number]['total']) => metric.value === 'coverage' && reading
  ? coverageText(reading.coverage) : numberText(readingValue(reading, metric.value))
const loading = computed(() => pending.value || !requested.value.length)
const tableMessage = computed(() => {
  if (!requested.value.length) return '正在读取测点目录'
  if (pending.value) return '正在读取回路历史…'
  if (failures.value.length && !snapshot.value) return '暂时无法生成用电日报，请刷新重试'
  return '暂无可显示的日报数据'
})


function selectDate(value: string) {
  if (siteDayStart(value) !== null && value >= oldest.value && value <= today.value) updateRouteQuery({ date: value, slot: null })
}

function stepDate(days: number) {
  const start = siteDayStart(selectedDate.value)
  if (start !== null) selectDate(siteDate(start + days * DAY))
}

const pdfReport = computed(() => {
  const main = rows.value.find(r => r.id === INCOMER)?.total
  return {
    title: '用电日报 · ' + metrics[metric.value].label,
    subtitle: [selectedDate.value, window.value && '截至 ' + siteDateTime(window.value.end, true) + '（北京）',
      source.value].filter(Boolean).join('   /   '),
    filename: '汇能智能-用电日报-' + selectedDate.value,
    metrics: [
      { label: '总进线电量 (kWh)', value: numberText(main?.energy) },
      { label: '采样峰值 (kW)', value: numberText(main?.peak?.value) },
      { label: '平均负荷 (kW)', value: numberText(main?.average) },
      { label: '有效覆盖', value: main ? coverageText(main.coverage) : '—' },
    ],
    columns: ['时段起点', ...rows.value.map(r => r.name + ' (' + unit.value + ')')],
    rows: [
      ['当日' + metrics[metric.value].label, ...rows.value.map(r => valueText(r.total))],
      ...metric.value === 'coverage' ? [] : [['有效覆盖', ...rows.value.map(r => r.total ? coverageText(r.total.coverage) : '读取失败')]],
      ...hourColumns.value.map((hour, index) => [hour.hour, ...rows.value.map(r => {
        const c = r.cells[index]
        return c.later ? '未到时段' : valueText(c.reading)
      })]),
    ],
    note: '按北京时间分段。总进线与支路分别列示，缺测以 — 标记。当前小时只统计截至上次采样的有效时段。',
  }
})

function exportCsv() {
  if (!snapshot.value) return
  const round = roundReading
  const extraCoverage = metric.value !== 'coverage'
  const metricTitle = metric.value === 'energy' ? '合计' : '当日' + metrics[metric.value].label
  downloadReportCsv([
    ['日期（UTC+8）', '数据来源', '分类', '回路', '测点', metricTitle + '（' + unit.value + '）', ...(extraCoverage ? ['有效覆盖（%）'] : []), ...hourColumns.value.map(item => item.hour + '（' + unit.value + '）')],
    ...rows.value.map(row => [
      selectedDate.value, energySource(snapshot.value, stale.value, row.id), row.id === INCOMER ? '总进线' : '支路',
      row.name, row.id, round(readingValue(row.total, metric.value)), ...(extraCoverage ? [row.total ? round(row.total.coverage * 100) : null] : []),
      ...row.cells.map(cell => round(readingValue(cell.reading, metric.value))),
    ]),
  ], '汇能智能-用电日报-' + selectedDate.value + (metric.value === 'energy' ? '' : '-' + metrics[metric.value].label) + '.csv')
}
</script>

<template>
  <main class="business-page energy-view daily-view" aria-labelledby="daily-title">
    <header class="energy-header"><div class="energy-heading"><h1 id="daily-title">用电日报</h1><span v-if="source" class="energy-source">{{ source }}</span></div><div class="energy-actions">
      <button type="button" class="energy-button" :disabled="loading" @click="refresh"><RefreshCw :size="15" />刷新数据</button>
      <ReportPdfButton class="energy-button" :report="pdfReport" :disabled="loading || !hasHistory" />
      <button type="button" class="energy-button energy-primary" :disabled="loading || !hasHistory" @click="exportCsv"><Download :size="15" />导出 CSV</button>
    </div></header>
    <div class="energy-toolbar">
      <div class="energy-filters">
        <button type="button" class="energy-button" :disabled="selectedDate === oldest" @click="stepDate(-1)">前一天</button>
        <label class="energy-field">统计日期<input type="date" :value="selectedDate" :min="oldest" :max="today" @change="selectDate(($event.target as HTMLInputElement).value)" /></label>
        <button type="button" class="energy-button" :disabled="selectedDate === today" @click="stepDate(1)">后一天</button>
        <button v-if="selectedDate !== today" type="button" class="energy-button" @click="selectDate(today)">今天</button>
      </div>
      <span class="energy-period" v-if="window">北京 · 截至 {{ siteDateTime(window.end) }}</span>
      <EnergyMethod>电量按相邻有效功率采样积分，平均负荷按有效时长加权。覆盖率按已过时段计算。支路占比仅计共同有效时段，不含总进线。— 表示缺测，··· 表示未到时段。</EnergyMethod>
    </div>
    <p v-if="failures.length" class="business-warning" role="status">{{ stale ? '刷新失败，显示上次快照。' : snapshot ? '部分回路历史读取失败，缺测留空。' : '历史接口暂不可用。' }}</p>
    <div v-if="hasHistory && focused" class="daily-profile">
      <EnergyIntervalProfile :rows="focused.row.cells" :name="focused.row.name + ' · 分时' + metrics[metric].label" :metric="metric" :active="focused.cell.start"
        @select="selectSlot(focused.row.id, $event)" @metric="updateRouteQuery({ metric: $event })">
        <div class="daily-detail" role="status">
          <strong>{{ focused.cell.hour }} – {{ siteDateTime(focused.cell.end).slice(11) }}</strong>
          <span>{{ numberText(focused.cell.reading?.energy) }} kWh</span>
          <span>峰值 {{ numberText(focused.cell.reading?.peak?.value) }} kW <template v-if="focused.cell.reading?.peak">· {{ siteDateTime(focused.cell.reading.peak.time,true).slice(11) }}</template></span>
          <span>覆盖 {{ focused.cell.reading ? coverageText(focused.cell.reading.coverage) : '—' }}</span>
          <a v-if="canOpen('history')" class="energy-link" :href="intervalTrend(focused.row.id, 168, focused.cell, focused.cell.reading?.peak?.time)">查看趋势</a>
        </div>
      </EnergyIntervalProfile>
      <EnergyBranchMix v-if="ranking.rows.length" :mix="ranking" :active="focused.row.id" period="全天" :interval="focused.cell.hour" :single="hourMix"
        @scope="hourMix = $event" @select="selectSlot($event, focused.cell.start, false)" />
    </div>
    <section class="business-surface energy-card" aria-labelledby="daily-table-title" :aria-busy="loading && !hasHistory">
      <header class="energy-panel-head"><h2 id="daily-table-title">回路逐小时{{ metric === 'energy' ? '用电量' : metrics[metric].label }}</h2><span>{{ selectedDate }} · {{ unit }}</span></header>
      <div v-if="hasHistory && rows.length" ref="matrix" class="daily-table-scroll" tabindex="0" role="region" aria-label="回路逐小时用电量矩阵">
        <table class="daily-table">
          <thead><tr><th scope="col">回路</th><th scope="col">当日{{ metrics[metric].label }}</th><th v-if="metric !== 'coverage'" scope="col">覆盖</th><th v-for="col in hourColumns" :key="col.start" scope="col">{{ col.hour }}</th></tr></thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id" :class="{ 'daily-incomer': row.id === INCOMER }">
              <th scope="row">{{ row.name }}<small>{{ row.id === INCOMER ? '总进线' : '支路' }}</small></th>
              <td class="daily-total">{{ valueText(row.total) }}</td>
              <td v-if="metric !== 'coverage'">{{ row.total ? coverageText(row.total.coverage) : '—' }}</td>
              <td v-for="cell in row.cells" :key="cell.start" :style="tone(cell.reading)" :class="{ 'daily-missing': cell.reading?.energy == null }">
                <span v-if="cell.later" title="尚未到该时段">···</span>
                <button v-else type="button" :aria-label="row.name + ' ' + cell.hour + (metric === 'energy' ? ' 用电明细' : ' ' + metrics[metric].label + '明细')" :aria-pressed="focused?.row.id === row.id && focused?.cell.start === cell.start" @click="selectSlot(row.id, cell.start)">{{ valueText(cell.reading) }}</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="energy-empty">{{ tableMessage }}</p>
    </section>
  </main>
</template>

<style scoped src="./energy.css"></style>
<style scoped src="./energy-calendar.css"></style>
<style scoped>
.daily-profile { display: grid; grid-template-columns: minmax(0, 1fr) minmax(314px, 32%); gap: var(--business-section-gap); margin-bottom: var(--business-section-gap); }
.daily-profile > :only-child { grid-column: 1/-1; }
.daily-detail { gap: 4px 12px; padding-inline: 12px; }
.daily-detail a { margin-left: auto; }
.daily-table td button[aria-pressed="true"] { outline: 1px solid var(--energy-accent); }
@media(max-width: 1090px) { .daily-profile { grid-template-columns: minmax(0,1fr); } }
</style>
