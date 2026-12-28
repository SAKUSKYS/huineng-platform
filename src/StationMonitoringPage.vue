<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import './business-page.css'
import './station-monitoring.css'
import { computed, inject, nextTick, ref, type Ref } from 'vue'
import { ArrowUpRight, RotateCcw } from 'lucide-vue-next'
import StationElectricalPanel from './StationElectricalPanel.vue'
import CompareChart from './CompareChart.vue'
import OpsDialog from './OpsDialog.vue'
import type { Asset } from './assetManagement'
import type { Telemetry } from './model'
import { HOUR } from './energy'
import { siteDateTime } from './energyCalendar'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { canOpen, canReadHistory } from './permissions'
import { electricalDevices, electricalMetrics } from './stationElectrical'
import { useAlarmFeed, type AlarmEvent } from './useMonitoringFeed'
import { alarmState, alarmStateLabel, alarmStateNames } from './alarmLevels'
import { opsLocalDateTime, readOpsDateTime } from './operationsHandover'
import { currentStation, parkSite } from './siteInventory'
import { liveStationName } from './projectProfile'
import { monitoringGroups, monitoringScenarios, monitoringStatus, monitoringStep, monitoringValue, monitorEventLevels,
  stationDemoSites, stationDeviceStatus, stationMetricReading, stationMonitoringDevices, stationMonitoringEvents,
  type MonitoringDevice, type MonitoringEvent, type MonitoringGroup, type MonitoringMetric, type MonitoringScenario,
} from './stationMonitoring'
import { useRenewableAssets } from './useRenewableAssets'

defineOptions({ inheritAttrs: false })
const query = useMonitorQuery()
const directory = useRenewableAssets()
const { canRead, pending, error, refresh } = directory
const received = inject<Ref<Telemetry | undefined>>('receivedTelemetry')
const delivery = computed(() => received?.value?.delivery)
// Do not render demonstration readings while the first telemetry request is pending.
const demo = computed(() => directory.demo.value && (query.value.get('mode') === 'replay'
  || Boolean(received?.value && !delivery.value)))
function changeSource() {
  showEvent.value = undefined
  formalDetails.value = undefined
  updateRouteQuery({ mode: demo.value ? null : 'replay', tab: tab.value === 'electrical' || tab.value === 'equipment' ? null : tab.value, end: null, site: null, at: null, scenario: null, device: null,
    metric: null, kind: null, severity: null })
}
const incoming = computed(() => {
  const points = received?.value?.points ?? []
  return [['in1.u', '线电压'], ['in1.i', '进线电流'], ['in1.p', '有功功率'], ['in1.s', '开关位置']].map(([id, label]) => {
    const point = points.find(item => item.id === id)
    const value = delivery.value?.connected && received?.value?.scenario !== 'offline' && point?.quality !== 'stale' ? point?.value : null
    const text = value == null ? '—' : id === 'in1.s' ? (value ? '合位' : '分位') : String(value)
    return { label, text, unit: value == null ? '' : point?.unit, alarm: point?.quality === 'alarm' }
  })
})
const tabs = [{ id: 'equipment', name: '设备' }, { id: 'safety', name: '电气安全' },
  { id: 'environment', name: '站房环境' }, { id: 'events', name: '异常记录' }] as const
const timeZone = 'Asia/Shanghai'
const legacyAnchor = Math.floor(Date.now() / monitoringStep) * monitoringStep
const anchor = computed(() => delivery.value ? Date.parse('2026-06-18T16:00:00+08:00') : legacyAnchor)
const currentSite = computed(() => query.value.get('site') || (demo.value ? parkSite : currentStation))
const stations = computed(() => demo.value ? stationDemoSites : [{ id: currentStation, name: liveStationName, room: '当前站房' }])
const activeSite = computed(() => stations.value.find(site => site.id === currentSite.value))
const gateway = computed(() => Boolean(delivery.value && !demo.value))
const gatewayDevices = computed(() => gateway.value && received?.value ? electricalDevices(received.value) : [])
const alarmFeed = useAlarmFeed()
const alarmFilter = ref('')
const gatewayEvents = computed(() => (alarmFeed.data.value?.events ?? [])
  .filter(event => !event.pointId || gatewayDevices.value.some(device => event.pointId?.startsWith(device.id + '.')))
  .filter(event => !alarmFilter.value || alarmFilter.value === alarmState(event))
  .sort((a, b) => b.start - a.start))
