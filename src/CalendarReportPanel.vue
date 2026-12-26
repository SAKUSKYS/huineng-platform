<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Download, RefreshCw } from 'lucide-vue-next'
import EnergyMethod from './EnergyMethod.vue'
import { intervalTrend } from './energyReview'
import ReportPdfButton from './ReportPdfButton.vue'
import ReportViewTabs from './ReportViewTabs.vue'
import { calendarFeed, calendarReport, calendarValues, valueNotes,
  type CalendarFeed, type CalendarPeriod, type CalendarRow, type CalendarValue } from './calendarReport'
import { coverageText, downloadReportCsv } from './energy'
import { siteDate, siteDateTime } from './energyCalendar'
import type { Point } from './model'
import { useMonitorQuery } from './navigation'
import { allows, canOpen } from './permissions'
import { isAnalog } from './pointDisplay'
import { apiFetch, session } from './session'
import { primaryPower } from './stationDefaults'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError?: boolean }>()
const query = useMonitorQuery('reports')
const options = computed(() => props.points.filter(isAnalog))
const chosen = ref(query.value.get('point') ?? '')
const point = computed(() => options.value.find(p => p.id === chosen.value) ??
  options.value.find(p => p.id === primaryPower) ?? options.value[0])
const pointName = computed(() => point.value ? [point.value.device, point.value.name, point.value.id].join(' · ') : '')
const unit = computed(() => point.value?.unit ? ' (' + point.value.unit + ')' : '')
const period = ref<CalendarPeriod>('day')
const metric = ref<CalendarValue>('last')
const day = ref(siteDate(Date.now()))
const month = ref(day.value.slice(0, 7))
const daily = computed(() => period.value === 'day')
const date = computed(() => daily.value ? day.value : month.value)
const title = computed(() => daily.value ? '运行日报' : '运行月报')
function switchPeriod(mode: CalendarPeriod) {
  if (mode === period.value) return
  if (mode === 'month') {
    month.value = day.value.slice(0, 7) || siteDate(Date.now()).slice(0, 7)
    metric.value = 'max'
  } else {
    if (month.value && !day.value.startsWith(month.value)) day.value = month.value + '-01'
    metric.value = 'last'
  }
  period.value = mode
}

const feed = shallowRef<CalendarFeed>()
const revision = ref(0)
const failed = ref(false)
const pending = ref(false)
const allowed = computed(() => allows('analysis.view'))
watch([() => point.value?.id, () => point.value?.unit, () => session.value?.user?.id, allowed, revision],
  async ([id, unit], _, onCleanup) => {
    failed.value = false
    feed.value = undefined
    pending.value = false
    if (!allowed.value || !id || unit === undefined) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    pending.value = true
    try {
      const params = new URLSearchParams({ point: id, hours: '168', resolution: '5m' })
      const response = await apiFetch('/api/history?' + params, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]), cache: 'no-store',
      })
      if (!response.ok) throw Error('历史数据读取失败')
      const data = await response.json()
      if (!controller.signal.aborted) feed.value = calendarFeed(data, id, unit, Date.now())
    } catch {
      if (!controller.signal.aborted) failed.value = true
    } finally {
      if (!controller.signal.aborted) pending.value = false
    }
  }, { immediate: true })

const report = computed(() => feed.value && calendarReport(feed.value, period.value, date.value, metric.value))
const total = computed(() => report.value?.total)
const rows = computed(() => report.value?.rows ?? [])
const canExport = computed(() => !!total.value?.count && !pending.value && allowed.value)
const issue = computed(() => {
  if (!allowed.value) return '当前账号无历史分析权限。'
  if (!point.value) return props.telemetryError ? '测点目录暂不可用。' : props.timestamp ? '本站暂无可选的模拟量测点。' : '正在读取测点目录…'
  if (failed.value) return '历史读取失败，请刷新重试。'
  if (pending.value) return '正在读取最近 7 天的历史…'
  if (!report.value) return '请选择有效的' + (daily.value ? '日期' : '月份') + '。'
  return ''
})
const scroll = ref<HTMLElement>()
watch([feed, date, period], () => {
  const value = report.value
  if (!value || !scroll.value) return
  const index = value.rows.findIndex(r => r.range)
  const elements = scroll.value.querySelectorAll<HTMLTableRowElement>('tbody tr')
  scroll.value.scrollTop = index > 0 && elements[index] ? elements[index].offsetTop - elements[0].offsetTop : 0
}, { flush: 'post' })

