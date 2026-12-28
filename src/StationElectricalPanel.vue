<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { computed, nextTick, ref } from 'vue'
import { ArrowUpRight, ChevronRight, Download, PanelsTopLeft, Table2 } from 'lucide-vue-next'
import { historyLimit, parseQueryTime, queryLocalTime } from './dataQuery'
import { transformerKva } from './distributionRoom'
import { alarmStateLabel } from './alarmLevels'
import { downloadReportCsv, HOUR } from './energy'
import { siteDateTime } from './energyCalendar'
import type { Delivery, Telemetry } from './model'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { canOpen, canReadHistory } from './permissions'
import { pointNumber } from './pointDisplay'
import { isDistributionProject, stationName } from './projectProfile'
import { electricalDevices, electricalMetrics, loadRate, type ElectricalLine } from './stationElectrical'
import { useAlarmFeed } from './useMonitoringFeed'
import StationElectricalHistory from './StationElectricalHistory.vue'

const props = defineProps<{ frame: Telemetry; delivery: Delivery }>()
const query = useMonitorQuery()
const alarms = useAlarmFeed()
const devices = computed(() => electricalDevices(props.frame))
const selected = computed(() => devices.value.find(device => device.id === query.value.get('device')) ??
  devices.value.find(device => device.id === 'hv-t1') ?? devices.value[0])
const heading = ref<HTMLElement>()
const filter = ref('')
const wide = ref(false)
const comparison = computed(() => query.value.get('metric') === 'branches')
const branches = computed(() => devices.value.filter(device => device.id.startsWith('out') && device.points.has('p')))
const station = computed(() => props.frame.site?.name || stationName)
const source = computed(() => props.delivery.mode === 'simulation' ? '网关生成' : '设备上报')
const valid = computed(() => props.delivery.connected && props.delivery.sentAt != null && props.frame.scenario !== 'offline')
const attention = computed(() => devices.value.filter(device => device.status !== '在线').length)
const visible = computed(() => devices.value.filter(device =>
  filter.value === 'issues' ? device.status !== '在线' : device.id.startsWith(filter.value)))
const temporaryKva = ref<number | ''>('')
const capacity = computed(() => isDistributionProject ? transformerKva :
  Number.isFinite(temporaryKva.value) && Number(temporaryKva.value) > 0 ? Number(temporaryKva.value) : 0)
const available = computed(() => electricalMetrics.filter(metric => metric.id === 'load'
  ? selected.value?.id === 'hv-t1' && capacity.value && selected.value.points.has('kva')
  : metric.keys.some(key => selected.value?.points.has(key))))
const metric = computed(() => available.value.find(item => item.id === query.value.get('metric')) ?? available.value[0])
const label = computed(() => comparison.value ? '出线有功对比' : selected.value?.name + ' · ' + metric.value?.label)
const lines = computed<ElectricalLine[]>(() => {
  if (comparison.value) return branches.value.map(device => ({
    id: device.id + '.p', name: device.name, current: device.read('p'), available: device.points.get('p')?.unit === 'kW',
  }))
  const device = selected.value
  const item = metric.value
  if (!device || !item) return []
  return item.keys.map((key, index) => ({
    id: device.id + '.' + key, name: item.names?.[index] ?? item.label,
    current: item.id === 'load' ? loadRate(device.read(key), capacity.value) : device.read(key),
    available: device.points.get(key)?.unit === (item.id === 'load' ? 'kVA' : item.unit),
  }))
})
const cards = computed(() => {
  const device = selected.value
  if (!device) return []
  const keys = device.id === 'hv-pt' ? ['uab', 'ubc', 'uca', 'f', 'temp', 'thdu'] : ['p', 'q', 'kva', 'pf', 'temp',
    device.id === 'hv-t1' && capacity.value ? 'load' : device.points.has('u') ? 'u' : 'f']
  return keys.map(key => {
    const item = electricalMetrics.find(item => item.id === key || item.id === 'uab' && item.keys.includes(key))!
    const read = key === 'load' ? loadRate(device.read('kva'), capacity.value) : device.read(key)
    return { key, id: item.id, label: item.id === 'uab' ? key.slice(1).toUpperCase() + ' 线电压' : item.label,
      unit: item.unit, read, alarm: device.alarm(key === 'load' ? 'kva' : key) }
  })
})
const now = computed(() => props.frame.timestamp || Date.now())
const ranges = [1, 6, 24, 168] as const
const hours = computed(() => ranges.find(value => value === Number(query.value.get('hours'))) ?? 6)
const oldest = computed(() => now.value - historyLimit + hours.value * HOUR + 120000)
const end = computed(() => Number(query.value.get('end')) || undefined)
const outside = computed(() => end.value != null && (!Number.isSafeInteger(end.value) || end.value < oldest.value || end.value > now.value))
const incidents = computed(() => alarms.data.value?.events
  .filter(event => !event.pointId || event.pointId.split('.')[0] === selected.value?.id)
  .sort((a,b) => Number(b.end == null) - Number(a.end == null) || b.start - a.start) ?? [])