function eventTrend(event: AlarmEvent) {
  if (!event.pointId || !canReadHistory()) return
  const [device, key] = event.pointId.split('.')
  const metric = electricalMetrics.find(item => item.id !== 'load' && item.keys.includes(key!))
  if (!metric) return
  const now = Date.now()
  if (event.start > now || now - event.start > 167 * HOUR) return
  return routeHref('station-monitoring', { tab: 'electrical', device, metric: metric.id, hours: 1,
    end: Math.min(event.start + HOUR / 2, now - 1000) })
}
const tab = computed(() => {
  const requested = query.value.get('tab')
  const previous = tabs.find(item => item.id === requested)
  if (previous) return previous.id
  return gateway.value ? 'electrical' : 'equipment'
})
const group = computed<MonitoringGroup>(() => tab.value === 'events' || tab.value === 'electrical' ? 'equipment' : tab.value)
const scenario = computed<MonitoringScenario>(() => {
  const value = query.value.get('scenario')
  return value === 'inspection' || value === 'offline' ? value : 'normal'
})
const requestedTime = computed(() => Number(query.value.get('at')))
const at = computed(() => requestedTime.value >= anchor.value - 24 * HOUR && requestedTime.value <= anchor.value
  ? Math.floor(requestedTime.value / monitoringStep) * monitoringStep : anchor.value)
const hours = computed(() => {
  const requested = Number(query.value.get('hours'))
  return requested === 1 || requested === 24 ? requested : 6
})
const range = computed(() => ({ start: at.value - hours.value * HOUR, end: at.value }))
const devices = computed(() => demo.value && activeSite.value ? stationMonitoringDevices(currentSite.value) : [])
const events = computed(() => demo.value && activeSite.value ? stationMonitoringEvents(currentSite.value, scenario.value, anchor.value) : [])
const currentEvents = computed(() => events.value.filter(event => event.at <= at.value))
const severity = computed(() => query.value.get('severity') ?? '')
const eventRows = computed(() => currentEvents.value.filter(event => !severity.value || event.severity === severity.value)
  .sort((a, b) => b.at - a.at))
const showEvent = ref<string>()
const activeEvent = computed(() => eventRows.value.find(event => event.id === showEvent.value))
const eventDevice = computed(() => devices.value.find(device => device.id === activeEvent.value?.deviceId))
const eventMetric = computed(() => eventDevice.value?.metrics.find(metric => metric.id === activeEvent.value?.metricId))
const closedEvent = (event: MonitoringEvent) => event.end !== null && event.end <= at.value
const activeIncidents = computed(() => currentEvents.value.filter(event => !closedEvent(event)))
const compatible = computed(() => devices.value.filter(device => device.group === group.value))
const kinds = computed(() => [...new Set(compatible.value.map(device => device.kind))])
const kind = computed(() => kinds.value.find(item => item === query.value.get('kind')) ?? '')
const visibleDevices = computed(() => compatible.value.filter(device => !kind.value || device.kind === kind.value))
const selectedDevice = computed(() => visibleDevices.value.find(device => device.id === query.value.get('device')) ?? visibleDevices.value[0])
const selectedMetric = computed(() => selectedDevice.value?.metrics.find(metric => metric.id === query.value.get('metric')) ?? selectedDevice.value?.metrics[0])
const selectedHeading = ref<HTMLElement>()
const detailsColors = ['var(--theme-chart-primary)', 'var(--theme-chart-3)', 'var(--theme-chart-2)']

function reading(device: MonitoringDevice, metric: MonitoringMetric) {
  return stationMetricReading(device, metric.id, at.value, events.value, currentSite.value)
}

