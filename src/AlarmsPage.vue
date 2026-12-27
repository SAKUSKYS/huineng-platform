<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import './business-page.css'
import './alarm-analysis.css'
import { computed, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Download, RefreshCw, Search } from 'lucide-vue-next'
import OpsQueue from './OpsQueue.vue'
import { alarmGroups, opsSearch } from './operationsQueue'
import { downloadReportCsv } from './energy'
import AlarmDisposition from './AlarmDisposition.vue'
import AlarmReviewPane from './AlarmReviewPane.vue'
import AlarmArchive from './AlarmArchive.vue'
import { defineAsyncPage } from './asyncPage'
import { allows, canOpen } from './permissions'
import AlarmStatistics from './AlarmStatistics.vue'
import { alarmDuration, alarmType, alarmTypeNames } from './alarmAnalysis'
import { alarmLevelNames as levels, alarmState, alarmStateLabel } from './alarmLevels'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import { followLink, returnToRoute, routeHref, updateRouteQuery } from './navigation'
import { opsFilter, useOpsDetailRoute } from './useOperations'
import type { Point } from './model'
import { clockTime, stamp, useAlarmFeed, type AlarmEvent } from './useMonitoringFeed'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; screen?: boolean }>()
const { query, detailHref, openDetail, closeDetail } = useOpsDetailRoute('alarms', 'alarm', 'makeOrder')
const { data, pending, error, updatedAt, refresh, invalidate } = useAlarmFeed()
const events = computed(() => data.value?.events ?? [])
const pointsById = computed(() => new Map(props.points.map(point => [point.id, point])))
const ranges = [
  { value: 'today', label: '今日' },
  { value: '24h', label: '近 24 小时' },
  { value: '7d', label: '近 7 天' },
]
const FeederReview = defineAsyncPage(() => import('./FeederReview.vue'))
const hasFeeders = computed(() => props.points.some(p => /^(?:in1\.(?:u|s)|out[1-4]\.(?:vab|s)|hv-pt\.(?:uab|s)|hv-(?:in|t1|spare)\.s)$/.test(p.id)))
const tabs = [{ id: 'records', label: '告警记录' }, { id: 'statistics', label: '告警统计' },
  { id: 'replay', label: '事故追忆' }, { id: 'captures', label: '留档查询' }, { id: 'faults', label: '故障分析' },
  { id: 'feeders', label: '供电分析' }] as const
type View = (typeof tabs)[number]['id']
const views = computed(() => tabs.filter(tab => {
  if (tab.id !== 'captures' && tab.id !== 'feeders') return true
  return allows('alarms.view') && allows('analysis.view') && canOpen('history') &&
    (tab.id !== 'feeders' || hasFeeders.value)
}))
const analysisEnabled = import.meta.env.VITE_RADIATION_HOTFIX !== '1'
const view = computed<View>(() => analysisEnabled ? views.value.find(item => item.id === query.value.get('view'))?.id ?? 'records' : 'records')
const caseId = computed(() => query.value.get('case') ?? '')
const makeOrder = computed(() => query.value.get('makeOrder') === '1')
const search = opsFilter(query, 'q')
const page = ref(1)
const pageSize = 12
const device = opsFilter(query, 'device')
const status = opsFilter(query, 'status', ['active', 'recovered', 'manual'])
const acknowledgment = opsFilter(query, 'ack', ['acknowledged', 'unacknowledged'])
const level = opsFilter(query, 'level', Object.keys(levels))
const type = opsFilter(query, 'type', Object.keys(alarmTypeNames))
const range = opsFilter(query, 'range', ranges.map(item => item.value))
const pointId = computed(() => query.value.get('point') ?? '')
const selectedAlarm = computed(() => query.value.get('alarm') ?? '')

