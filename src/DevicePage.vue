<script setup lang="ts">
import SimulationSwitchButton from './SimulationSwitchButton.vue'
import './business-page.css'
import { computed, ref, watch } from 'vue'
import { ArrowLeft, ClipboardPlus, Video } from 'lucide-vue-next'
import { alarmLevelNames, alarmState, alarmStateLabel } from './alarmLevels'
import { deviceCode } from './deviceData'
import { deviceHealth, healthLabel, isLivePoint, lastReading, pointDelivery, reasonLabel } from './readingEvidence'
import { reasonCounts, useReadingRows } from './useReadingRows'
import { siteDateTime } from './energyCalendar'
import ReadingSample from './ReadingSample.vue'
import DeviceTrend from './DeviceTrend.vue'
import DeviceJournal from './DeviceJournal.vue'
import WorkOrderForm from './WorkOrderForm.vue'
import WorkOrderDetails from './WorkOrderDetails.vue'
import OpsDialog from './OpsDialog.vue'
import DeviceArchive from './DeviceArchive.vue'
import { defineAsyncPage } from './asyncPage'
import type { Delivery, Point, StaleReason } from './model'
import PointWindow, { type WindowStats } from './PointWindow.vue'
import { phaseReadings } from './readingInspection'
import OverviewLoadChart from './OverviewLoadChart.vue'
import { useAlarmFeed, useMonitoringFeed, useMonitorQuery, type HistoryFeed } from './useMonitoringFeed'
import { allows, canOpen, canReadHistory } from './permissions'
import { formatValue, qualityText } from './useWorkbench'
import { canCompare, energyHighlights, highlightName, historyLabel, isAnalog, isValidPoint, pointNumber, pointPrecision } from './pointDisplay'
import { followReturn, isPlainClick, returnHref, routeHref, updateRouteQuery } from './navigation'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; delivery?: Delivery; source?: string }>()
const { rows, origin } = useReadingRows(props)
const query = useMonitorQuery()
const requested = computed(() => query.value.get('device') ?? '')
const listHref = computed(() => returnHref(query.value.get('from'), 'devices', 'device-groups', 'sites', 'overview', 'screen', 'twin', 'device-topology', 'equipment-monitoring', 'vision-monitoring') ?? '#/devices')
const returnLabels: Record<string, string> = { '#/sites': '返回站点', '#/device-groups': '返回设备分组', '#/overview': '返回运行总览', '#/screen': '返回监控大屏', '#/twin': '返回三维看板', '#/device-topology': '返回设备拓扑', '#/equipment-monitoring': '返回实时监控', '#/vision-monitoring': '返回智能设备' }
const listLabel = computed(() => returnLabels[listHref.value.split('?')[0]!] ?? '设备台账')
const selectedDevice = computed(() => props.points.find(p => deviceCode(p) === requested.value) ??
  props.points.find(p => p.device === requested.value))