function readingText(device: MonitoringDevice, metric: MonitoringMetric) {
  return monitoringValue(reading(device, metric), metric)
}

function labelWithUnit(device: MonitoringDevice, metric: MonitoringMetric) {
  const value = readingText(device, metric)
  return value === '—' || !metric.unit ? value : value + ' ' + metric.unit
}

function deviceName(id: string) { return devices.value.find(device => device.id === id)?.name ?? id }

function classify(asset: Asset): MonitoringGroup | undefined {
  const text = asset.category + ' ' + asset.name
  if (/测温|局放|剩余电流|消防电源|漏电/.test(text)) return 'safety'
  if (/水浸|烟感|温湿度|环境/.test(text)) return 'environment'
  if (/变压器|开关|配电柜|电容|补偿|微断/.test(text)) return 'equipment'
  return undefined
}

const formalAssets = computed(() => !directory.demo.value && activeSite.value && canRead.value ?
  directory.assets.value.filter(asset => asset.status !== 'retired' && classify(asset) === group.value) : [])
const associatedAsset = computed(() => selectedDevice.value && directory.assets.value.find(asset => asset.siteId === currentSite.value &&
  asset.code === selectedDevice.value?.code))
const formalDetails = ref<string>()
const formalAsset = computed(() => formalAssets.value.find(asset => asset.id === formalDetails.value))
const trendMetrics = computed(() => {
  const device = selectedDevice.value
  const metric = selectedMetric.value
  if (!device || !metric) return []
  return ['tempA', 'tempB', 'tempC'].includes(metric.id) ? device.metrics.filter(item => ['tempA', 'tempB', 'tempC'].includes(item.id)) : [metric]
})
const series = computed(() => {
  const device = selectedDevice.value
  if (!device) return []
  return trendMetrics.value.map((metric, index) => ({
    id: metric.id, name: metric.label, color: detailsColors[index % detailsColors.length], dash: ['', '7 4', '2 3'][index % 3],
    samples: Array.from({ length: hours.value * HOUR / monitoringStep + 1 }, (_, position) => {
      const time = range.value.start + position * monitoringStep
      return { time, value: stationMetricReading(device, metric.id, time, events.value, currentSite.value) }
    }),
  }))
})

const cards = computed(() => {
  const grouped = compatible.value
  const offline = grouped.filter(device => stationDeviceStatus(device, at.value, events.value) === 'connection').length
  const unstable = grouped.filter(device => ['attention', 'critical'].includes(stationDeviceStatus(device, at.value, events.value))).length
  const common = [
    { label: '有效设备 / 本组设备', value: grouped.length - offline + ' / ' + grouped.length, unit: '台' },
    { label: '异常 / 采集中断', value: unstable + ' / ' + offline, unit: '台', attention: unstable + offline > 0 },
  ]
  const descriptors = {
    equipment: [{ id: 'transformer', metric: 'load', label: '主变负载率' }, { id: 'switchgear', metric: 'contact', label: '主柜触头最高温度' }],
    safety: [{ id: 'leak', metric: 'residual', label: '主进线剩余电流' }, { id: 'fire', metric: 'active', label: '消防当前供电' }],
    environment: [{ id: 'room-climate', metric: 'roomTemp', label: '室内温度' }, { id: 'room-climate', metric: 'humidity', label: '相对湿度' }],
  }
  return [...common, ...descriptors[group.value].map(descriptor => {
    const device = devices.value.find(item => item.id === descriptor.id)
    const metric = device?.metrics.find(item => item.id === descriptor.metric)
    const value = device && metric ? readingText(device, metric) : '—'
    return { label: descriptor.label, value, unit: value === '—' ? undefined : metric?.unit, attention: false }
  })]
})

function setSite(event: Event) {
  showEvent.value = undefined
  formalDetails.value = undefined
  updateRouteQuery({ site: (event.target as HTMLSelectElement).value, at: null, device: null, metric: null, kind: null, severity: null })
}