const devices = computed(() => [...new Set([
  ...props.points.map(point => point.device), ...events.value.map(event => event.device), device.value,
].filter(Boolean))].sort((left, right) => left.localeCompare(right, 'zh-CN')))
const pointName = (event: AlarmEvent) => event.pointId ? pointsById.value.get(event.pointId)?.name ?? event.pointId : '站级事件'
const observedAt = computed(() => updatedAt.value ?? Date.now())
const customRange = computed(() => {
  const from = Number(query.value.get('from'))
  const to = Number(query.value.get('to'))
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from > 0 && to > from && to < 8.64e15 ? { from, to } : undefined
})
const lower = computed(() => {
  if (customRange.value) return customRange.value.from
  const now = observedAt.value
  if (range.value === 'today') return siteDayStart(siteDate(now)) ?? undefined
  if (range.value === '24h') return now - DAY
  if (range.value === '7d') return now - 7 * DAY
})
const upper = computed(() => customRange.value ? Math.min(customRange.value.to - 1, observedAt.value) : observedAt.value)

const matching = computed(() => {
  const matches = opsSearch(search.value)
  return events.value.filter(event => {
    if (device.value && event.device !== device.value) return false
    if (level.value && String(event.level) !== level.value) return false
    if (type.value && alarmType(event) !== type.value) return false
    if (pointId.value && event.pointId !== pointId.value) return false
    if (lower.value !== undefined && event.start < lower.value) return false
    if (customRange.value && event.start > upper.value) return false
    if (status.value && status.value !== alarmState(event)) return false
    if (acknowledgment.value === 'acknowledged' && event.acknowledgedAt == null) return false
    if (acknowledgment.value === 'unacknowledged' && event.acknowledgedAt != null) return false
    return matches(event.id, event.device, event.pointId, event.message, pointName(event), levels[event.level],
      alarmTypeNames[alarmType(event)], alarmStateLabel(event),
      event.acknowledgedAt == null ? '未确认' : '已确认')
  })
})
const queue = opsFilter(query, 'queue', ['unconfirmed','active','urgent','repeated'])
const repeats = computed(() => alarmGroups(matching.value))
const focus = ref('')
const queues = computed(() => [
  { key:'', label:'全部', rows:matching.value },
  { key:'unconfirmed', label:'待确认', rows:matching.value.filter(e => e.acknowledgedAt == null) },
  { key:'active', label:'未恢复', warning:true, rows:matching.value.filter(e => e.end === null) },
  { key:'urgent', label:'紧急未恢复', warning:true, rows:matching.value.filter(e => e.level === 3 && e.end === null) },
  { key:'repeated', label:'重复告警组', rows:repeats.value.flatMap(g => g.items) },
])
const summary = computed(() => queues.value.map(q => ({ ...q, count:q.key === 'repeated' ? repeats.value.length : q.rows.length })))
const currentGroup = computed(() => focus.value && repeats.value.find(g => g.items.some(e => e.id === focus.value)))
const filtered = computed(() => {
  if (view.value !== 'records') return matching.value
  if (queue.value === 'repeated' && currentGroup.value) return currentGroup.value.items
  return queues.value.find(q => q.key === queue.value)?.rows ?? matching.value
})
const hasFilters = computed(() => Boolean(queue.value || device.value || status.value || acknowledgment.value || level.value || type.value || range.value || customRange.value || pointId.value || search.value.trim()))
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const rows = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize))
watch([device, status, acknowledgment, level, type, range, pointId, search, customRange, queue], () => { page.value = 1; focus.value = '' })
watch(focus, () => { page.value = 1 })
watch(pageCount, count => { page.value = Math.min(page.value, count) })

function reset() {
  updateRouteQuery({ queue:null, device: null, status: null, ack: null, level: null, type: null, range: null, from: null, to: null, point: null, q: null })
}

