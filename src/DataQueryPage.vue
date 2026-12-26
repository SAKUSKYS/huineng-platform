<script setup lang="ts">
import './business-page.css'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ArrowDown, ArrowUp, Download, Search } from 'lucide-vue-next'
import QueryDistribution from './QueryDistribution.vue'
import { downloadReportCsv, HOUR, type Span } from './energy'
import { apiFetch } from './session'
import type { Point } from './model'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { canOpen } from './permissions'
import { siteDateTime } from './energyCalendar'
import { menuVisible } from './menuPreferences'
import { platformRouteRestriction } from './platformAuthorization'
import { isEnergyProject } from './projectProfile'
import { primaryPower } from './stationDefaults'
import type { HistorySample } from './useMonitoringFeed'
import { historyLabel, isAnalog, pointNumber, pointPrecision } from './pointDisplay'
import { historyLimit, normalizeQuerySamples, parseQueryTime, queryBuckets, queryHours, queryLocalTime, queryStatistics,
  historyContinuityStep, queryTime, referenceWindow, samplesIn, switchChanges, type QueryHours } from './dataQuery'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError?: boolean }>()
const query = useMonitorQuery()
const choices = [
  { id: 'samples', name: '数据查询' }, { id: 'extrema', name: '极值查询' }, { id: 'statistics', name: '区间统计' },
  { id: 'comparison', name: '同比/环比' }, { id: 'events', name: '变位分析' },
] as const
type View = (typeof choices)[number]['id']
type Cell = string | number | null
type Result = { point: Point; hours: QueryHours; step: number; window: Span; source: string; samples: HistorySample[] }

const tab = computed<View>(() => choices.find(item => item.id === query.value.get('tab'))?.id ?? 'samples')
const viewName = computed(() => choices.find(item => item.id === tab.value)?.name ?? '')
const currentMinute = Math.floor(Date.now() / 60_000) * 60_000
const minDate = queryLocalTime(currentMinute - historyLimit)
const start = ref(queryLocalTime(currentMinute - 6 * HOUR))
const end = ref(queryLocalTime(currentMinute))
const byDay = computed(() => query.value.get('group') === 'day')
const distribution = computed(() => tab.value === 'statistics' && query.value.get('group') === 'range')
const compareByYear = ref(false)
const selectedId = computed(() => query.value.get('point') ?? primaryPower)
const pending = ref(false)
const error = ref('')
const dirty = ref(false)
const result = shallowRef<Result>()
let request: AbortController | undefined
let initialized = false

const options = computed(() => props.points.filter(point => tab.value === 'events' ? !isAnalog(point) : tab.value === 'samples' || isAnalog(point)))
const point = computed(() => options.value.find(item => item.id === selectedId.value)
  ?? options.value.find(item => item.id === primaryPower) ?? options.value[0])