function chooseTab(value: typeof tabs[number]['id'] | 'electrical') {
  if (tab.value === value) return
  showEvent.value = undefined
  formalDetails.value = undefined
  updateRouteQuery({ tab: value === 'equipment' && !gateway.value ? null : value, kind: null, device: null, metric: null, severity: null })
}

function setTime(event: Event) {
  const element = event.target as HTMLInputElement
  const time = readOpsDateTime(element.value)
  if (time === null || time < anchor.value - 24 * HOUR || time > anchor.value) { element.value = opsLocalDateTime(at.value); return }
  updateRouteQuery({ at: time === anchor.value ? null : time })
  const snapped = Math.floor(time / monitoringStep) * monitoringStep
  if (snapped !== time) element.value = opsLocalDateTime(snapped)
}

async function focusSelected() {
  await nextTick()
  selectedHeading.value?.focus({ preventScroll: true })
  selectedHeading.value?.scrollIntoView({ block: 'nearest' })
}

function chooseDevice(id: string) {
  updateRouteQuery({ device: id, metric: null })
  void focusSelected()
}

function viewTrend(event: MonitoringEvent) {
  const device = devices.value.find(item => item.id === event.deviceId)
  if (!device) return
  showEvent.value = undefined
  updateRouteQuery({ tab: device.group === 'equipment' ? null : device.group, kind: null, device: device.id,
    metric: event.metricId, at: event.at, severity: null }, { replace: false })
  void focusSelected()
}
</script>