function download() {
  const time = (value: number | undefined | null) => value == null ? '' : siteDateTime(value,true)
  downloadReportCsv([
    ['记录编号','来源','设备','测点','测点编号','告警类型','级别','告警内容','发生时间（北京时间）','结束状态','结束时间','确认时间','持续秒','快照时间'],
    ...filtered.value.map(e => [e.id,data.value?.source ?? '', e.device,pointName(e),e.pointId,
      alarmTypeNames[alarmType(e)],levels[e.level],e.message,time(e.start),alarmStateLabel(e),time(e.end),time(e.acknowledgedAt),
      Math.max(0,((e.end ?? observedAt.value)-e.start)/1000),time(observedAt.value)]),
  ], '告警记录-' + siteDate(observedAt.value) + '.csv')
}

function viewHref(next: View, changes: Record<string, string | number | null | undefined> = {}) {
  const params = new URLSearchParams(query.value)
  params.delete('alarm')
  params.delete('makeOrder')
  if (next !== 'records') params.delete('queue')
  if (next === 'records') params.delete('view')
  else params.set('view', next)
  if (next === 'records' || next === 'statistics') params.delete('case')
  for (const [key, value] of Object.entries(changes)) {
    if (value == null) params.delete(key)
    else params.set(key, String(value))
  }
  return routeHref('alarms', params)
}

const drillHref = (selection: Record<string, string | number | null | undefined>) => viewHref('records',
  selection.from == null ? selection : { ...selection, range: null })
const reviewHref = (id: string) => viewHref(view.value === 'faults' ? 'faults' : 'replay', { case: id })
const orderDetailHref = (id: string, create = false) => detailHref(create ? { alarm: id, makeOrder: '1' } : { alarm: id })
const handleDisposition = (event: MouseEvent, id: string, create = false) => openDetail(event, create ? { alarm: id, makeOrder: '1' } : { alarm: id })
const pickCase = (id: string) => updateRouteQuery({ case: id }, { replace: false })
const pickRange = (value: string) => updateRouteQuery({ range: value || null, from: null, to: null })

function closeAlarmDetail() {
  const source = window.history.state?.huinengReturnTo
  if (typeof source === 'string' && source.startsWith('#/')) returnToRoute(source)
  else closeDetail()
}
</script>