const name = computed(() => selectedDevice.value?.device ?? '')
const code = computed(() => selectedDevice.value ? deviceCode(selectedDevice.value) : '')
const devicePoints = computed(() => rows.value.filter(point => deviceCode(point) === code.value))
const channel = computed(() => pointDelivery(selectedDevice.value, props.delivery))
const snapshotAt = computed(() => props.delivery?.channels?.length ? channel.value?.sentAt : props.timestamp)
const status = computed(() => deviceHealth(devicePoints.value, channel.value, props.telemetryError))
const recentSample = computed(() => Math.max(0, ...devicePoints.value.map(point => lastReading(point)?.time ?? 0)))
const communicationStatus = computed(() => props.telemetryError ? '采集连接中断' : props.timestamp ? healthLabel[status.value] : '等待采集')
const validPoints = computed(() => props.telemetryError ? undefined : devicePoints.value.filter(isLivePoint).length)
const DeviceCare = defineAsyncPage(() => import('./DeviceCare.vue'))
const FacilityAnalysis = defineAsyncPage(() => import('./FacilityAnalysis.vue'))
const tabs = computed(() => [
  { id: 'overview', label: '运行概览' },
  ...(canReadHistory() ? [{ id: 'trend', label: '测点趋势' }] : []),
  ...(canReadHistory() && props.points.some(point => point.unit === 'kW') ? [{ id: 'facility', label: '专项分析' }] : []),
  ...(allows('alarms.view', 'workorders.view') ? [{ id: 'issues', label: '告警与工单' }] : []),
  ...(allows('alarms.view', 'workorders.view', 'inspections.view') ? [{ id: 'journal', label: '运维履历' }] : []),
  { id: 'archive', label: '设备档案' },
  { id: 'care', label: '维保与试验' },
])
const tab = computed(() => tabs.value.find(item => item.id === query.value.get('tab'))?.id ?? 'overview')
const page = ref<HTMLElement>()
const creating = ref(false)
const journal = ref<InstanceType<typeof DeviceJournal>>()
const order = ref('')
watch(name, () => { creating.value = false; order.value = '' })
watch(tab, () => { if (page.value) page.value.scrollTop = 0 })
function manual(event: MouseEvent) {
  if (!isPlainClick(event)) return
  event.preventDefault()
  creating.value = true
}
function replay(time: number, point?: string | null) {
  updateRouteQuery({ tab: 'trend', at: time, hours: 1, point: point ?? null, origin: tab.value })
}
function back() {
  updateRouteQuery({ tab: query.value.get('origin'), origin: null, at: null })
}
function switchTab(id: string) {
  if (id === tab.value) return
  if (id === query.value.get('origin')) return back()
  updateRouteQuery({ tab: id === 'overview' ? null : id, at: null, origin: null, trace: null, page: null, kind: null, focus: null, keyword: null, since: null, until: null })
}
function trace(event: MouseEvent, id: string) {
  if (!isPlainClick(event)) return
  event.preventDefault()
  updateRouteQuery({ tab: 'issues', kind: 'alarm', keyword: id, trace: 'alarm-' + id, focus: null, since: null, until: null, page: null })
}
const ranges = [{ value: 1, label: '1 小时' }, { value: 6, label: '6 小时' }, { value: 24, label: '24 小时' }, { value: 168, label: '7 天' }]
const hours = computed(() => ranges.find(range => range.value === Number(query.value.get('hours')))?.value ?? 24)
const analog = computed(() => devicePoints.value.filter(isAnalog))
const byMeasure = computed(() => new Map(devicePoints.value.map(point => [point.id.split('.').at(-1), point])))
const selected = computed({
  get: () => analog.value.find(point => point.id === query.value.get('point'))?.id ?? byMeasure.value.get('p')?.id ?? analog.value[0]?.id ?? '',
  set: value => updateRouteQuery({ point: value }),
})
const features = computed(() => {
  const measures = byMeasure.value
  const keys = energyHighlights(code.value) ?? ['p', measures.has('u') ? 'u' : 'uab',
    measures.has('i') ? 'i' : 'ia', measures.has('s') ? 's' : 'ubc']
  return keys.flatMap(key => measures.get(key) ?? [])
})
const point = computed(() => analog.value.find(point => point.id === selected.value))
const historyAllowed = computed(canReadHistory)
const windowUrl = computed(() => historyAllowed.value && props.delivery && name.value && tab.value === 'overview'
  ? '/api/point-window' : '')