const columns = ['p','q','kva','pf','ia','ib','ic','vab','vbc','vca','temp','f']
const titles = ['设备','开关','采集','P (kW)','Q (kvar)','S (kVA)','功率因数','Ia (A)','Ib (A)','Ic (A)','Uab (V)','Ubc (V)','Uca (V)','温度 (℃)','频率 (Hz)']
type Device = ReturnType<typeof electricalDevices>[number]
function cell(device: Device, key: string) {
  if (key.startsWith('v') && device.id === 'hv-pt') {
    const value = device.read('u' + key.slice(1))
    return value == null ? null : Number((value * 1000).toFixed(3))
  }
  return device.read(key)
}
function valueText(key: string, value: number | null) {
  return value == null ? '—' : pointNumber('.' + key, value)
}
function select(device: Device, metricId?: string) {
  wide.value = false
  updateRouteQuery({ tab: 'electrical', device: device.id, metric: metricId ?? null })
  void nextTick(() => {
    heading.value?.focus({ preventScroll: true })
    heading.value?.scrollIntoView({ block: 'nearest' })
  })
}
function changeMetric(id: string) {
  updateRouteQuery({ tab: 'electrical', device: selected.value?.id, metric: id })
}
function changeHours(value: number) {
  const reset = end.value && end.value < now.value - historyLimit + value * HOUR + 120000
  updateRouteQuery({ hours: value, end: reset ? null : end.value })
}
function changeEnd(event: Event) {
  const control = event.target as HTMLInputElement
  const time = parseQueryTime(control.value)
  if (!control.value || time && time >= oldest.value && time <= now.value) updateRouteQuery({ end: time })
  else control.value = end.value && !outside.value ? queryLocalTime(end.value) : ''
}
function snapshot() {
  const channels = props.delivery.channels
  const multiple = !!channels?.length
  downloadReportCsv([
    [station.value, source.value, multiple ? '多网关' : props.delivery.gatewayId, siteDateTime(props.delivery.sentAt!, true)],
    multiple ? [...titles, '网关编号', '最近接收（北京）'] : titles,
    ...visible.value.map(device => {
      const id = device.points.values().next().value?.gatewayId
      const link = channels?.find(c => c.gatewayId === id)
      return [device.name, device.position, device.status, ...columns.map(key => cell(device, key)),
        ...(multiple ? [id ?? '', link?.lastReceivedAt ? siteDateTime(link.lastReceivedAt, true) : ''] : [])]
    }),
  ], station.value + '-电气读数-' + props.delivery.sentAt + '.csv')
}
</script>