<template>
  <main class="business-page ops-list-page alarms-view" aria-labelledby="alarms-title">
    <header class="alarms-heading">
      <h1 id="alarms-title">告警中心</h1>
      <div v-if="view !== 'feeders'" class="alarm-heading-actions">
        <span v-if="data?.source === 'simulation'" class="alarms-sync">网关告警</span>
        <span class="alarms-sync" :class="{ failed: error }" aria-live="polite">
          {{ error ? (data ? '刷新失败 · 保留上次记录' : '同步失败') : updatedAt ? `更新于 ${clockTime(updatedAt)}` : '等待同步' }}
        </span>
        <button v-if="view === 'records'" class="ops-button" type="button" :disabled="!filtered.length" @click="download"><Download :size="15" />导出 CSV</button>
      </div>
    </header>

    <nav v-if="analysisEnabled" class="alarm-analysis-tabs" aria-label="告警中心视图">
      <a v-for="item in views" :key="item.id" :href="viewHref(item.id)" :aria-current="view === item.id ? 'page' : undefined"
        @click="followLink($event, viewHref(item.id))">{{ item.label }}</a>
    </nav>

    <section v-if="view === 'records' || view === 'statistics'" class="business-surface alarms-panel" :aria-label="view === 'records' ? '告警记录' : '告警统计筛选'">
      <div class="alarm-filters" aria-label="告警筛选">
        <label class="alarm-search">
          <Search :size="16" />
          <input v-model="search" type="search" placeholder="设备、测点、编号或内容，空格组合" aria-label="搜索告警">
        </label>
        <select v-model="device" aria-label="设备筛选">
          <option value="">全部设备</option>
          <option v-for="name in devices" :key="name" :value="name">{{ name }}</option>
        </select>
        <select v-model="status" aria-label="状态筛选">
          <option value="">全部状态</option>
          <option value="active">未恢复</option>
          <option value="recovered">已恢复</option>
          <option value="manual">人工结束</option>
        </select>
        <select v-model="acknowledgment" aria-label="确认筛选">
          <option value="">全部确认状态</option>
          <option value="unacknowledged">未确认</option>
          <option value="acknowledged">已确认</option>
        </select>
        <select v-model="level" aria-label="级别筛选">
          <option value="">全部级别</option>
          <option v-for="(label, key) in levels" :key="key" :value="String(key)">{{ label }}</option>
        </select>
        <select v-if="analysisEnabled" v-model="type" aria-label="类型筛选">
          <option value="">全部类型</option>
          <option v-for="(label, key) in alarmTypeNames" :key="key" :value="key">{{ label }}</option>
        </select>
        <select :value="customRange ? 'custom' : range" aria-label="时间范围" @change="pickRange(($event.target as HTMLSelectElement).value)">
          <option value="">全部时间</option>
          <option v-for="item in ranges" :key="item.value" :value="item.value">{{ item.label }}</option>
          <option v-if="customRange" value="custom" disabled>所选时间段</option>
        </select>
        <span v-if="customRange" class="alarm-point-filter">{{ stamp(customRange.from) }} 至 {{ stamp(customRange.to) }}</span>
        <span v-if="pointId" class="alarm-point-filter">测点 {{ pointId }}</span>
        <button class="alarm-button" type="button" :disabled="!hasFilters" @click="reset">清除筛选</button>
        <button type="button" class="alarm-button alarm-refresh" :disabled="pending" @click="refresh"><RefreshCw :size="14" />刷新</button>
      </div>
      <template v-if="view === 'records'">
      <OpsQueue v-if="data" title="告警处置筛选" :items="summary" :active="queue" @select="queue = $event" />
      <div v-if="queue === 'repeated' && repeats.length" class="repeat-list" aria-label="同设备同测点同类型的重复告警">
        <button v-for="group in repeats" :key="group.latest.id" type="button" class="business-option"
          :aria-pressed="!!currentGroup && currentGroup === group" @click="focus = currentGroup === group ? '' : group.latest.id">
          <strong>{{ group.items.length }} 次</strong>
          <span>{{ group.latest.device }} · {{ pointName(group.latest) }} · {{ alarmType(group.latest) === 'other' ? group.latest.message : alarmTypeNames[alarmType(group.latest)] }}</span>
          <span>未恢复 {{ group.active }}　待确认 {{ group.unconfirmed }}</span>
          <span>{{ stamp(group.first.start) }} – {{ stamp(group.latest.start) }}</span>
        </button>
      </div>
      <div v-if="rows.length" class="alarm-table-scroll" tabindex="0" role="region" aria-label="告警记录表格">
        <table class="alarm-table">
          <thead>
            <tr><th scope="col">级别</th><th scope="col">设备 / 测点</th><th scope="col">告警内容</th><th scope="col">发生时间</th><th scope="col">结束时间</th><th scope="col">状态 / 持续</th><th scope="col">人工确认</th><th scope="col">操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="event in rows" :key="event.id" :data-alarm-id="event.id" :data-alarm-level="event.level" :data-alarm-status="alarmState(event)">
              <td><span class="alarm-level-tag" :data-alarm-level="event.level"><SearchHit :text="levels[event.level]" :query="search" /></span></td>
              <td><strong class="alarm-device"><SearchHit :text="event.device" :query="search" /></strong><span class="alarm-measure"><SearchHit :text="pointName(event)" :query="search" /><template v-if="event.pointId && pointName(event) !== event.pointId"> · <code><SearchHit :text="event.pointId" :query="search" /></code></template></span></td>
              <td><a class="detail-link" data-quiet :href="detailHref({ alarm: event.id })" @click="openDetail($event, { alarm: event.id })"><SearchHit :text="event.message" :query="search" /></a></td>
              <td class="alarm-time"><time :datetime="new Date(event.start).toISOString()">{{ stamp(event.start) }}</time></td>
              <td class="alarm-time"><time v-if="event.end !== null" :datetime="new Date(event.end).toISOString()">{{ stamp(event.end) }}</time><span v-else>—</span></td>
              <td><span class="alarm-state" :class="alarmState(event)"><i /><span><SearchHit :text="alarmStateLabel(event)" :query="search" /></span></span>
                <span class="duration">{{ alarmDuration((event.end ?? observedAt) - event.start) }}</span></td>
              <td><span class="alarm-confirm" :class="{ confirmed: event.acknowledgedAt != null }"><SearchHit :text="event.acknowledgedAt != null ? '已确认' : '未确认'" :query="search" /></span></td>
              <td class="alarm-row-actions">
                <button type="button" class="alarm-link alarm-detail-trigger" @click="openDetail($event, { alarm: event.id })">处置详情</button>
                <a v-if="analysisEnabled" class="alarm-link" :href="reviewHref(event.id)" @click="followLink($event, reviewHref(event.id))">追忆</a>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="alarm-empty" role="status">
        {{ error && !data ? '告警记录加载失败' : !data ? '正在读取告警' : hasFilters ? '没有符合筛选条件的告警' : '暂无告警记录' }}
      </div>
      <footer v-if="data" class="alarms-footer">
        <span aria-live="polite">共 {{ filtered.length }} 条<template v-if="filtered.length">，当前第 {{ (page - 1) * pageSize + 1 }}–{{ (page - 1) * pageSize + rows.length }} 条</template></span>
        <div v-if="pageCount > 1" class="alarm-pagination">
          <button class="alarm-button" type="button" aria-label="上一页" :disabled="page === 1" @click="page--"><ChevronLeft :size="15" /></button>
          <span>{{ page }} / {{ pageCount }}</span>
          <button class="alarm-button" type="button" aria-label="下一页" :disabled="page === pageCount" @click="page++"><ChevronRight :size="15" /></button>
        </div>
      </footer>
      </template>
    </section>
    <AlarmStatistics v-if="view === 'statistics'" :events="filtered" :lower="lower" :upper="upper" :drill-href="drillHref" :loading="pending && !data" :error="error && !data" />
    <AlarmArchive v-if="view === 'captures'" :points="points" :review-href="reviewHref" />
    <FeederReview v-if="view === 'feeders'" :telemetry-error="telemetryError" />
    <AlarmReviewPane v-if="view === 'replay' || view === 'faults'" :mode="view" :events="events" :points="points" :case-id="caseId" :now="observedAt"
      :choose-href="reviewHref" :disposition-href="orderDetailHref" @choose="pickCase" @disposition="handleDisposition" />
    <AlarmDisposition v-if="selectedAlarm" :key="selectedAlarm + makeOrder" :alarm-id="selectedAlarm" :points="points" :start-order="makeOrder" @close="closeAlarmDetail" @changed="invalidate" />
  </main>