<template>
  <main class="business-page station-monitoring" aria-labelledby="station-monitoring-title">
    <header class="station-monitor-heading" :class="{ 'station-gateway-heading': gateway }">
      <h1 id="station-monitoring-title">站房监测</h1>
      <div class="station-monitor-controls">
        <a v-if="canOpen('fire-monitoring')" class="button outline" href="#/fire-monitoring">消防监测<ArrowUpRight :size="14" /></a>
        <label v-if="demo || !activeSite"><span>站房</span><select :value="activeSite?.id ?? ''" aria-label="站房选择" @change="setSite">
          <option v-if="!activeSite" value="">选择站房</option>
          <option v-for="site in stations" :key="site.id" :value="site.id">{{ site.name }}</option>
        </select></label>
        <label v-if="demo"><span>运行工况</span><select :value="scenario" aria-label="运行工况"
          @change="showEvent = undefined; updateRouteQuery({ scenario: ($event.target as HTMLSelectElement).value, at: null })">
          <option v-for="(name, id) in monitoringScenarios" :key="id" :value="id">{{ name }}</option>
        </select></label>
        <span v-if="demo && activeSite" class="station-monitor-source">离线回放</span>
        <button v-if="delivery && directory.demo.value" class="button outline" type="button" @click="changeSource">
          {{ demo ? '返回站点数据' : '查看离线回放' }}
        </button>
      </div>
    </header>
    <p v-if="!activeSite" class="business-surface station-monitor-empty" role="status">所选站点暂无可显示的站房数据。</p>
    <template v-else>
      <div class="business-surface station-monitor-tabs" role="group" aria-label="站房视图">
        <button v-if="gateway" type="button" :aria-pressed="tab === 'electrical'" @click="chooseTab('electrical')">电气监盘</button>
        <button v-for="item in tabs" :key="item.id" type="button" :aria-pressed="tab === item.id" @click="chooseTab(item.id)">{{ item.name }}</button>
      </div>

      <div v-if="demo" class="station-monitor-toolbar">
        <span>{{ activeSite.room }}</span>
        <label>北京时间 <input type="datetime-local" aria-label="监测时刻（北京时间）" :value="opsLocalDateTime(at)"
          :min="opsLocalDateTime(anchor - 24 * HOUR)" :max="opsLocalDateTime(anchor)" :step="monitoringStep / 1000" @change="setTime" /></label>
        <button v-if="at !== anchor" type="button" class="button outline" @click="updateRouteQuery({ at: null })"><RotateCcw :size="14" aria-hidden="true" />回到回放起点</button>
      </div>

      <template v-if="delivery && !demo && tab === 'equipment'">
        <div class="station-monitor-toolbar">
          <strong>1 号进线</strong>
          <span v-if="delivery.mode === 'ingest'">设备上报</span>
          <span v-if="!delivery.sentAt">等待网关上报</span>
          <span v-else-if="!delivery.connected || received?.scenario === 'offline'">采集中断，暂无有效读数</span>
          <span v-else>上报于 {{ siteDateTime(delivery.sentAt) }}</span>
        </div>
        <section class="station-monitor-metrics" aria-label="进线测点">
          <article v-for="item in incoming" :key="item.label" class="business-surface station-monitor-card">
            <span>{{ item.label }}</span><strong :class="{ 'station-monitor-attention': item.alarm }">{{ item.text }}<small v-if="item.unit">{{ item.unit }}</small></strong>
          </article>
        </section>
      </template>
      <section v-if="gateway && tab === 'safety' && gatewayDevices.length" class="business-surface station-monitor-panel">
        <header class="station-monitor-panel-head">
          <h2>测温与电能质量</h2>
          <span v-if="delivery?.mode === 'ingest'" class="station-monitor-source">设备上报</span>
        </header>
        <div class="station-monitor-table-scroll" role="region" aria-label="电气安全读数" tabindex="0">
          <table class="station-monitor-table station-gateway-table">
            <thead><tr><th>设备</th><th>状态</th><th>设备温度 (℃)</th><th>电流畸变率 (%)</th><th>电压畸变率 (%)</th><th>电流不平衡度 (%)</th><th>电压不平衡度 (%)</th></tr></thead>
            <tbody><tr v-for="device in gatewayDevices" :key="device.id">
              <th scope="row">{{ device.name }}</th><td>{{ device.status }}</td>
              <td v-for="key in ['temp', 'thdi', 'thdu', 'unbi', 'unbu']" :key="key">
                <a v-if="device.points.has(key) && canReadHistory()" class="station-monitor-link"
                  :href="routeHref('station-monitoring', { tab: 'electrical', device: device.id, metric: key })">
                  {{ device.read(key) ?? '—' }}<span v-if="device.alarm(key)" class="station-monitor-status" data-status="critical">越限</span>
                </a>
                <template v-else>{{ device.read(key) ?? '—' }}</template>
              </td>
            </tr></tbody>
          </table>
        </div>
      </section>
      <StationElectricalPanel v-if="received && delivery && tab === 'electrical'" :key="delivery.gatewayId"
        :frame="received" :delivery="delivery" />
      <section v-else-if="gateway && tab === 'events'" class="business-surface station-monitor-panel">
        <header class="station-monitor-panel-head">
          <h2>{{ delivery?.mode === 'simulation' ? '网关告警' : '配电告警' }}</h2>
          <select v-if="canOpen('alarms')" v-model="alarmFilter" aria-label="告警状态">
            <option value="">全部状态</option>
            <option v-for="(label, state) in alarmStateNames" :key="state" :value="state">{{ label }}</option>
          </select>
        </header>
        <p v-if="!canOpen('alarms')" class="station-monitor-empty">当前账号无告警查看权限。</p>
        <p v-else-if="alarmFeed.error.value || !alarmFeed.data.value" class="station-monitor-empty">{{ alarmFeed.pending.value ? '正在读取告警…' : '告警暂不可用' }}</p>
        <div v-else-if="gatewayEvents.length" class="station-monitor-table-scroll" role="region" aria-label="网关告警记录" tabindex="0">
          <table class="station-monitor-table station-gateway-table">
            <thead><tr><th>告警</th><th>设备</th><th>发生时间</th><th>状态 / 结束时间</th><th>追溯</th></tr></thead>
            <tbody><tr v-for="event in gatewayEvents" :key="event.id">
              <th scope="row"><a class="station-monitor-link" :href="routeHref('alarms', { alarm: event.id })">{{ event.message }}</a></th>
              <td>{{ event.device }}</td><td>{{ siteDateTime(event.start, true) }}</td>
              <td>{{ alarmStateLabel(event) }}<template v-if="event.end != null"> · {{ siteDateTime(event.end, true) }}</template></td>
              <td><a v-if="eventTrend(event)" class="station-monitor-link" :href="eventTrend(event)">事发趋势</a>
                <a v-else class="station-monitor-link" :href="routeHref('alarms', { alarm: event.id })">告警详情</a></td>
            </tr></tbody>
          </table>
        </div>
        <p v-else class="station-monitor-empty">暂无匹配告警。</p>
      </section>
      <template v-else-if="demo && tab !== 'events'">
        <section class="station-monitor-metrics" :aria-label="monitoringGroups[group] + '摘要'">
          <article v-for="card in cards" :key="card.label" class="business-surface station-monitor-card">
            <span>{{ card.label }}</span><strong :class="{ 'station-monitor-attention': card.attention }">{{ card.value }}<small v-if="card.unit">{{ card.unit }}</small></strong>
          </article>
        </section>
        <div class="station-monitor-grid">
          <section class="business-surface station-monitor-panel" aria-labelledby="station-monitor-device-list">
            <header class="station-monitor-panel-head">
              <h2 id="station-monitor-device-list">{{ monitoringGroups[group] }}列表</h2>
              <select :key="group + currentSite" :value="kind" aria-label="监测设备类别筛选"
                @change="updateRouteQuery({ kind: ($event.target as HTMLSelectElement).value || null, device: null, metric: null })">
                <option value="">全部类别</option><option v-for="type in kinds" :key="type" :value="type">{{ type }}</option>
              </select>
            </header>
            <div v-if="visibleDevices.length" class="station-monitor-table-scroll" role="region" aria-label="站房设备列表" tabindex="0">
              <table class="station-monitor-table">
                <thead><tr><th scope="col">设备 / 位置</th><th scope="col">主指标</th><th scope="col">状态</th></tr></thead>
                <tbody><tr v-row-selection v-for="device in visibleDevices" :key="device.id" :data-monitor-device="device.id" :data-selected="selectedDevice?.id === device.id">
                  <th scope="row"><button type="button" data-row-select class="station-monitor-choice" :aria-pressed="selectedDevice?.id === device.id"
                    @click="chooseDevice(device.id)">{{ device.name }}</button>
                    <small>{{ device.location }}</small></th>
                  <td>{{ labelWithUnit(device, device.metrics[0]) }}<small>{{ device.metrics[0].label }}</small></td>
                  <td><span class="station-monitor-status" :data-status="stationDeviceStatus(device, at, events)">{{ monitoringStatus[stationDeviceStatus(device, at, events)] }}</span></td>
                </tr></tbody>
              </table>
            </div>
            <p v-else class="station-monitor-empty">本组没有监测设备。</p>
          </section>

          <section v-if="selectedDevice" class="business-surface station-monitor-panel" aria-labelledby="station-monitor-selected-title">
            <header class="station-monitor-panel-head">
              <div class="station-monitor-device-heading"><h2 id="station-monitor-selected-title" ref="selectedHeading" tabindex="-1">{{ selectedDevice.name }}</h2>
                <span>{{ selectedDevice.code }} · {{ selectedDevice.spec }}</span></div>
              <a v-if="associatedAsset && canRead" class="station-monitor-link"
                :href="routeHref('asset-management', { site: currentSite, asset: associatedAsset.id, q: associatedAsset.code })">
                资产档案 <ArrowUpRight :size="13" aria-hidden="true" /></a>
            </header>
            <div class="station-monitor-readings" role="group" aria-label="设备测点">
              <button v-for="metric in selectedDevice.metrics" :key="metric.id" type="button" class="station-monitor-reading"
                :aria-pressed="selectedMetric?.id === metric.id" :aria-label="'查看' + metric.label + '趋势'"
                @click="updateRouteQuery({ metric: metric.id })">
                <span>{{ metric.label }}</span><strong>{{ readingText(selectedDevice, metric) }}
                  <small v-if="reading(selectedDevice, metric) !== null && metric.unit">{{ metric.unit }}</small></strong>
              </button>
            </div>
            <div class="station-monitor-trend-head">
              <span>{{ trendMetrics.length > 1 ? '分相测温趋势' : (selectedMetric?.label ?? '设备') + '趋势' }}</span>
              <div class="business-segments" role="group" aria-label="站房趋势时长">
                <button v-for="period in [1, 6, 24]" :key="period" type="button" :aria-pressed="hours === period"
                  @click="updateRouteQuery({ hours: period === 6 ? null : period })">{{ period }} 小时</button>
              </div>
            </div>
            <div v-if="trendMetrics.length > 1 || selectedMetric?.states" class="station-monitor-legend">
              <template v-if="trendMetrics.length > 1">
                <span v-for="line in series" :key="line.id"><i :style="{ background: line.color }" />{{ line.name }}</span>
              </template>
              <template v-else><span v-for="(label, code) in selectedMetric?.states" :key="code">{{ code }} · {{ label }}</span></template>
            </div>
            <CompareChart v-if="selectedMetric" class="station-monitor-plot" :series="series" :hours="hours" :window="range"
              :time-zone="timeZone" :sample-interval="monitoringStep" :unit="selectedMetric.states ? '状态' : selectedMetric.unit"
              :label="selectedDevice.name + '历史曲线'" empty="当前时段无有效采样" />
            <p class="station-monitor-period">{{ siteDateTime(range.start).slice(5) }} 至 {{ siteDateTime(range.end).slice(5) }} · 5 分钟采样</p>
          </section>
        </div>
      </template>

      <section v-else-if="demo" class="business-surface station-monitor-panel" aria-labelledby="station-monitor-event-list">
        <header class="station-monitor-panel-head">
          <div class="station-monitor-device-heading"><h2 id="station-monitor-event-list">异常记录</h2><span>{{ activeIncidents.length }} 项在报</span></div>
          <select :value="severity" aria-label="异常级别筛选"
            @change="updateRouteQuery({ severity: ($event.target as HTMLSelectElement).value || null })">
            <option value="">全部级别</option><option v-for="(name, id) in monitorEventLevels" :key="id" :value="id">{{ name }}</option>
          </select>
        </header>
        <div v-if="eventRows.length" class="station-monitor-table-scroll" role="region" aria-label="站房异常列表" tabindex="0">
          <table class="station-monitor-table" data-events>
            <thead><tr><th scope="col">异常 / 设备</th><th scope="col">级别</th><th scope="col">发生时间</th><th scope="col">恢复时间 / 状态</th></tr></thead>
            <tbody><tr v-for="event in eventRows" :key="event.id" :data-monitor-event="event.id">
              <th scope="row"><button type="button" class="station-monitor-link detail-link" data-quiet
                @click="showEvent = event.id">{{ event.title }}</button><small>{{ deviceName(event.deviceId) }}</small></th>
              <td><span class="station-monitor-status" :data-status="event.severity">{{ monitorEventLevels[event.severity] }}</span></td>
              <td class="station-monitor-time">{{ siteDateTime(event.at) }}</td>
              <td class="station-monitor-time">{{ closedEvent(event) ? siteDateTime(event.end!) + ' 恢复' : '未恢复' }}</td>
            </tr></tbody>
          </table>
        </div>
        <p v-else class="station-monitor-empty" role="status">暂无匹配事件。</p>
      </section>

      <section v-else class="business-surface station-monitor-panel" aria-labelledby="station-monitor-formal-title">
        <header class="station-monitor-panel-head">
          <h2 id="station-monitor-formal-title">{{ tab === 'events' ? '站房异常记录' : monitoringGroups[group] + '档案' }}</h2>
        </header>
        <p v-if="tab === 'events'" class="station-monitor-empty" role="status">本站暂无站房监测事件。</p>
        <p v-else-if="directory.demo.value" class="station-monitor-empty" role="status">
          {{ ({ equipment: '绕组温度、触头温度及补偿柜状态', safety: '剩余电流、局放及消防电源', environment: '温湿度、水浸及烟感' })[group] }}未接入。
        </p>
        <p v-else-if="pending" class="station-monitor-empty" role="status">正在读取档案…</p>
        <p v-else-if="error" class="station-monitor-empty" role="alert">{{ error }} <button type="button" class="button outline" @click="refresh">重新读取</button></p>
        <p v-else-if="!canRead" class="station-monitor-empty" role="status">当前账号没有设备档案查看权限。</p>
        <p v-else-if="!formalAssets.length" class="station-monitor-empty" role="status">本站暂无本类设备档案。</p>
        <div v-if="tab !== 'events' && formalAssets.length" class="station-monitor-table-scroll" role="region" aria-label="正式站房设备档案" tabindex="0">
          <table class="station-monitor-table">
            <thead><tr><th scope="col">资产名称 / 编号</th><th scope="col">类别</th><th scope="col">遥测状态</th></tr></thead>
            <tbody><tr v-for="asset in formalAssets" :key="asset.id">
              <th scope="row"><button type="button" class="station-monitor-link detail-link" @click="formalDetails = asset.id">
                {{ asset.name }}<ArrowUpRight :size="13" aria-hidden="true" /></button><small>{{ asset.code }}</small></th>
              <td>{{ asset.category }}</td><td>未接入</td>
            </tr></tbody>
          </table>
        </div>
      </section>
    </template>

    <OpsDialog v-if="activeEvent && eventDevice" title="异常详情" :subtitle="activeEvent.title" @close="showEvent = undefined">
      <dl class="ops-grid">
        <div><dt>设备</dt><dd>{{ eventDevice.name }}</dd></div>
        <div><dt>监测点</dt><dd>{{ eventMetric?.label ?? '—' }}</dd></div>
        <div><dt>发生时间（北京时间）</dt><dd>{{ siteDateTime(activeEvent.at) }}</dd></div>
        <div><dt>恢复时间</dt><dd>{{ closedEvent(activeEvent) ? siteDateTime(activeEvent.end!) : '未恢复' }}</dd></div>
        <div><dt>触发读数</dt><dd>{{ eventMetric ? monitoringValue(activeEvent.value ?? null, eventMetric) : '—' }}
          <small v-if="eventMetric?.unit && activeEvent.value !== undefined">{{ eventMetric.unit }}</small></dd></div>
        <div><dt>数据来源</dt><dd>站房工况回放</dd></div>
      </dl>
      <div class="ops-form-actions"><button type="button" class="ops-button ops-primary" @click="viewTrend(activeEvent)">查看设备趋势</button></div>
    </OpsDialog>
    <OpsDialog v-else-if="formalAsset" title="本站设备档案" :subtitle="formalAsset.name + ' · ' + formalAsset.code" @close="formalDetails = undefined">
      <dl class="ops-grid">
        <div><dt>设备类别</dt><dd>{{ formalAsset.category }}</dd></div><div><dt>责任人</dt><dd>{{ formalAsset.owner || '—' }}</dd></div>
        <div><dt>关联设备</dt><dd>{{ directory.devices.value.find(device => device.id === formalAsset?.deviceId)?.name ?? formalAsset.deviceId ?? '未关联' }}</dd></div>
        <div><dt>遥测</dt><dd>未接入</dd></div>
      </dl>
      <div class="ops-form-actions"><a class="ops-button" :href="routeHref('asset-management', { site: currentSite, asset: formalAsset.id, q: formalAsset.code })">查看资产台账</a></div>
    </OpsDialog>
  </main>
</template>

<style scoped>
.station-gateway-heading { display: flex; justify-content: space-between; }
.station-gateway-table :is(th, td) { white-space: nowrap; }
.station-gateway-table td { font-variant-numeric: tabular-nums; }
</style>