const directoryNotice = computed(() => {
  if (options.value.length) return ''
  if (props.telemetryError) return '测点目录暂时无法读取。'
  if (!props.timestamp) return '正在读取测点目录…'
  return tab.value === 'events' ? '本站暂无可分析的开关状态测点。' : '本站暂无可查询的测点。'
})
const unit = computed(() => result.value?.point.unit ?? point.value?.unit ?? '')
const unitLabel = computed(() => unit.value ? `（${unit.value}）` : '')
const rawRows = computed(() => result.value ? samplesIn(result.value.samples, result.value.window) : [])
const canVisitHistory = computed(() => canOpen('history') && menuVisible('history') && !platformRouteRestriction('history'))
const newestFirst = ref(true)
const sampleStatus = ref<'all'|'valid'|'missing'>('all')
const selectedBand = ref<number>()
const hoverBand = ref<number>()
const sampleTable = ref<HTMLElement>()
const bands = computed(() => {
  const r=result.value
  if (!r || tab.value!=='samples') return []
  const elapsed = r.window.end - r.window.start
  const minutes = Math.ceil(elapsed / 60_000)
  const size = ([1,5,10,15,30,60,120,180,360,720].find(n=>minutes<=24*n) ?? 720)*60_000
  return Array.from({length:Math.ceil(elapsed/size)},(_,i)=>{
    const start=r.window.start+i*size
    const end=Math.min(r.window.end,start+size)
    const stat=queryStatistics(r.samples,{ start,end },r.step)
    const label = (at:number) => siteDateTime(at).slice(elapsed>24*HOUR ? 5 : 11)
    return {start,end,...stat,label:label(start)+' – '+label(end)}
  })
})
const selected = computed(() => selectedBand.value===undefined ? undefined : bands.value[selectedBand.value])
const preview = computed(() => hoverBand.value===undefined ? selected.value : bands.value[hoverBand.value])
const picked = computed(() => {
  const band=selected.value
  const rows=band ? samplesIn(rawRows.value,band) : rawRows.value
  const filtered = sampleStatus.value==='all' ? rows : rows.filter(row=>sampleStatus.value==='missing' ? row.value===null : row.value!==null)
  return newestFirst.value ? [...filtered].reverse() : filtered
})
function filterSegment(i?:number) {
  selectedBand.value = i===selectedBand.value ? undefined : i
  sampleStatus.value = 'all'
}
watch([tab,result],()=>{selectedBand.value=undefined;hoverBand.value=undefined;sampleStatus.value='all'})
watch([selectedBand,sampleStatus,newestFirst],()=>{sampleTable.value?.scrollTo({top:0})})
const periodStats = computed(() => result.value ? queryStatistics(result.value.samples, result.value.window, result.value.step) : undefined)
const sourceLabel = computed(() => result.value?.source ? historyLabel(result.value.source) : '历史来源未标注')
const compareName = computed(() => compareByYear.value ? '去年同期' : '前一等长区间')
const baseWindow = computed(() => result.value ? referenceWindow(result.value.window, compareByYear.value) : undefined)
const reference = computed(() => {
  const latest = result.value
  const window = baseWindow.value
  if (!latest || !window) return
  const first = latest.samples[0]?.time
  const last = latest.samples.at(-1)?.time
  if (first === undefined || last === undefined || first > window.start + 60_000 || last < window.end) return
  return queryStatistics(latest.samples, window, latest.step)
})
const comparisonNotice = computed(() => {
  if (!result.value || tab.value !== 'comparison') return ''
  if (!reference.value) return `${compareName.value}未被当前历史数据覆盖，暂无基期。`
  if (!reference.value.valid) return `${compareName.value}没有有效样本，暂无基期。`
  if (!periodStats.value?.valid) return '本期没有有效样本，无法计算变化。'
  return ''
})
const events = computed(() => result.value ? switchChanges(result.value.samples, result.value.window, result.value.step) : [])
const columns = computed(() => {
  if (tab.value === 'extrema') return ['指标', '数值' + unitLabel.value, '发生时刻（北京时间）']
  if (tab.value === 'statistics') return ['起始时刻（北京时间）', '截止时刻（北京时间）', '有效样本', '缺测样本', '样本均值' + unitLabel.value,
    '最大值' + unitLabel.value, '最小值' + unitLabel.value, '连续覆盖']
  if (tab.value === 'comparison') return ['指标' + unitLabel.value, '本期', '基期', '变化量', '变化率']
  if (tab.value === 'events') return ['检出时刻（北京时间）', '原状态', '新状态']
  return ['采样时刻（北京时间）', '数值' + unitLabel.value, '样本状态', ...(rawRows.value.some(s => s.backfilled) ? ['补传接收时间（北京）'] : [])]
})
const rows = computed<Cell[][]>(() => {
  const latest = result.value
  const stats = periodStats.value
  if (!latest || !stats) return []
  if (tab.value === 'extrema') return [['最大值', stats.max?.value ?? null, stats.max ? queryTime(stats.max.time) : null],
    ['最小值', stats.min?.value ?? null, stats.min ? queryTime(stats.min.time) : null]]
  if (tab.value === 'statistics') return queryBuckets(latest.samples, latest.window, latest.step, byDay.value).map(bucket => [
    queryTime(bucket.start), queryTime(bucket.end), bucket.valid, bucket.missing, bucket.average, bucket.max?.value ?? null, bucket.min?.value ?? null,
    bucket.valid || bucket.missing ? percentage(bucket.coverage) : null,
  ])
  if (tab.value === 'comparison') {
    const base = reference.value
    const metrics = [{ label: '样本均值', value: stats.average, previous: base?.average },
      { label: '最大值', value: stats.max?.value, previous: base?.max?.value }, { label: '最小值', value: stats.min?.value, previous: base?.min?.value }]
    return metrics.map(({ label, value, previous }) => {
      const delta = value != null && previous != null ? value - previous : null
      return [label, value ?? null, previous ?? null, delta, delta === null ? null : previous === 0 ? '基数为 0' : percentage(delta / Math.abs(previous!))]
    })
  }
  if (tab.value === 'events') return events.value.map(event => [queryTime(event.time), switchLabel(event.before), switchLabel(event.after)])
  const showReceipt = rawRows.value.some(s => s.backfilled)
  return picked.value.map(row => [queryTime(row.time), isAnalog(latest.point) ? row.value : switchLabel(row.value),
    (row.value === null ? '缺测' : '有效') + (row.backfilled ? ' · 离线补传' : ''),
    ...(showReceipt ? [row.receivedAt != null ? queryTime(row.receivedAt) : null] : [])])
})
const canExport = computed(() => Boolean(result.value && rows.value.length && (tab.value !== 'events' || events.value.length)))
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const asPercent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 })