<template>
  <section class="se-board" aria-label="电气监盘">
    <div class="se-toolbar">
      <div class="se-summary">
        <strong v-if="delivery.mode === 'ingest'" :title="station + ' · ' + (delivery.channels?.map(c => c.gatewayId).join(' · ') ?? delivery.gatewayId)">{{ source }}</strong>
        <span v-if="delivery.channels?.length" :class="{ 'se-warning': delivery.channels.some(c => !c.connected) }">
          网关 {{ delivery.channels.filter(c => c.connected).length }}/{{ delivery.channels.length }}
        </span>
        <span v-if="!delivery.sentAt" role="status">等待网关上报</span>
        <span v-else-if="!valid" class="se-warning" role="status">采集中断 · 上次上报 {{ siteDateTime(delivery.sentAt, true) }}</span>
        <span v-else :title="siteDateTime(delivery.sentAt, true)">更新于 {{ siteDateTime(delivery.sentAt, true).slice(11) }}</span>
      </div>
      <div class="business-segments" role="group" aria-label="监盘布局">
        <button type="button" :aria-pressed="!wide" @click="wide = false"><PanelsTopLeft :size="14" />设备分析</button>
        <button type="button" :aria-pressed="wide" @click="wide = true"><Table2 :size="14" />全站表格</button>
      </div>
    </div>
    <p v-if="!devices.length" class="business-surface station-monitor-empty" role="status">当前网关暂无配电测点。</p>
    <div v-else class="se-grid" :class="{ 'se-wide': wide }">
      <section class="business-surface station-monitor-panel se-directory">
        <header class="station-monitor-panel-head">
          <h2>配电设备 <small>{{ filter ? visible.length + ' / ' : '' }}{{ devices.length }}</small></h2>
          <select v-model="filter" aria-label="配电设备筛选">
            <option value="">全部设备</option><option value="hv-">高压柜</option><option value="in">低压进线</option>
            <option value="out">低压出线</option><option value="issues">异常 ({{ attention }})</option>
          </select>
          <button v-if="wide" type="button" class="station-monitor-link" :disabled="!visible.length || !valid" @click="snapshot"><Download :size="14" />导出读数</button>
        </header>
        <div v-if="visible.length" class="station-monitor-table-scroll se-scroll" tabindex="0" role="region" aria-label="配电设备目录">
          <table v-if="wide" class="station-monitor-table se-wide-table">
            <thead><tr><th v-for="title in titles" :key="title" scope="col">{{ title }}</th></tr></thead>
            <tbody><tr v-row-selection v-for="device in visible" :key="device.id" :data-selected="device.id === selected?.id">
              <th scope="row"><button data-row-select class="station-monitor-link" type="button" @click="select(device)">{{ device.name }}<ChevronRight :size="14" /></button></th>
              <td>{{ device.position }}</td><td :class="{ 'se-warning': device.status !== '在线' }">{{ device.status }}</td>
              <td v-for="key in columns" :key="key">{{ valueText(key, cell(device, key)) }}</td>
            </tr></tbody>
          </table>
          <table v-else class="station-monitor-table se-list">
            <thead><tr><th>设备 / 开关</th><th>有功 / 线电压</th><th>温度 ℃</th></tr></thead>
            <tbody><tr v-row-selection v-for="device in visible" :key="device.id" :data-selected="device.id === selected?.id" :data-cabinet="device.id">
              <th scope="row">
                <button data-row-select class="station-monitor-choice" type="button" @click="select(device)" :aria-pressed="device.id === selected?.id">{{ device.name }}</button>
                <small>{{ isDistributionProject ? device.code : device.id }} ·
                  <span :class="{ 'se-warning': device.status !== '在线' }">{{ device.status !== '在线' || !device.points.has('s') ? device.status : device.position }}</span>
                </small>
              </th>
              <td v-if="device.id === 'hv-pt'">{{ valueText('uab', device.read('uab')) }} kV</td>
              <td v-else>{{ valueText('p', device.read('p')) }} kW</td>
              <td :class="{ 'se-warning': device.alarm('temp') }">{{ valueText('temp', device.read('temp')) }}</td>
            </tr></tbody>
          </table>
        </div>
        <p v-else class="station-monitor-empty" role="status">当前筛选无匹配设备。</p>
      </section>
      <section v-if="!wide && selected" class="business-surface station-monitor-panel se-device">
        <header class="station-monitor-panel-head">
          <div class="se-summary">
            <h2 ref="heading" tabindex="-1">{{ selected.name }}</h2>
            <span v-if="selected.points.has('s')" class="station-monitor-status" :data-status="selected.position === '合位' ? 'normal' : 'connection'">{{ selected.position }}</span>
            <span :class="{ 'se-warning': selected.status !== '在线' }">{{ selected.count }} / {{ selected.points.size }} 点有效</span>
          </div>
          <div class="se-links">
            <span v-if="selected.id === 'hv-t1' && isDistributionProject">主变 {{ capacity }} kVA</span>
            <label v-else-if="selected.id === 'hv-t1'">负载率试算
              <input v-model.number="temporaryKva" type="number" min="1" aria-label="临时主变容量" placeholder="额定容量" /> kVA
            </label>
            <a v-if="canOpen('device')" class="station-monitor-link" :href="routeHref('device', { device: selected.id })">设备详情<ArrowUpRight :size="14" /></a>
          </div>
        </header>
        <div class="station-monitor-readings" role="group" aria-label="设备电气读数">
          <button v-for="card in cards" :key="card.key" class="station-monitor-reading" type="button" :disabled="!available.some(item => item.id === card.id)"
            :aria-pressed="!comparison && metric?.id === card.id" @click="changeMetric(card.id)">
            <span>{{ card.label }}</span>
            <strong :class="{ 'se-warning': card.alarm }">{{ valueText(card.key, card.read) }} <small>{{ card.unit }}</small></strong>
          </button>
        </div>
        <template v-if="canReadHistory() && (available.length || branches.length)">
          <div class="se-options">
            <select aria-label="趋势指标" :value="comparison ? 'branches' : metric?.id" @change="changeMetric(($event.target as HTMLSelectElement).value)">
              <option v-for="option in available" :key="option.id" :value="option.id">{{ option.label }}</option>
              <option v-if="branches.length" value="branches">出线有功对比</option>
            </select>
            <div class="business-segments" role="group" aria-label="趋势时长">
              <button v-for="n in ranges" :key="n" type="button" :aria-pressed="hours === n" @click="changeHours(n)">{{ n === 168 ? '7 天' : n + ' 小时' }}</button>
            </div>
            <label v-if="hours !== 168">截至
              <input type="datetime-local" aria-label="趋势截止时间（北京时间）" :min="queryLocalTime(oldest + 59999)" :max="queryLocalTime(now)"
                :value="end && !outside ? queryLocalTime(end) : queryLocalTime(now)" @change="changeEnd" />
            </label>
            <button v-if="end" type="button" class="station-monitor-link" @click="updateRouteQuery({ end: null })">回到最新</button>
          </div>
          <p v-if="outside" class="station-monitor-empty">所选时段超出最近 7 天，请重新选择。</p>
          <StationElectricalHistory v-else-if="lines.length" :lines="lines" :label="label" :hours="hours" :end="end"
            :unit="comparison ? 'kW' : metric?.unit ?? ''" :station="station" :source="delivery.mode"
            :capacity="!comparison && metric?.id === 'load' ? capacity : undefined" />
          <p v-else class="station-monitor-empty" role="status">尚无可对比的出线支路。</p>
        </template>
        <p v-else class="station-monitor-empty">{{ canReadHistory() ? '此设备暂无模拟量测点。' : '当前账号无历史趋势查看权限。' }}</p>
      </section>
      <section v-if="!wide && selected && canOpen('alarms')" class="business-surface station-monitor-panel se-events">
        <header class="station-monitor-panel-head">
          <h2>设备与站级告警</h2>
          <a class="station-monitor-link" :href="routeHref('alarms', { device: selected.name })">设备告警<ArrowUpRight :size="14" /></a>
        </header>
        <p v-if="alarms.error.value || !alarms.data.value" class="station-monitor-empty">{{ alarms.pending.value ? '正在读取告警…' : '告警暂不可用' }}</p>
        <p v-else-if="!incidents.length" class="station-monitor-empty">暂无关联告警。</p>
        <div v-else class="se-incident-list">
          <a v-for="event in incidents" :key="event.id" :href="routeHref('alarms', { alarm: event.id })">
            <span>{{ event.message }}</span><span :class="{ 'se-warning': event.end == null }">{{ alarmStateLabel(event) }}</span>
            <small>{{ siteDateTime(event.start, true) }} · {{ event.pointId || '站级' }}</small>
          </a>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.se-board { min-width: 0; container-type: inline-size; }