</template>

<style scoped>
.alarm-heading-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: end; gap: 8px 16px; }
.alarm-heading-actions .ops-button { white-space: nowrap; }
.duration { display:block; white-space:nowrap; color:var(--ops-muted); font-size:12px }
.repeat-list { max-height:165px; overflow:auto; padding:4px 8px }
.repeat-list button { width:100%; display:grid; grid-template-columns:64px 1fr auto auto; gap:16px; border:none; border-bottom:1px solid var(--ops-rule); text-align:left; padding:8px; overflow-wrap:anywhere; font:inherit }
.repeat-list button span:last-child { color:var(--ops-muted) }
@media (max-width: 560px) {
  .alarms-view .alarm-analysis-tabs:has(a:nth-child(6)) { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); }
  .alarm-analysis-tabs:has(a:nth-child(6)) a { justify-content:center; padding-inline:3px; }
}
@media (max-width: 395px) {
  .alarm-analysis-tabs a { flex: 1 0 auto; justify-content: center; padding-inline: 3px; font-size: 12px; }
}
@media (max-width:950px) {
  .repeat-list button { grid-template-columns:56px 1fr; gap:4px }
  .repeat-list button span:not(:first-of-type) { grid-column:2; font-size:12px }
}
</style>
<style scoped src="./opsQueueMobile.css"></style>