function percentage(value: number) { return asPercent.format(value) }
function cellText(value: Cell, index = 0) {
  if (typeof value !== 'number') return value ?? '—'
  const id = result.value?.point.id
  if (id && pointPrecision(id) === 3 && (tab.value !== 'statistics' || index >= 4)) return pointNumber(id, value)
  return number.format(value)
}
function switchLabel(value: number | null) { return value === 1 ? '合位' : value === 0 ? '分位' : value === null ? null : `状态 ${value}` }

function reset() {
  request?.abort()
  request = undefined
  pending.value = false
  result.value = undefined
  error.value = ''
}

function setRelative(hours: number) {
  const now = Math.floor(Date.now() / 60_000) * 60_000
  start.value = queryLocalTime(now - hours * HOUR)
  end.value = queryLocalTime(now)
}

async function runQuery() {
  reset()
  const selected = point.value
  if (!selected) return
  dirty.value = false
  const from = parseQueryTime(start.value)
  const to = parseQueryTime(end.value)
  const now = Date.now()
  if (from === null || to === null || from >= to || to > now || from < now - historyLimit - 60_000) {
    error.value = '请选择最近 7 天内的有效北京时间，结束时刻须晚于起始时刻。'
    return
  }
  const window = { start: from, end: to }
  const hours = queryHours(window, now, tab.value === 'comparison' && !compareByYear.value)
  const controller = new AbortController()
  request = controller
  pending.value = true
  const params = new URLSearchParams({ point: selected.id, hours: String(hours) })
  if (isEnergyProject || (hours!==1 && hours!==168 && /^(pv\d+|ess1)\./.test(selected.id))) params.set('resolution', '5m')
  try {
    const response = await apiFetch('/api/history?' + params, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8500)]) })
    if (!response.ok) throw new Error(response.status === 403 ? '当前账号或站点没有历史数据访问权限。' : '历史数据暂时无法读取，请重试。')
    const payload = await response.json() as { point: string; unit: string; source?: string; samples?: unknown; stepMs?: number; transport?: string }
    if (controller.signal.aborted) return
    if (payload.point !== selected.id || payload.unit !== selected.unit || !Array.isArray(payload.samples)) throw new Error('站点历史数据格式不一致，请重试。')
    result.value = { point: selected, hours, step: historyContinuityStep(hours,payload), window, source: payload.source ?? '',
      samples: normalizeQuerySamples(payload.samples) }
  } catch (cause) {
    if (!controller.signal.aborted) error.value = cause instanceof Error && cause.name === 'Error' ? cause.message : '历史数据暂时无法读取，请重试。'
  } finally {
    if (request === controller) { request = undefined; pending.value = false }
  }
}

