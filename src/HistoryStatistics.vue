<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { AlertTriangle, ChevronLeft, ChevronRight, Database, Download, RefreshCw, X } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import ChartDataStatus from './ChartDataStatus.vue'
import { downloadReportCsv, HOUR } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { historyLabel, pointPrecision } from './pointDisplay'
import { apiFetch } from './session'
import { trendTime } from './trendReview'

type Stats = {
  count: number; backfillCount: number
  avg: number | null; max: number | null; min: number | null
  maxAt: number | null; minAt: number | null; firstAt: number | null; lastAt: number | null
}
const readReasons = {
  lag: '副本同步滞后', unavailable: '副本不可用', mismatch: '双库数据不一致', identity: '副本归属不符',
  unverified: '副本尚未核对', busy: '查询繁忙', configuration: '查询配置异常', timeout: '副本查询超时',
}
type HistoryRead = {
  mode: 'local' | 'compare' | 'prefer'
  servedBy: 'sqlite' | 'mysql'
  state: 'local' | 'matched' | 'fallback'
  reason?: keyof typeof readReasons
}
type Report = {
  point: string; unit: string; source: 'simulation' | 'ingest'; gatewayId: string
  storage?: HistoryRead
  days: number; stepMs: number; start: number; end: number; generatedAt: number
  lastReceivedAt: number | null; stale: boolean; summary: Stats; buckets: (Stats & { time: number })[]
}
const props = defineProps<{ point: string; name: string }>()
const query = useMonitorQuery()
const options = [1, 7, 30, 90, 365]
const days = computed(() => options.find(n => n === Number(query.value.get('days'))) ?? 1)
const date = computed(() => query.value.get('date') || '')
const hour = computed(() => {
  const h = query.value.get('hour')
  return days.value === 1 && h != null && /^([0-9]|1[0-9]|2[0-3])$/.test(h) ? Number(h) : null
})
const clockHour = (n: number) => String(n).padStart(2, '0') + ':00'
const data = shallowRef<Report>()
const readPath = computed(() => {
  const read = data.value?.storage
  if (!read || !['sqlite','mysql'].includes(read.servedBy)) return
  const db = read.servedBy === 'mysql' ? 'MySQL' : 'SQLite'
  if (read.state === 'fallback') {
    const reason = read.reason && Object.hasOwn(readReasons, read.reason) ? readReasons[read.reason] : '副本不可用'
    return { warning: true, label: (read.mode === 'prefer' ? '已回退 ' : '') + db + ' · ' + reason }
  }
  return { warning: false, label: read.state === 'matched' ? db + ' · 双库一致' : db }
})
const failure = ref('')
const pending = ref(false)
const today = ref(siteDate(Date.now()))
const earliest = (span: number) => siteDate(siteDayStart(today.value)! - ((span === 1 ? 31 : 400) - span) * DAY)
const endDate = computed(() => date.value || today.value)
const range = computed(() => {
  const params = new URLSearchParams({ point: props.point, days: String(days.value) })
  if (date.value) params.set('date', date.value)
  if (hour.value != null) params.set('hour', String(hour.value))
  return '/api/history-statistics?' + params
})