const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const number = (n: number | null | undefined) => n == null ? '—' : format.format(n)
const coverage = (r: CalendarRow) => r.coverage === null ? '—' : coverageText(r.coverage)
const time = (t?: number) => t === undefined ? '—' : siteDateTime(t, true).slice(11)
const fullTime = (t?: number) => t === undefined ? null : siteDateTime(t, true)
const spanText = computed(() => {
  const range = total.value?.range
  return range ? '可查时段 ' + fullTime(range.start) + ' 至 ' + fullTime(range.end) : '所选周期没有处于近 7 天内的时段'
})
const metricLabel = computed(() => calendarValues[metric.value] + unit.value)
const precision = computed(() => valueNotes[metric.value])
const scopeNote = '北京时间，含起点、不含终点。仅统计近 7 天的历史样本，缺测不补值。有效覆盖按相邻有效读数间隔不超过 5 分钟的累计时长除以可查时长计算。'
const hasTime = computed(() => ['min', 'max', 'last'].includes(metric.value))
const columns = computed(() => [daily.value ? '时段' : '日期', metricLabel.value,
  ...(hasTime.value ? ['取值时间'] : []), '首个有效样本', '末个有效样本', '有效样本数', '有效覆盖', '数据状态'])
const summary = computed(() => {
  const t = total.value
  if (!t) return []
  return [
    { label: (daily.value ? '当日' : '当月') + metricLabel.value, value: number(t.value) },
    { label: '样本范围' + unit.value, value: t.count ? number(t.min) + ' ~ ' + number(t.max) : '—' },
    { label: '有效样本数', value: number(t.count) },
    { label: '可查时段有效覆盖', value: coverage(t) },
  ]
})
const filename = computed(() => [title.value, date.value, point.value?.id, calendarValues[metric.value]].join('-'))
const pdfReport = computed(() => ({
  title: title.value + ' · ' + date.value + ' · ' + calendarValues[metric.value],
  filename: filename.value,
  subtitle: [pointName.value, feed.value?.source, spanText.value].join('   /   '),
  metrics: summary.value,
  columns: columns.value,
  rows: rows.value.map(r => [r.label, number(r.value), ...(hasTime.value ? [time(r.at)] : []),
    time(r.first), time(r.last), r.count, coverage(r), r.status]),
  note: precision.value + scopeNote,
}))
function exportCsv() {
  if (!canExport.value || !feed.value) return
  const headers = ['来源', '设备', '测点', '变量', '周期', '可查起点（北京时间）', '可查终点（北京时间）', ...columns.value]
  downloadReportCsv([headers, ...rows.value.map(r => [
    feed.value!.source, point.value.device, point.value.id, point.value.name, date.value,
    r.range ? fullTime(r.range.start) : null, r.range ? fullTime(r.range.end) : null, r.label,
    r.value === null ? null : Number(r.value.toFixed(3)), ...(hasTime.value ? [fullTime(r.at)] : []),
    fullTime(r.first), fullTime(r.last), r.count, r.coverage === null ? null : coverage(r), r.status,
  ])], filename.value + '.csv')
}
</script>