function setTab(value: View) { updateRouteQuery({ tab: value }, { replace: false }) }

function exportCurrent() {
  if (!canExport.value || !result.value) return
  const { point: exportedPoint, window } = result.value
  const filters = ['测点', '数据来源', '查询起始（北京时间）', '查询截止（北京时间）']
  const metadata = [`${exportedPoint.device} · ${exportedPoint.name} · ${exportedPoint.id}`, sourceLabel.value, queryTime(window.start), queryTime(window.end)]
  if(tab.value==='samples') {
    const range=selected.value ?? window
    filters.push('筛选起始（北京）','筛选截止（北京）','样本筛选')
    metadata.push(queryTime(range.start),queryTime(range.end),({all:'全部',valid:'有效',missing:'缺测'})[sampleStatus.value])
  }
  const compare = tab.value === 'comparison' && baseWindow.value
  const compareHeaders = compare ? ['基期起始（北京时间）', '基期截止（北京时间）', '基期状态'] : []
  const compareFields = compare ? [queryTime(compare.start), queryTime(compare.end), comparisonNotice.value || '有样本'] : []
  const reportName = tab.value === 'comparison' ? '同比环比' : viewName.value
  downloadReportCsv([[...filters, ...compareHeaders, ...columns.value], ...rows.value.map(row => [...metadata, ...compareFields, ...row])],
    `${reportName}-${exportedPoint.id}-${queryLocalTime(window.start).slice(0, 10)}.csv`)
}