let active: AbortController | undefined
async function load() {
  if (active) return
  const request = new AbortController()
  active = request
  pending.value = true
  try {
    const response = await apiFetch(range.value, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]) })
    if (request.signal.aborted) return
    if ([400, 401, 403, 404, 409].includes(response.status)) {
      data.value = undefined
      failure.value = response.status === 400 ? '统计区间或测点无效' : response.status === 404 || response.status === 409
        ? '本站尚未启用历史统计' : '当前账号无法读取历史统计'
      return
    }
    if (!response.ok) throw new Error()
    const report: Report = await response.json()
    if (request.signal.aborted) return
    if (report.point !== props.point || report.days !== days.value || !report.summary || !Array.isArray(report.buckets)
      || !Number.isSafeInteger(report.generatedAt) || !report.stepMs) throw new Error()
    const startDay = siteDayStart(date.value || siteDate(report.generatedAt))
    if (startDay == null || report.start !== startDay - (days.value-1)*DAY + (hour.value ?? 0)*HOUR ||
      (hour.value != null && report.end > report.start + HOUR)) throw new Error()
    today.value = siteDate(report.generatedAt)
    data.value = report
    failure.value = ''
  } catch {
    if (!request.signal.aborted) failure.value = data.value ? '刷新失败 · 保留上次统计' : '无法读取历史统计'
  } finally {
    if (request === active) {
      active = undefined
      pending.value = false
    }
  }
}
watch(range, () => {
  active?.abort()
  active = undefined
  data.value = undefined
  failure.value = ''
  void load()
}, { immediate: true })
const timer = window.setInterval(() => { if (!document.hidden && !date.value) void load() }, 60_000)
onBeforeUnmount(() => { window.clearInterval(timer); active?.abort() })

function choose(span: number, day = date.value, drill = false) {
  const valid = day >= earliest(span) && day <= today.value && siteDayStart(day) !== null
  updateRouteQuery({ days: span, date: valid ? day : null, hour: null, minute: null }, { replace: !drill })
}
function changeDate(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  if (!input.checkValidity()) { input.reportValidity(); input.value = endDate.value }
  else choose(days.value, input.value)
}

const precision = computed(() => pointPrecision(props.point) + 1)
const fmt = computed(() => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: precision.value }))
const number = (n: number | null) => n == null ? '—' : fmt.value.format(n)
const stamp = (n: number | null) => n == null ? '—' : siteDateTime(n, true)
const bucketTime = (n: number) => data.value?.stepMs === DAY ? siteDate(n) : siteDateTime(n)
const step = computed(() => data.value?.stepMs === DAY ? '日' : data.value?.stepMs === HOUR ? '小时' : '分钟')
// The minute is a position within the loaded hour. It never changes the API
// window and must not follow a fallback measurement or a different date.
const pinned = computed(() => {
  const minute = query.value.get('minute')
  const report = data.value
  if (!report || report.stepMs !== 60_000 || hour.value == null ||
      query.value.get('point') !== props.point || !minute || !/^(?:[0-9]|[1-5][0-9])$/.test(minute)) return
  return report.buckets.find(r => r.time === report.start + Number(minute) * report.stepMs)
})
const sampleClock = (at: number | null) => at == null ? '—' : trendTime(at, true).slice(11)
const dimensions = [
  { id: 'max', name: '最大值', color: 'var(--theme-chart-3)', dash: '5 3' },
  { id: 'min', name: '最小值', color: 'var(--theme-chart-2)', dash: '3 3' },
  { id: 'avg', name: '平均值', color: 'var(--theme-chart-primary)', dash: '' },
] as const
// A newly commissioned station may have just a few minutes of data. Trim
// empty margins only, leaving every interior gap and the full report intact.
const fullAxis = ref(false)
const plot = computed(() => {
  const rows = data.value?.buckets ?? []
  const first = rows.findIndex(row => row.count > 0)
  let last = rows.length - 1
  while (last >= 0 && !rows[last].count) last--
  const sparse = first >= 0 && last - first + 1 < rows.length / 2
  const focus = pinned.value ? rows.indexOf(pinned.value) : -1
  const selected = !fullAxis.value && sparse
    ? rows.slice(Math.max(0, (focus < 0 ? first : Math.min(first, focus)) - 2), Math.max(last, focus) + 3)
    : rows
  const start = selected[0]?.time ?? 0
  const end = selected.at(-1)?.time ?? start
  const ticks = selected.length > 12 ? undefined : selected.filter((_, i) =>
    i === 0 || i === selected.length - 1 || i === Math.floor(selected.length / 2)).map(row => row.time)
  const hours = hour.value != null ? 1 : data.value?.stepMs !== DAY && end - start < DAY ? 24 : days.value * 24
  return { rows: selected, sparse, hours, ticks, window: { start, end: Math.max(start + 1, end) } }
})
const series = computed(() => dimensions.map(metric => ({
  ...metric, samples: plot.value.rows.map(row => ({
    time: row.time, value: row[metric.id], backfilled: metric.id === 'avg' && row.backfillCount > 0,
  })),
})))