const { data: recent, error: recentError } = useMonitoringFeed<{ end:number; points:Record<string,WindowStats> }>(windowUrl, 10_000)
const recentPoints = computed(() => windowUrl.value && !recentError.value ? recent.value?.points : undefined)
const phaseLabels = ['A', 'B', 'C']
const currents = computed(() => phaseReadings(devicePoints.value).phases.filter((p): p is Point => !!p))
const liveUnavailable = computed(() => props.telemetryError || channel.value?.connected === false)
const phaseSummary = computed(() => {
  const rows = currents.value
  if (rows.length !== 3 || liveUnavailable.value || !rows.every(isValidPoint)) return { message: '三相有效采样不齐' }
  if (!rows[0].time || !rows.every(p => p.time === rows[0].time)) return { message: '三相采样时间不一致' }
  const amps = rows.map(p => p.value!)
  const mean = amps.reduce((sum, value) => sum + value, 0) / 3
  const spread = Math.max(...amps) - Math.min(...amps)
  return {
    message: '均值 ' + pointNumber(rows[0].id, mean) + ' A · 最大相差 ' + pointNumber(rows[0].id, spread) + ' A',
    offsets: mean > 0 ? amps.map(value => {
      const delta = Math.round((value - mean) / mean * 1000) / 10
      return (delta > 0 ? '+' : '') + delta.toFixed(1) + '%'
    }) : undefined,
  }
})
const historyUrl = computed(() => tab.value === 'overview' && historyAllowed.value && point.value ? `/api/history?point=${encodeURIComponent(point.value.id)}&hours=${hours.value}` : '')
const { data: history, error: historyError, pending: historyPending } = useMonitoringFeed<HistoryFeed>(historyUrl)
const { data: alarms, error: alarmsError, pending: alarmsPending } = useAlarmFeed()
const deviceAlarms = computed(() => allows('alarms.view') ? alarms.value?.events.filter(event => event.device === name.value) ?? [] : [])
const recentAlarms = computed(() => deviceAlarms.value.slice(0, 5))
const pointFilter = ref('')
watch(code, () => { pointFilter.value = '' })
const reasons = computed(() => {
  const entries = reasonCounts(devicePoints.value)
  if (pointFilter.value.startsWith('reason-')) {
    const selected = pointFilter.value.slice(7) as StaleReason
    if (!entries.has(selected)) entries.set(selected,0)
  }
  return entries
})
const shownPoints = computed(() => devicePoints.value.filter(item => {
  switch (pointFilter.value) {
    case '': return true
    case 'analog': return isAnalog(item)
    case 'state': return !isAnalog(item)
    case 'exception': return item.quality !== 'good'
    case 'alarm': return item.quality === 'alarm'
    case 'stale': return item.quality === 'stale'
    default: return item.quality === 'stale' && pointFilter.value === 'reason-' + item.staleReason
  }
}))
const compareHref = computed(() => {
  if (!point.value || !canCompare(point.value, props.points)) return ''
  const series = [point.value, ...analog.value.filter(entry => entry.id !== point.value?.id && entry.unit === point.value?.unit)].slice(0, 5)
  const params = new URLSearchParams({ hours: String(hours.value) })
  if (series.length > 1) params.set('points', series.map(entry => entry.id).join(','))
  else params.set('point', point.value.id)
  return `#/compare?${params}`
})
const deviceQuery = computed(() => encodeURIComponent(name.value))

</script>