watch([() => point.value?.id, () => point.value?.unit, start, end], () => {
  reset()
  if (initialized) dirty.value = true
})
watch(() => point.value?.id, id => {
  if (!id || initialized) return
  initialized = true
  void runQuery()
}, { immediate: true })
watch([tab, compareByYear, result], ([view, year, existing]) => {
  if (existing && view === 'comparison' && !year && queryHours(existing.window, Date.now(), true) > existing.hours) void runQuery()
})
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <main class="business-page data-query-page" aria-labelledby="data-query-title">
    <header class="query-page-head"><h1 id="data-query-title">数据查询</h1><span>本站历史 · 北京时间</span></header>

    <section class="business-surface query-controls" aria-label="查询条件">
      <nav class="business-segments query-views" aria-label="查询类型">
        <button v-for="item in choices" :key="item.id" type="button" :aria-pressed="tab === item.id" @click="setTab(item.id)">{{ item.name }}</button>
      </nav>
      <form class="query-form" @submit.prevent="runQuery">
        <label class="query-point">测点<select :value="point?.id ?? ''" :disabled="!options.length" @change="updateRouteQuery({ point: ($event.target as HTMLSelectElement).value })">
          <option v-if="!point" value="">无可用测点</option><option v-for="item in options" :key="item.id" :value="item.id">{{ item.device }} · {{ item.name }}（{{ item.id }}）</option>
        </select></label>
        <label>起始时间<input v-model="start" type="datetime-local" :min="minDate" required /></label>
        <label>结束时间<input v-model="end" type="datetime-local" :min="minDate" required /></label>
        <button type="submit" class="button primary" :disabled="pending || !point"><Search :size="15" aria-hidden="true" />{{ pending ? '查询中' : '查询' }}</button>
      </form>
      <div class="query-quick">
        <div class="business-segments" role="group" aria-label="快捷时段">
          <button type="button" @click="setRelative(1)">近 1 小时</button><button type="button" @click="setRelative(6)">近 6 小时</button>
          <button type="button" @click="setRelative(24)">近 24 小时</button><button type="button" @click="setRelative(168)">近 7 天</button>
        </div>
        <div v-if="tab === 'statistics'" class="business-segments" role="group" aria-label="统计分组">
          <button type="button" :aria-pressed="!byDay && !distribution" @click="updateRouteQuery({ group: null })">按小时</button>
          <button type="button" :aria-pressed="byDay" @click="updateRouteQuery({ group: 'day' })">按日</button>
          <button type="button" :aria-pressed="distribution" @click="updateRouteQuery({ group: 'range' })">按数值区间</button>
        </div>
        <div v-if="tab === 'comparison'" class="business-segments" role="group" aria-label="对比方式">
          <button type="button" :aria-pressed="!compareByYear" @click="compareByYear = false">环比</button><button type="button" :aria-pressed="compareByYear" @click="compareByYear = true">同比</button>
        </div>
      </div>
    </section>

    <p v-if="error" class="business-surface query-message query-error" role="alert">{{ error }}</p>
    <p v-else-if="directoryNotice" class="business-surface query-message" role="status">{{ directoryNotice }}</p>
    <p v-else-if="pending" class="business-surface query-message" role="status">正在读取历史数据…</p>
    <section v-else-if="result" class="business-surface query-result" aria-labelledby="data-query-result">
      <header class="query-result-head">
        <div><h2 id="data-query-result" :aria-label="viewName">{{ result.point.device }} · <a v-if="canVisitHistory" class="detail-link" :href="routeHref('history', { point: result.point.id, hours: result.hours })"
            title="查看测点历史趋势">{{ result.point.name }}</a><span v-else>{{ result.point.name }}</span></h2>
          <p>{{ sourceLabel }} · {{ queryTime(result.window.start) }} – {{ queryTime(result.window.end) }}</p>
        </div>
        <button v-if="!distribution" type="button" class="button outline" :disabled="!canExport" @click="exportCurrent"><Download :size="15" aria-hidden="true" />导出 CSV</button>
      </header>
      <div v-if="periodStats && bands.length" class="coverage-view">
        <div class="coverage-summary">
          <div class="business-segments" aria-label="样本筛选">
            <button type="button" :aria-pressed="sampleStatus==='all'" @click="sampleStatus='all'">全部 {{ (selected ?? periodStats).valid + (selected ?? periodStats).missing }}</button>
            <button type="button" :aria-pressed="sampleStatus==='valid'" @click="sampleStatus='valid'">有效 {{ (selected ?? periodStats).valid }}</button>
            <button type="button" :aria-pressed="sampleStatus==='missing'" @click="sampleStatus='missing'">缺测 {{ (selected ?? periodStats).missing }}</button>
          </div>
          <b>{{ selected?.label ?? '全时段' }}</b>
          <button v-if="selected" type="button" class="all-time" @click="filterSegment()">全部时段</button>
          <span v-if="preview && preview!==selected">{{ preview.label }}</span>
          <span>连续覆盖 <b>{{ percentage((preview ?? periodStats).coverage) }}</b></span>
          <span v-if="isAnalog(result.point)">均值 <b>{{ cellText((preview ?? periodStats).average) }}</b> {{ unit }}</span>
        </div>
        <div class="coverage-timeline" aria-label="分段连续覆盖率" @mouseleave="hoverBand=undefined">
          <button v-for="(band,i) in bands" :key="band.start" type="button" :aria-pressed="selectedBand===i"
            :aria-label="band.label+' 连续覆盖 '+percentage(band.coverage)" :title="band.label+' · 有效 '+band.valid+' · 缺测 '+band.missing"
            @mouseenter="hoverBand=i" @focus="hoverBand=i" @blur="hoverBand=undefined" @click="filterSegment(i)">
            <span><i :class="{partial:band.coverage<.98}" :style="{height:100*band.coverage+'%'}" /></span>
            <time v-if="!(i % Math.ceil(bands.length / 6))">{{ siteDateTime(band.start).slice(5) }}</time>
          </button>
        </div>
      </div>
      <div v-else-if="periodStats" class="query-result-notes">
        <span>有效样本 <strong>{{ periodStats.valid }}</strong></span><span>缺测样本 <strong>{{ periodStats.missing }}</strong></span>
        <span>连续覆盖 <strong>{{ periodStats.valid || periodStats.missing ? percentage(periodStats.coverage) : '—' }}</strong></span>
      </div>
      <p v-if="!periodStats?.valid && tab !== 'events'" class="query-message" role="status">{{ rawRows.length ? '所选时段的样本全部缺测。' : '所选时段没有历史样本。' }}</p>
      <p v-if="tab === 'comparison' && baseWindow" class="query-message" role="status">
        {{ compareName }} {{ queryTime(baseWindow.start) }} 至 {{ queryTime(baseWindow.end) }}<br v-if="comparisonNotice" />{{ comparisonNotice }}
      </p>
      <p v-if="tab === 'events'" class="query-message" role="status">
        {{ events.length ? `检出 ${events.length} 次变位，时刻为首次读到新状态的采样时刻。` : '所选时段未检出连续样本中的开关变位。' }}
      </p>
      <QueryDistribution v-if="distribution && periodStats" :point="result.point" :window="result.window" :samples="result.samples"
        :step="result.step" :source="sourceLabel" :stats="periodStats" />
      <p v-else-if="tab==='samples' && !rows.length && periodStats?.valid" class="query-message">所选时段无匹配样本</p>
      <div v-else-if="rows.length" ref="sampleTable" class="query-table-wrap" role="region" tabindex="0" :aria-label="viewName + '结果表'">
        <table class="query-table"><thead><tr><th v-for="(column,i) in columns" :key="column" scope="col" :aria-sort="!i && tab==='samples' ? newestFirst ? 'descending' : 'ascending' : undefined">
          <button v-if="!i && tab==='samples'" type="button" class="sample-order" @click="newestFirst=!newestFirst">
            {{ column }} <component :is="newestFirst ? ArrowDown : ArrowUp" :size="14" aria-hidden="true"/>
          </button>
          <template v-else>{{ column }}</template>
        </th></tr></thead>
          <tbody><tr v-for="(row, index) in rows" :key="index"><th scope="row">{{ cellText(row[0]) }}</th>
            <td v-for="(cell, cellIndex) in row.slice(1)" :key="cellIndex" :class="{missing:tab==='samples' && cell==='缺测'}">
              <a v-if="tab==='extrema' && cellIndex===1 && cell && canVisitHistory" class="detail-link" :href="routeHref('history',{point:result.point.id,hours:result.hours,at:(index===0 ? periodStats?.max : periodStats?.min)?.time})">{{ cell }}</a>
              <template v-else>{{ cellText(cell, cellIndex + 1) }}</template>
            </td></tr></tbody>
        </table>
      </div>
    </section>
    <p v-else-if="dirty" class="business-surface query-message" role="status">筛选条件已更新，请查询。</p>
  </main>