const filters = ['全部', '有记录', '无记录', '含补传'] as const
const filter = ref<typeof filters[number]>('全部')
const page = ref(0)
const pageSize = 15
const records = computed(() => data.value?.buckets.filter(row =>
  filter.value === '全部' || (filter.value === '含补传' ? row.backfillCount > 0 : (row.count > 0) === (filter.value === '有记录'))).reverse() ?? [])
const missing = computed(() => data.value?.buckets.filter(row => !row.count).length)
const pages = computed(() => Math.ceil(records.value.length / pageSize))
const visible = computed(() => records.value.slice(page.value * pageSize, (page.value + 1) * pageSize))
watch(range, () => { filter.value = '全部'; page.value = 0; fullAxis.value = false })
const pinnedIndex = computed(() => pinned.value ? records.value.indexOf(pinned.value) : -1)
watch([filter, pinnedIndex], ([f, index], [old]) => {
  if (index >= 0) page.value = Math.floor(index / pageSize)
  else if (f !== old) {
    page.value = 0
    if (pinned.value) updateRouteQuery({ minute: null })
  }
})
const tableBody = ref<HTMLDivElement>()
watch(() => pinned.value?.time, time => {
  const body = tableBody.value
  if (time == null || !body || body.scrollHeight <= body.clientHeight) return
  body.querySelector('[aria-current="time"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}, { flush: 'post' })
function pin(at: number) {
  const report = data.value
  if (!report || report.stepMs !== 60_000 || hour.value == null || !report.buckets.some(r => r.time === at)) return
  if (!records.value.some(r => r.time === at)) filter.value = '全部'
  updateRouteQuery({ point: props.point, minute: (at - report.start) / report.stepMs })
}
function changePage(delta: number) {
  if (pinned.value) updateRouteQuery({ minute: null })
  page.value += delta
}
watch(pages, n => { page.value = Math.max(0, Math.min(n - 1, page.value)) })

function download() {
  const report = data.value
  if (!report || !records.value.length) return
  const exact = (ms: number | null) => ms == null ? '' : trendTime(ms, true)
  const source = historyLabel(report.source)
  downloadReportCsv([
    ['设备及测点', '点号', '单位', '来源', '网关', '粒度', '时段起点（北京）', '状态', '有效样本', '补传样本',
      '平均值', '最大值', '最大值时间', '最小值', '最小值时间', '首个样本', '末个样本', '统计生成时间', '最近接收时间', '采集状态'],
    ...records.value.map(row => [props.name, props.point, report.unit, source, report.gatewayId, step.value, exact(row.time),
      !row.count ? '无记录' : row.backfillCount ? '含补传' : '有记录', row.count, row.backfillCount,
      row.avg, row.max, exact(row.maxAt), row.min, exact(row.minAt), exact(row.firstAt), exact(row.lastAt),
      exact(report.generatedAt), exact(report.lastReceivedAt), failure.value ? '上次快照' : report.stale ? '已失效' : '正常']),
  ], [props.point, '历史统计', siteDate(report.start), endDate.value,
    ...(hour.value == null ? [] : [hour.value + '时']), filter.value].join('-') + '.csv')
}
</script>

<template>
  <section class="history-stats" aria-label="历史统计" :aria-busy="pending">
    <div class="business-surface">
      <header class="stat-bar">
        <h2>{{ name }} <small>{{ point }}</small></h2>
        <div class="stat-tools" role="group" aria-label="统计区间">
          <div class="business-segments" role="group" aria-label="统计天数">
            <button v-for="span in options" :key="span" type="button" :aria-pressed="days === span" @click="choose(span)">{{ span }} 天</button>
          </div>
          <label>{{ days === 1 ? '日期' : '截至' }}
            <input type="date" :min="earliest(days)" :max="today" :value="endDate" @change="changeDate">
          </label>
          <button v-if="hour != null" class="text-link" type="button" @click="choose(1)">返回全天</button>
          <button v-if="date" class="text-link" type="button" @click="choose(days, '')">今天</button>
          <button type="button" class="action" :disabled="pending" @click="load"><RefreshCw :size="14" />刷新</button>
        </div>
      </header>
      <template v-if="data">
        <div class="stat-context" aria-live="polite">
          <span>{{ siteDate(data.start) }}{{ days === 1 ? '' : ' 至 ' + endDate }} <b v-if="hour != null">{{ clockHour(hour) }}–{{ clockHour(hour+1) }}</b> · 北京时间 · 按{{ step }}</span>
          <span>{{ historyLabel(data.source) }} · {{ data.gatewayId }}</span>
          <span :class="{ warn: data.stale }">{{ data.stale ? '采集已失效 · ' : failure ? '上次快照 · ' : '' }}最近接收 {{ stamp(data.lastReceivedAt) }}</span>
          <span v-if="readPath" class="read-path" :class="{ warn: readPath.warning }" role="group" aria-label="统计查询来源">
            <AlertTriangle v-if="readPath.warning" :size="14" aria-hidden="true" />
            <Database v-else :size="14" aria-hidden="true" />
            {{ failure ? '上次查询 ' : '' }}{{ readPath.label }}
          </span>
          <span v-if="failure" class="warn">{{ failure }}</span>
        </div>
        <div class="metrics">
          <div v-for="item in dimensions" :key="item.id">
            <span><i :class="{ dashed: item.dash }" :style="{ color: item.color }"/>{{ item.name }}</span>
            <b>{{ number(data.summary[item.id]) }} <small>{{ data.unit }}</small></b>
            <small v-if="item.id === 'avg'">按有效样本加权</small>
            <small v-else>{{ stamp(item.id === 'max' ? data.summary.maxAt : data.summary.minAt) }}</small>
          </div>
          <div><span>有效样本</span><b>{{ number(data.summary.count) }}</b>
            <small :class="{ warn: data.summary.backfillCount }">补传 {{ number(data.summary.backfillCount) }}</small>
          </div>
        </div>
        <div v-if="plot.sparse" class="axis-range">
          <span>图示 {{ bucketTime(plot.window.start) }} 至 {{ bucketTime(plot.window.end) }}</span>
          <button type="button" class="text-link" @click="fullAxis = !fullAxis">{{ fullAxis ? '聚焦有记录时段' : '显示完整时段' }}</button>
        </div>
        <CompareChart class="stat-plot" :series="series" :unit="data.unit" :hours="plot.hours" :precision="precision"
          :sample-interval="data.stepMs" :window="plot.window" :label-times="plot.ticks" time-zone="Asia/Shanghai"
          :cursor="pinned?.time" :selectable="hour != null" @select="pin"
          :format-time="bucketTime" :label="name + ' 历史统计曲线'" empty="所选时段暂无有效样本" />
        <div v-if="pinned" class="minute-readout" role="group" aria-label="定位分钟">
          <div class="pin-controls">
            <button class="action" type="button" aria-label="上一分钟" :disabled="pinned.time <= data.start" @click="pin(pinned.time-data.stepMs)"><ChevronLeft :size="15" /></button>
            <b>{{ bucketTime(pinned.time).slice(11) }}</b>
            <button class="action" type="button" aria-label="下一分钟" :disabled="pinned.time+data.stepMs >= data.end" @click="pin(pinned.time+data.stepMs)"><ChevronRight :size="15" /></button>
          </div>
          <div class="pin-values" aria-live="polite" aria-atomic="true">
            <template v-if="pinned.count">
              <span>均值 <strong>{{ number(pinned.avg) }} {{ data.unit }}</strong></span>
              <span>样本 <strong>{{ number(pinned.count) }}</strong></span>
              <span :class="{ warn:pinned.backfillCount }">补传 <strong>{{ number(pinned.backfillCount) }}</strong></span>
              <span>首末采样 <strong>{{ sampleClock(pinned.firstAt) }} – {{ sampleClock(pinned.lastAt) }}</strong></span>
            </template>
            <span v-else>该分钟无记录</span>
          </div>
          <button type="button" aria-label="取消定位" class="action" @click="updateRouteQuery({ minute:null })"><X :size="14" /></button>
        </div>
      </template>
      <div v-else class="stat-status">
        <ChartDataStatus :message="failure || '正在读取历史统计'" :state="failure ? 'error' : 'loading'" />
      </div>
    </div>
    <div v-if="data" class="business-surface stat-table">
      <header class="stat-bar">
        <h2>{{ step }}明细 <small>无记录 {{ missing }} / {{ data.buckets.length }}</small></h2>
        <div class="business-segments" role="group" aria-label="明细筛选">
          <button v-for="f in filters" :key="f" type="button" :aria-pressed="filter === f" @click="filter = f">{{ f }}</button>
        </div>
        <button class="action" type="button" :disabled="!records.length" @click="download"><Download :size="14" />导出 CSV</button>
      </header>
      <div ref="tableBody" class="stat-scroll" :key="page + filter">
        <table>
          <thead><tr><th>时段起点（北京）</th><th>平均值</th><th>最大值</th><th>最小值</th><th>有效样本</th><th>补传</th><th>最大值时间</th><th>最小值时间</th></tr></thead>
          <tbody>
            <tr v-row-selection v-for="row in visible" :key="row.time" :class="{ missing: !row.count }" :aria-current="pinned === row ? 'time' : undefined">
              <th scope="row">
                <button v-if="days > 1 && row.count && siteDate(row.time) >= earliest(1)" type="button" class="text-link"
                  :aria-label="bucketTime(row.time) + ' 查看当日分钟统计'" @click="choose(1, siteDate(row.time), true)">{{ bucketTime(row.time) }} <ChevronRight :size="13" /></button>
                <button data-row-select v-else-if="hour != null" type="button" class="text-link" :aria-label="'定位 ' + bucketTime(row.time)" @click="pin(row.time)">{{ bucketTime(row.time) }}</button>
                <template v-else>{{ bucketTime(row.time) }}</template>
              </th>
              <td>{{ row.count ? number(row.avg) : '无记录' }}</td><td>{{ number(row.max) }}</td><td>{{ number(row.min) }}</td>
              <td>{{ number(row.count) }}</td><td :class="{ warn: row.backfillCount }">{{ number(row.backfillCount) }}</td>
              <td>{{ stamp(row.maxAt) }}</td><td>{{ stamp(row.minAt) }}</td>
            </tr>
            <tr v-if="!visible.length"><td colspan="8" class="stat-empty">没有符合条件的时段</td></tr>
          </tbody>
        </table>
      </div>
      <footer v-if="pages" class="stat-bar">
        <span>共 {{ records.length }} 个时段</span>
        <button class="action" type="button" :disabled="!page" aria-label="上一页" @click="changePage(-1)"><ChevronLeft :size="14" /></button>
        {{ page + 1 }} / {{ pages }}
        <button class="action" type="button" :disabled="page + 1 >= pages" aria-label="下一页" @click="changePage(1)"><ChevronRight :size="14" /></button>
      </footer>
    </div>
  </section>
</template>

<style scoped>
.history-stats { display: grid; grid-template-columns: minmax(0,1fr); align-content: start; gap: var(--business-section-gap); min-width: 0; font-size: 13px; }
.stat-bar, .stat-context { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 9px 12px; }
.stat-tools { display: flex; align-items: center; flex-wrap: wrap; gap: inherit; min-width: 0; }
header.stat-bar { border-bottom: 1px solid var(--business-rule); }
.stat-bar h2 { margin: 0 auto 0 0; font-size: 16px; overflow-wrap: anywhere; }
small, .stat-context, .metrics span, footer, .missing, thead { color: var(--business-muted); font-weight: 400; }
small, .stat-context { font-size: 12px; }
.stat-context { padding-bottom: 4px; overflow-wrap: anywhere; }
.stat-context span:first-child { margin-right: auto; }
.read-path { display: inline-flex; align-items: center; gap: 5px; }
.read-path svg { flex: none; }
.axis-range { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; margin: 12px; color: var(--business-muted); font-size: 12px; }
.stat-bar label, .action, .text-link, .metrics span { display: inline-flex; gap: 5px; align-items: center; }
.action, input { min-height: 34px; border: 1px solid var(--theme-border); background: var(--theme-row); border-radius: var(--business-control-radius); padding: 0 8px; color: inherit; }
.text-link { padding: 0; border: 0; background: none; color: var(--business-blue); font: inherit; }
.text-link:hover { text-decoration: underline; }
.action:not(:disabled):hover { background: var(--business-hover); }
button:disabled { opacity: .55; cursor: default; }
.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr)); row-gap: 10px; margin: 9px 0; }
.metrics > div { display: grid; gap: 3px; padding: 0 12px; border-inline-start: 1px solid var(--business-rule); }
.metrics > div:first-child { border: 0; }
.metrics i { width: 17px; border-top: 2px solid; }
.metrics i.dashed { border-top-style: dashed; }
.metrics b { font-size: 21px; line-height: 1.2; overflow-wrap: anywhere; }
.stat-plot, .stat-status { position: relative; height: clamp(195px, 30vh, 340px); margin: 0 9px 7px 3px; }
.minute-readout, .pin-controls, .pin-values { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 14px; }
.minute-readout { background: var(--theme-row); border-top: 1px solid var(--business-rule); padding: 6px 12px;
  color: var(--business-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.pin-controls { gap: 8px; font-size: 15px; color: var(--business-blue); }
.pin-values { flex: 1 1 350px; min-width: 0; overflow-wrap: anywhere; }
.pin-values strong { color: var(--theme-text); font-weight: 600; }
.pin-values .warn strong { color: inherit; }
.minute-readout > .action { margin-left: auto; }
.stat-scroll { overflow-x: auto; scrollbar-width: thin; }
table { width: 100%; border-collapse: collapse; white-space: nowrap; }
thead { background: var(--theme-row); }
td, th { padding: 7px 12px; text-align: right; font-weight: 500; border-bottom: 1px solid var(--business-rule); }
th:first-child { text-align: left; }
tbody tr:hover { background: var(--business-hover); }
tbody tr[aria-current=time] { background: color-mix(in srgb, var(--business-blue) 13%, transparent); }
tbody tr[aria-current=time] th { box-shadow: inset 3px 0 var(--business-blue); font-weight: 700; }
@media (min-width: 851px) {
  .history-stats { grid-template-rows: auto 1fr; }
  .stat-table { display: flex; flex-direction: column; }
  .stat-scroll { flex: 1 0 138px; height: 0; scroll-padding-top: 36px; }
  thead { position: sticky; top: 0; z-index: 1; }
}
@media (max-width: 1040px) {
  .pin-values { order: 1; flex-basis: 100%; }
}
.stat-empty { text-align: center; color: var(--business-muted); }
footer { justify-content: flex-end; }
footer span { margin-right: auto; }
.warn { color: var(--theme-warning); }
@media (max-width: 1100px) {
  .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .metrics > div:nth-child(3) { border: 0; }
}
@media (max-width: 600px) {
  .stat-bar, .stat-context { gap: 6px; padding: 8px; }
  .stat-bar h2 { font-size: 15px; flex-basis: 100%; }
  .metrics > div { padding-inline: 8px; }
  .metrics b { font-size: 18px; }
  .metrics small { font-size: 11px; }
  .stat-bar .business-segments button { padding: 0 6px; min-height: 32px; }
  td, th { padding: 9px 8px; }
}
</style>