<template>
  <main ref="page" class="business-page detail-page" aria-labelledby="detail-title">
    <header class="detail-header">
      <div class="detail-title">
        <h1 id="detail-title">{{ name || '设备详情' }}</h1>
        <span v-if="code" class="detail-code">{{ code }}</span>
        <span v-if="name" class="detail-state" :class="status"><i />{{ healthLabel[status] }}</span>
        <span v-if="name" class="detail-code detail-sampled">最近有效采样 {{ recentSample ? siteDateTime(recentSample,true) : '—' }}</span>
      </div>
      <div class="detail-actions">
        <a :href="listHref" @click="followReturn($event, listHref)"><ArrowLeft :size="15" />{{ listLabel }}</a>
        <a v-if="name && code && canOpen('equipment-monitoring')" :href="routeHref('equipment-monitoring', { device: code })"><Video :size="15" />实时监控</a>
        <SimulationSwitchButton v-if="name && code" :point-id="code + '.s'" />
        <a v-if="name && allows('workorders.manage')" class="detail-primary" @click="manual" :href="`#/workorders?new=1&device=${deviceQuery}`"><ClipboardPlus :size="16" />新建工单</a>
      </div>
    </header>
    <p v-if="!name" class="detail-unavailable" role="status">{{ telemetryError ? '采集连接中断，暂时无法获取设备信息。' : timestamp ? '没有找到此设备，请返回设备台账。' : '正在读取设备信息…' }}</p>
    <div v-else class="detail-content">
      <nav aria-label="设备工作区" class="detail-nav">
        <button v-for="item in tabs" :key="item.id" type="button" :aria-pressed="tab === item.id" @click="switchTab(item.id)">{{ item.label }}</button>
      </nav>
      <DeviceJournal ref="journal" v-if="tab === 'issues' || tab === 'journal'" :key="name + tab" :device="name" :lifecycle="tab === 'journal'" @replay="replay" />
      <DeviceTrend v-else-if="tab === 'trend'" :key="name" :points="devicePoints" @back="back" />
      <FacilityAnalysis v-else-if="tab === 'facility'" :key="code" :device="code" :points="points" :delivery="delivery"
        :error="telemetryError" :timestamp="timestamp" />
      <DeviceArchive v-else-if="tab === 'archive'" :code="code" :points="points" expanded />
      <DeviceCare v-else-if="tab === 'care'" :key="code" :device="code" />
      <template v-else>
        <section v-if="features.length" class="detail-metrics" aria-label="关键参数">
          <article v-for="metric in features" :key="metric.id"><span>{{ highlightName(metric) }}</span><strong :class="metric.quality">{{ isLivePoint(metric) ? formatValue(metric) : '—' }}</strong></article>
        </section>
        <section v-if="currents.length === 3" class="business-surface phase-check" aria-label="三相电流比较">
          <div class="phase-summary">
            <h2>三相电流<span v-if="phaseSummary.offsets">相对均值偏差</span></h2>
            <span>{{ phaseSummary.message }}</span>
          </div>
          <div class="phase-values">
            <button v-for="(phase, index) in currents" :key="phase.id" type="button" :disabled="!historyAllowed"
              :aria-pressed="historyAllowed && selected === phase.id" :title="historyAllowed ? '查看' + phaseLabels[index] + '相电流趋势' : undefined"
              @click="selected = phase.id">
              <span>{{ phaseLabels[index] }} 相<span class="sr-only">电流{{ historyAllowed ? '趋势' : '' }}</span></span>
              <strong :class="phase.quality">{{ liveUnavailable || !isValidPoint(phase) ? '—' : formatValue(phase) }}</strong>
              <span v-if="phaseSummary.offsets">{{ phaseSummary.offsets[index] }}</span>
            </button>
          </div>
        </section>
        <div class="detail-main" :class="{ 'no-alarms': !allows('alarms.view') }">
          <section class="business-surface detail-card" aria-labelledby="device-curve-title">
            <header class="detail-card-head"><h2 id="device-curve-title">关键参数趋势</h2>
              <label v-if="historyAllowed && analog.length"><span class="sr-only">趋势测点</span><select v-model="selected"><option v-for="entry in analog" :key="entry.id" :value="entry.id">{{ entry.name }} · {{ entry.id }}</option></select></label>
            </header>
            <p v-if="!historyAllowed" class="detail-message" role="status">当前账号没有历史测点查看权限。</p>
            <div v-else-if="point" class="detail-curve">
              <div class="business-segments detail-ranges" role="group" aria-label="设备趋势时间范围"><button v-for="range in ranges" :key="range.value" type="button" :aria-pressed="hours === range.value" @click="updateRouteQuery({ hours: range.value })">{{ range.label }}</button></div>
              <div class="detail-plot" :class="{ 'has-samples': history?.samples.some(sample => sample.value !== null) }"><OverviewLoadChart :key="point.id" :samples="history?.samples ?? []" :hours="hours" :unit="point.unit" tone="theme"
                :label="`${name}${point.name}曲线`" :precision="pointPrecision(point.id)" :empty="historyError ? '历史趋势加载失败' : '此时段暂无有效样本'"
                :loading-message="historyPending && !history ? '正在读取历史趋势' : undefined" :error="historyError" /></div>
            </div>
            <p v-else class="detail-message">此设备暂无可查看的模拟量趋势</p>
            <footer v-if="historyAllowed && point" class="detail-card-foot">
              <span>{{ historyError && history ? '刷新失败 · 上次' : '' }}{{ historyLabel(history?.source) }}</span>
              <a v-if="compareHref && allows('analysis.view')" :href="compareHref">加入曲线对比</a>
            </footer>
          </section>
          <section v-if="allows('alarms.view')" class="business-surface detail-card" aria-labelledby="device-alarm-title">
            <header class="detail-card-head"><h2 id="device-alarm-title">近期告警</h2>
              <button v-if="alarms" class="detail-link" type="button" @click="switchTab('issues')">{{ deviceAlarms.filter(item => item.acknowledgedAt == null).length }} 条待确认 · 查看全部</button></header>
            <div v-if="alarmsError" class="detail-message" role="status">{{ alarms ? '刷新失败，显示上次告警记录' : '告警记录读取失败' }}</div>
            <ul v-if="recentAlarms.length" class="device-alarm-list">
              <li v-for="event in recentAlarms" :key="event.id" :data-alarm-level="event.level">
                <a @click="trace($event, event.id)" :href="`#/alarms?device=${deviceQuery}&alarm=${encodeURIComponent(event.id)}`">{{ event.message }}</a>
                <div><span class="alarm-level-tag">{{ alarmLevelNames[event.level] }}</span><code v-if="event.pointId">{{ event.pointId }}</code><span>{{ siteDateTime(event.start,true) }}</span><button v-if="historyAllowed" type="button" class="detail-link" @click="replay(event.start, event.pointId)">回看</button><span class="device-alarm-state" :class="alarmState(event)">{{ alarmStateLabel(event) }}</span></div>
              </li>
            </ul>
            <p v-else-if="!alarmsError" class="detail-message">{{ alarmsPending ? '正在读取告警' : '近期没有设备告警' }}</p>
          </section>
        </div>
        <section class="business-surface detail-card" aria-labelledby="device-communication-title">
          <header class="detail-card-head"><h2 id="device-communication-title">通讯状态</h2></header>
          <dl class="detail-communication">
            <div><dt>设备采集</dt><dd>{{ communicationStatus }}</dd></div>
            <div><dt>采集来源</dt><dd>{{ origin }}</dd></div>
            <div v-if="delivery"><dt>网关编号</dt><dd>
              <a v-if="channel && delivery.channels?.length && canOpen('history')"
                 :href="routeHref('history', { view: 'quality', gateway: channel.gatewayId, asset: code })">{{ channel.gatewayId }}</a>
              <template v-else>{{ channel?.gatewayId ?? '—' }}</template>
            </dd></div>
            <div v-if="delivery?.channels?.length"><dt>最近接收</dt><dd>{{ channel?.lastReceivedAt ? siteDateTime(channel.lastReceivedAt,true) : '—' }}</dd></div>
            <div><dt>快照时间（北京）</dt><dd>{{ snapshotAt ? siteDateTime(snapshotAt,true) : '—' }}</dd></div>
            <div><dt>最近有效采样</dt><dd>{{ recentSample ? siteDateTime(recentSample,true) : '—' }}</dd></div>
            <div v-if="channel?.freshMs"><dt>读数有效期</dt><dd>{{ channel.freshMs / 1000 }} 秒</dd></div>
            <div><dt>当前有效测点</dt><dd>{{ validPoints === undefined || !timestamp ? '—' : `${validPoints} / ${devicePoints.length}` }}</dd></div>
          </dl>
        </section>
        <section class="business-surface detail-card" aria-labelledby="device-points-title">
          <header class="detail-card-head"><h2 id="device-points-title">实时测点</h2>
            <select v-model="pointFilter" aria-label="实时测点分类"><option value="">全部测点</option><option value="analog">模拟量</option><option value="state">状态量</option><option value="exception">越限或失效</option>
              <option value="alarm">仅越限</option><option value="stale">仅失效</option>
              <option v-for="[key,n] in reasons" :key="key" :value="'reason-' + key">{{ reasonLabel(key) }} · {{ n }}</option>
            </select>
            <span>{{ telemetryError ? '采集连接中断' : snapshotAt ? '快照 ' + siteDateTime(snapshotAt,true).slice(11) : '等待采集' }}</span>
            <span v-if="recentPoints && recent">近 5 分钟统计截至 {{ siteDateTime(recent.end,true).slice(11) }}</span>
            <span v-else-if="windowUrl && recentError">近 5 分钟统计暂不可用</span>
          </header>
          <div class="detail-table">
            <table>
              <thead><tr><th scope="col">测点</th><th scope="col">测量值</th><th scope="col">质量</th><th scope="col">有效采样时间</th>
                <template v-if="recentPoints"><th scope="col">5 分钟趋势 / 范围</th><th scope="col">均值 / 样本</th></template>
                <th v-if="historyAllowed" scope="col">历史</th></tr></thead>
              <tbody><tr v-for="reading in shownPoints" :key="reading.id" :data-device-point="reading.id">
                <th scope="row">{{ reading.name }}<small>{{ reading.id }}</small></th>
                <td class="point-value" :class="reading.quality">{{ isLivePoint(reading) ? formatValue(reading) : '—' }}</td>
                <td class="point-quality" :class="reading.quality">{{ qualityText(reading) }}
                  <small v-if="reading.quality === 'stale'">{{ reasonLabel(reading.staleReason ?? null) }}</small>
                </td>
                <td class="point-stamp"><ReadingSample :point="reading" :timestamp="timestamp" /></td>
                <template v-if="recentPoints">
                  <td class="point-range"><PointWindow :point="reading" :stats="recentPoints[reading.id]" /></td>
                  <td class="point-count">
                    <span v-if="recentPoints[reading.id] && isAnalog(reading)">均值 {{ pointNumber(reading.id, recentPoints[reading.id].mean) }} {{ reading.unit }}</span>
                    <small>{{ recentPoints[reading.id]?.count ?? 0 }} 个样本</small>
                  </td>
                </template>
                <td v-if="historyAllowed" class="point-history"><button type="button" class="detail-link" @click="updateRouteQuery({ tab: 'trend', point: reading.id, at: null, origin: null })">{{ isAnalog(reading) ? '趋势' : '变位记录' }}</button></td>
              </tr></tbody>
            </table>
            <p v-if="!shownPoints.length" class="detail-message">未找到该类测点</p>
          </div>
        </section>
        <DeviceArchive :code="code" :points="points" />
      </template>
      <OpsDialog v-if="creating && allows('workorders.manage')" title="新建工单" :subtitle="name" @close="creating = false">
        <WorkOrderForm :devices="[name]" :initial-device="name" @saved="creating = false; order = $event.id; journal?.refresh()" @cancel="creating = false" />
      </OpsDialog>
      <WorkOrderDetails v-if="order && allows('workorders.view')" :order-id="order" @changed="journal?.refresh()" @close="order = ''" />
    </div>
  </main>