</template>

<style scoped>
.data-query-page { min-width: 0; min-height: 0; overflow: auto; display: grid; grid-template-columns: minmax(0,1fr); align-content: start; gap: var(--business-section-gap); color: var(--theme-text); background: var(--theme-bg); }
.query-page-head, .query-form, .query-quick, .query-result-head, .query-result-notes { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.query-page-head { justify-content: space-between; }
.query-page-head > span, .query-note, .query-result-head p, .query-result-notes { color: var(--theme-text-muted); font-size: 12px; }
.query-controls { display: grid; grid-template-columns: minmax(0, 1fr); align-items: start; gap: 8px; padding: 8px 12px; }
.query-views { justify-self: start; overflow: auto; }
.query-form > label { display: flex; align-items: center; gap: 5px; color: var(--theme-text-muted); white-space: nowrap; }
.query-form select, .query-form input { min-width: 0; min-height: 34px; padding: 4px 7px; color: var(--theme-text); background: var(--theme-row);
  border: 1px solid var(--theme-input-border); border-radius: var(--shape-component-radius, 0); }
.query-point select { width: clamp(152px, 24vw, 285px); }
.query-form :is(.button, input) { min-height: 34px; }
.query-result { min-width: 0; }
.query-result-head { justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid var(--business-rule); }
.query-result-head h2 { margin: 0; font-size: 15px; font-weight: 680; }
.query-result-head p { margin: 4px 0 0; }
.query-result-notes { padding: 6px 12px; border-bottom: 1px solid var(--business-rule); }
.query-result-notes strong { color: var(--theme-text); }
.query-message { margin: 0; padding: 10px 12px; font-size: 13px; color: var(--theme-text-muted); }
.query-error { color: var(--theme-danger); }
.coverage-view{padding:9px 12px 4px}
.coverage-summary{display:flex;align-items:center;gap:6px 16px;flex-wrap:wrap;color:var(--theme-text-muted);font-size:13px}
.coverage-summary b{color:var(--theme-text)}
.coverage-summary .all-time{border:0;background:none;color:var(--theme-link);padding:3px}
.coverage-summary>span:first-of-type{margin-left:auto}
.coverage-timeline{display:flex;gap:3px;padding:9px 0 25px;overflow:hidden}
.coverage-timeline button{position:relative;flex:1 1 0;min-width:0;padding:0;border:0;color:var(--theme-text-muted);background:none}
.coverage-timeline button>span{height:36px;background:var(--theme-row);display:flex;align-items:flex-end;border-bottom:2px solid var(--theme-input-border)}
.coverage-timeline button>span i{width:100%;background:var(--theme-chart-primary);opacity:.84}
.coverage-timeline button>span i.partial{background:var(--theme-warning)}
.coverage-timeline button:is([aria-pressed=true],:hover)>span{outline:2px solid var(--theme-focus);outline-offset:-2px}
.coverage-timeline time{position:absolute;top:calc(100% + 4px);left:0;font:12px var(--mono);white-space:nowrap}
.sample-order{display:inline-flex;align-items:center;gap:4px;padding:0;border:0;font:inherit;color:inherit;background:none}
.sample-order:hover{color:var(--theme-link)}
.query-table td.missing{color:var(--theme-text-muted)}
@media(max-width:800px){.coverage-timeline button:nth-child(n+2) time{display:none}.coverage-timeline time{font-size:11px}}
.query-table-wrap { min-width: 0; max-height: 490px; overflow: auto; }
.query-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.query-table :is(th, td) { padding: 8px 12px; text-align: start; white-space: nowrap; border-bottom: 1px solid var(--business-rule); }
.query-table thead { position: sticky; top: 0; z-index: 1; background: var(--theme-row); }
.query-table thead th { color: var(--theme-text-muted); font-size: 12px; }
.query-table tbody tr:last-child > * { border-bottom: 0; }
@media (max-width: 680px) {
  .query-controls, .query-result-head, .query-message, .query-table :is(th, td) { padding-inline: 8px; }
  .query-form > label { max-width: 100%; }
  .query-note { flex-basis: 100%; }
}
@media (max-width: 480px) {
  .query-views { width: 100%; flex-wrap: wrap; }
  .query-views button { flex: 1 0 28%; }
  .query-form { display: grid; grid-template-columns: minmax(0, 1fr); }
  .query-form > label { display: grid; grid-template-columns: 4em minmax(0, 1fr); gap: 8px; }
  .query-form :is(input, select), .query-form :deep(button.select-enhancer-trigger) { width: 100%; min-height: 38px; }
  .query-form .button { min-height: 40px; }
  .query-quick .business-segments { flex-wrap: wrap; width: 100%; }
  .query-quick .business-segments button { flex: 1; padding-inline: 4px; }
}
</style>