<template>
  <main class="business-page energy-view calendar-report" aria-labelledby="calendar-title">
    <header class="energy-header">
      <div class="energy-heading"><h1 id="calendar-title">运行报表</h1>
        <span class="energy-source">{{ feed?.source || '历史数据' }} · 北京时间</span>
      </div>
      <div class="energy-actions">
        <span v-if="feed" class="energy-period">截至 {{ fullTime(feed.now) }}</span>
        <button type="button" class="energy-button" :disabled="!point || !allowed || pending" @click="revision++"><RefreshCw :size="15" />刷新</button>
        <ReportPdfButton class="energy-button" :report="pdfReport" :disabled="!canExport" />
        <button type="button" class="energy-button energy-primary" :disabled="!canExport" @click="exportCsv"><Download :size="15" />导出 CSV</button>
      </div>
    </header>
    <ReportViewTabs />
    <div class="energy-toolbar">
      <div class="energy-filters">
        <div class="business-segments energy-ranges" role="group" aria-label="报表周期">
          <button type="button" :aria-pressed="daily" @click="switchPeriod('day')">日报</button>
          <button type="button" :aria-pressed="!daily" @click="switchPeriod('month')">月报</button>
        </div>
        <label v-if="daily" class="energy-field">日期<input v-model="day" type="date" aria-label="报表日期" /></label>
        <label v-else class="energy-field">月份<input v-model="month" type="month" aria-label="报表月份" /></label>
        <label class="energy-field calendar-point">测点
          <select :value="point?.id" aria-label="报表测点" :disabled="!point" @change="chosen = ($event.target as HTMLSelectElement).value">
            <option v-for="p in options" :key="p.id" :value="p.id">{{ p.device }} · {{ p.name }} · {{ p.id }}</option>
          </select>
        </label>
        <label class="energy-field">取值<select v-model="metric" aria-label="统计取值">
          <option v-for="(label, id) in calendarValues" :key="id" :value="id">{{ label }}</option>
        </select></label>
      </div>
    </div>
    <p v-if="issue" class="business-surface energy-empty" role="status">{{ issue }}</p>
    <template v-else-if="total">
      <section class="business-surface energy-summary" aria-label="周期汇总">
        <article v-for="m in summary" :key="m.label" class="energy-metric"><div><span>{{ m.label }}</span><strong>{{ m.value }}</strong></div></article>
      </section>
      <section class="business-surface energy-card" aria-labelledby="calendar-detail">
        <header class="energy-panel-head">
          <h2 id="calendar-detail">{{ daily ? '逐时明细' : '逐日明细' }}<small>{{ pointName }}</small></h2>
          <span>{{ spanText }}</span>
          <EnergyMethod>{{ precision }}{{ scopeNote }}</EnergyMethod>
        </header>

        <p v-if="!total.count" class="calendar-empty" role="status">{{ !total.range ? total.status : '可查时段内没有有效采样' }}，无可导出的数据。</p>

        <div ref="scroll" class="report-table-scroll" tabindex="0" role="region" :aria-label="title">
          <table class="report-table">
            <thead><tr><th v-for="label in columns" :key="label" scope="col">{{ label }}</th></tr></thead>
            <tbody>
              <tr v-for="r in rows" :key="r.start" :class="{ outside: !r.range }">
                <th scope="row">
                  <button v-if="r.range && !daily" class="energy-link" type="button" @click="day=r.label; period='day'">{{ r.label }}</button>
                  <a v-else-if="r.range && point && canOpen('history')" class="energy-link" :href="intervalTrend(point.id,168,r.range,r.at) + '&resolution=5m'">{{ r.label }}</a>
                  <template v-else>{{ r.label }}</template><small v-if="!r.range || r.value === null">{{ r.status }}</small></th>
                <td class="data-cell">{{ number(r.value) }}</td>
                <td v-if="hasTime">{{ time(r.at) }}</td>
                <td>{{ time(r.first) }}</td><td>{{ time(r.last) }}</td><td>{{ number(r.count) }}</td>
                <td><span v-if="r.range" class="report-coverage" :class="{ partial: r.coverage !== 1 }">{{ coverage(r) }}</span><template v-else>—</template></td>
                <td>{{ r.status }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </main>
</template>

<style scoped src="./energy.css"></style>
<style scoped>
.calendar-report .energy-metric { padding-block: 12px; }
.calendar-report .energy-metric strong { font-size: clamp(18px, 1.7vw, 26px); }
.calendar-report .energy-panel-head h2 { white-space: normal; overflow-wrap: anywhere; }
.calendar-report .calendar-point { min-width: 0; max-width: 100%; }
.calendar-report .calendar-point select { width: min(312px, 65vw); max-width: 100%; }
.calendar-report .calendar-empty { padding: 0 16px 10px; font-size: 12px; color: var(--energy-soft); line-height: 1.6; }
.calendar-report .calendar-empty { color: var(--energy-warning); }
.calendar-report .report-table-scroll { max-height: max(320px, calc(100dvh - 420px)); }
.calendar-report .report-table thead th { position: sticky; inset-block-start: 0; z-index: 1; }
.calendar-report .report-table :is(th, td) { padding: 6px 12px; height: 36px; white-space: nowrap; }
.calendar-report .report-table :is(th, td):not(:first-child,:last-child) { text-align: right; }
.calendar-report .report-table .outside :is(th, td) { color: var(--energy-soft); font-weight: 400; }
.calendar-report .report-table tr:not(.outside) .data-cell { color: var(--energy-accent); }
.calendar-report .report-table tbody th small { display: none; }
.calendar-report button.energy-link { background: none; border: none; padding: 0; }
@media (max-width: 830px) {
  .calendar-report .report-table tbody th small { display: block; }
  .calendar-report .report-table tr > th:first-child { position: sticky; inset-inline-start: 0; background: var(--energy-panel); }
  .calendar-report .report-table thead tr > th:first-child { z-index: 2; background: var(--energy-row); }
}
@media (max-width: 570px) {
  .calendar-report .energy-actions .energy-period { flex-basis: 100%; }
  .calendar-report .energy-button { padding-inline: 9px; }
  .calendar-report .energy-filters { min-width: 0; }
  .calendar-report .report-view-tabs { gap: 2px; justify-content: space-between; }
  .calendar-report .report-view-tabs :deep(a) { padding-inline: 2px; }
  .calendar-report .calendar-empty { padding-inline: 12px; }
}
</style>