</template>

<style scoped>
.detail-page { min-width: 0; min-height: 0; overflow: auto; color: var(--business-ink); background: var(--business-bg); }
.detail-header, .detail-title, .detail-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.detail-header { justify-content: space-between; margin-bottom: var(--business-section-gap); }
.detail-code { color: var(--business-muted); font-size: 13px; }
.detail-sampled { flex-basis: 100%; }
.detail-state { display: inline-flex; gap: 5px; align-items: center; color: var(--business-muted); font-size: 13px; }
.detail-state i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.detail-state.online { color: var(--business-good); }
.detail-state.partial,.detail-state.disconnected { color:var(--theme-warning) }
.detail-actions a { display: inline-flex; align-items: center; gap: 5px; min-height: 36px; padding: 0 12px; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); color: var(--business-blue); background: var(--theme-surface); }
.detail-actions a:hover { background: var(--business-hover); }
.detail-actions a.detail-primary { color: var(--theme-on-accent); background: var(--theme-accent); border-color: var(--theme-accent); }
.detail-actions a.detail-primary:hover { background: var(--theme-accent-hover); }
.detail-nav { display: flex; gap: 4px; flex-wrap: wrap; border-bottom: 1px solid var(--theme-border); }
.detail-nav button, .detail-page button.detail-link { padding: 6px 10px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--business-muted); font: inherit; }
.detail-nav button[aria-pressed=true] { color: var(--business-blue); border-bottom-color: currentColor; font-weight: 600; }
.detail-nav button:hover { background: var(--business-hover); }
.detail-page button.detail-link { color: var(--business-blue); padding: 2px 0; }
.detail-main.no-alarms { grid-template-columns: minmax(0, 1fr); }
.detail-content { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--business-section-gap); }
.detail-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 136px), 1fr)); gap: 8px; }
.detail-metrics article { display: grid; align-content: center; gap: 8px; min-width: 0; padding: 16px; border: 1px solid var(--theme-border); border-radius: var(--business-card-radius); background: var(--theme-surface); color: var(--business-muted); font-size: 13px; }
.detail-metrics strong { color: var(--business-ink); font-size: clamp(20px, 2vw, 28px); font-weight: 630; line-height: 1.15; overflow-wrap: anywhere; }
.phase-check { display: flex; align-items: center; flex-wrap: wrap; font-variant-numeric: tabular-nums; }
.phase-summary { padding: 8px 12px; flex: 1 1 auto; }
.phase-summary h2 { margin: 0 0 4px; display: flex; align-items: baseline; gap: 8px; font-size: 15px; }
.phase-check span { color: var(--business-muted); font-size: 12px; font-weight: 450; }
.phase-values { flex: 3 1 520px; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.phase-values button { display: flex; align-items: baseline; justify-content: center; flex-wrap: wrap; gap: 4px 8px; padding: 12px 8px;
  background: transparent; color: inherit; border: none; border-inline-start: 1px solid var(--business-rule); }
.phase-values button:enabled:is(:hover, [aria-pressed=true]) { background: var(--business-hover); box-shadow: inset 0 -2px var(--business-blue); }
.phase-values strong { font-size: 16px; overflow-wrap: anywhere; }
.phase-values .alarm { color: var(--business-error); }
.detail-main { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: var(--business-section-gap); align-items: start; }
.detail-card { min-width: 0; display: flex; flex-direction: column; }
.detail-card-head, .detail-card-foot { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-height: 40px; padding: 8px 16px; color: var(--business-muted); font-size: 13px; }
.detail-card-head { justify-content: space-between; padding: var(--business-header-space); }
.detail-card-head h2 { margin: 0; color: var(--business-ink); font-size: 15px; }
.detail-card-foot { margin-top: auto; border-top: 1px solid var(--business-rule); }
.detail-card-foot span { margin-right: auto; }
.detail-card a { color: var(--business-blue); }
.detail-card a:hover { text-decoration: underline; }
.detail-card select { min-height: 36px; max-width: 100%; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); padding-inline: 8px; background: var(--theme-row); color: var(--business-ink); font: inherit; font-size: 13px; }
.detail-curve { min-width: 0; padding: 4px 12px 8px; }
.detail-ranges { display: flex; width: fit-content; flex-wrap: wrap; margin-left: auto; }
.detail-plot { height: clamp(240px, 35dvh, 320px); min-width: 0; }
@media (min-width: 851px) { .detail-plot.has-samples { height: clamp(240px, 38dvh, 520px); } }
.detail-communication { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr)); gap: 8px 16px; margin: 0; padding: 8px 16px 16px; }
.detail-communication dt { color: var(--business-muted); font-size: 12px; }
.detail-communication dd { margin: 4px 0 0; font-weight: 650; font-variant-numeric: tabular-nums; overflow-wrap:anywhere }
.detail-message { padding: 8px 16px; color: var(--business-muted); }
.device-alarm-list { padding: 0; margin: 0; list-style: none; }
.device-alarm-list li { padding: 8px 16px; }
.device-alarm-list li + li { border-top: 1px solid var(--business-rule); }
.device-alarm-list li div { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; margin-top: 3px; color: var(--business-muted); font-size: 13px; }
.device-alarm-list code { font: inherit; }
.device-alarm-state { color: var(--alarm-level-ink); }
.device-alarm-state.recovered { color: var(--theme-success); }
.device-alarm-state.manual { color: var(--theme-text-muted); }
.detail-card .alarm, .detail-metrics .alarm { color: var(--business-error); }
.detail-card .stale, .detail-metrics .stale { color: var(--business-muted); }
.detail-card .good, .detail-metrics .good { color: var(--business-ink); }
.detail-table { overflow: auto; }
.detail-table table { width: 100%; min-width: 375px; border-collapse: collapse; text-align: left; }
.detail-table tr + tr, .detail-table tbody { border-top: 1px solid var(--business-line); }
.detail-table th, .detail-table td { padding: 8px 16px; }
.detail-table thead { color: var(--theme-text-muted); background: var(--theme-surface-muted); }
.detail-table tbody tr:nth-child(even) { background: var(--business-row); }
.detail-table tbody tr:hover { background: var(--business-hover); }
.detail-table tbody small { display: inline-block; margin-left: 7px; color: var(--business-muted); font-size: 13px; font-weight: 400; }
.detail-table tbody td { font-variant-numeric: tabular-nums; white-space: nowrap; }
.detail-table .point-count small { display: block; margin: 0; font-size: 12px; }
.detail-table .point-quality small { display:block; margin:0; color:var(--theme-warning); font-size:12px }
.detail-table tbody th { min-width: 96px; }
.detail-unavailable { padding: 14px; border: 1px solid var(--business-line); background: var(--theme-surface); color: var(--business-muted); }
@media (max-width: 850px) { .detail-main { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 430px) { .detail-table th, .detail-table td { padding: 8px; } .detail-table tbody small { display: block; margin-left: 0; } }
@media (max-width: 1008px) {
  .phase-values { border-top: 1px solid var(--business-rule); }
  .phase-values button { flex-direction: column; align-items: center; padding: 8px 4px; }
  .phase-values button:first-child { border: 0; }
  .phase-values strong { font-size: 14px; }
  .detail-main .detail-curve { padding-inline: 8px; }
  .detail-nav button { flex: 1 0 auto; min-height: 40px; padding-inline: 6px; }
  .detail-page .detail-metrics article { gap: 4px; padding: 8px 12px; }
  .detail-page .detail-ranges { width: 100%; }
  .detail-ranges button { flex: 1; }
  .detail-table table, .detail-table tbody { display: block; min-width: 0; }
  .detail-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .detail-table tbody tr { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 4px 8px; padding: 8px; }
  .detail-table tbody :is(th, td) { padding: 0; min-width: 0; font-size: 13px; }
  .detail-table tbody th { overflow-wrap: anywhere; }
  .detail-table tbody small { margin: 0; display: block; font-size: 12px; }
  .detail-table .point-value { font-size: 15px; font-weight: 650; }
  .point-quality { text-align: end; }
  .point-stamp { grid-column: 1 / 3; grid-row: 2; color: var(--business-muted); }
  .point-stamp::before { content: '有效采样 '; vertical-align:top }
  .point-history { grid-column: 3; grid-row: 2; text-align: end; }
  .detail-table .point-history button { min-height: 36px; }
  .point-range, .point-count { grid-column: 1 / -1; }
  .point-range { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; color: var(--business-muted); }
  .point-range::before { content: '近 5 分钟'; font-size: 12px; }
  .point-count { display: flex; justify-content: space-between; color: var(--business-muted); }
  .point-range:not(:has(svg)) { grid-column: 1; }
  .point-range:not(:has(svg)) + .point-count { grid-column: 2 / -1; justify-content: end; }
}
@media (max-width: 405px) {
  .detail-nav { gap: 2px; }
  .detail-nav button { padding-inline: 3px; font-size: 12px; }
}
</style>