.se-toolbar, .se-summary, .se-links, .se-options, .se-toolbar button, .se-device label {
  display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
}
.se-toolbar, .se-summary, .se-links, .se-options { color: var(--theme-text-muted); font-size: 12px; }
.se-toolbar { justify-content: space-between; margin-bottom: 8px; }
.se-toolbar strong { color: var(--theme-text); font-size: 14px; }
.se-summary, .se-links { gap: 8px 16px; }
.se-grid { display: grid; grid-template-columns: clamp(304px, 27%, 390px) minmax(0, 1fr); grid-template-rows: auto 1fr; gap: 8px; align-items: start; }
.se-grid.se-wide { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto; }
.se-device { grid-column: 2; grid-row: 1 / 3; }
.se-grid h2 { color: var(--theme-text); }
.se-grid h2 small { margin-left: 4px; color: var(--theme-text-muted); font-size: 12px; font-weight: 450; }
.se-grid .se-warning { color: var(--theme-warning); }
.se-grid .station-monitor-table :is(th, td) { padding: 8px; white-space: nowrap; text-align: end; }
.se-grid .station-monitor-table th:first-child { text-align: start; padding-left: 12px; }
.se-grid .station-monitor-table :is(th, td):last-child { padding-right: 12px; }
.se-list tbody tr { cursor: pointer; }
.se-list tbody th { position: static; }
.se-list .station-monitor-choice { font-weight: 600; }
.se-wide-table tbody th { position: sticky; left: 0; background: var(--theme-surface); }
.se-wide-table thead th:first-child { position: sticky; left: 0; background: var(--theme-surface-muted); }
.se-device .station-monitor-panel-head { padding: 12px 16px; }
.se-device h2 { font-size: 18px; }
.se-device input[type=number] { width: 88px; padding: 4px 8px; min-height: 30px; color: var(--theme-text); background: var(--theme-surface); border: 1px solid var(--theme-input-border); border-radius: var(--business-control-radius); }
.se-device .station-monitor-readings { grid-template-columns: repeat(6,minmax(0,1fr)); }
.se-device .station-monitor-reading { min-height: 76px; padding: 8px 12px; }
.se-device .station-monitor-reading strong { font-size: clamp(17px, 1.55cqw, 23px); }
.se-device .station-monitor-reading:disabled { cursor: default; }
.se-options { gap: 8px 16px; padding: 16px 16px 8px; }
.se-options label { margin-left: auto; }
.se-incident-list { max-height: 185px; overflow-y: auto; }
.se-incident-list a { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; color: var(--theme-text); padding: 8px 12px; font-size: 13px; text-decoration: none; }
.se-incident-list a:hover { background: var(--theme-row); }
.se-incident-list small { grid-column: 1 / -1; font-size: 12px; color: var(--theme-text-muted); }
@container (max-width: 1080px) {
  .se-grid { grid-template-columns: 288px minmax(0, 1fr); }
  .se-device .station-monitor-reading { padding: 8px; }
  .se-options { gap: 8px; }
  .se-options label { margin-left: 0; }
}
@container (width > 950px) {
  .se-grid:not(.se-wide):has(.se-device) { align-items: stretch; grid-template-rows: 1fr auto; }
  .se-grid:not(:has(.se-events)) .se-device { grid-row: 1; }
  .se-grid:has(.se-device) .se-directory { display: flex; flex-direction: column; contain: size; min-height: 240px; }
  .se-scroll thead { position: sticky; top: 0; z-index: 1; }
}
@container (max-width: 950px) {
  .se-grid { grid-template-columns: minmax(0, 1fr); }
  .se-device { grid-column: auto; grid-row: auto; }
  .se-list thead { position: sticky; top: 0; }
  .se-grid:not(.se-wide) .se-scroll { max-height: 200px; }
}
@container (max-width: 665px) {
  .se-toolbar .business-segments button { gap: 4px; padding-inline: 4px; }
  .se-toolbar .business-segments svg { display: none; }
  .se-device .station-monitor-readings { grid-template-columns: repeat(3,minmax(0,1fr)); }
  .se-device .station-monitor-reading { min-height: 64px; }
  .se-summary, .se-links, .se-options { gap: 8px; }
}
</style>
