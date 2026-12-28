<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { sourceBadge } from './readingEvidence'
import SearchHit from './SearchHit.vue'
import './business-page.css'
import './power-quality.css'
import { computed, inject, nextTick, ref, toRef, watch, type Ref } from 'vue'
import { ArrowLeft, ArrowRight, Download, Pause, Play, Search } from 'lucide-vue-next'
import PqAdvancedAnalysis from './PqAdvancedAnalysis.vue'
import { defineAsyncPage } from './asyncPage'
import PqTrendChart from './PqTrendChart.vue'
import PqSpectrumChart from './PqSpectrumChart.vue'
import { downloadReportCsv } from './energy'
import type { Point, Telemetry } from './model'
import { followReturn, returnHref, routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { allows } from './permissions'
import { powerQualityEvents, powerQualityLinePairs, powerQualityModels, powerQualityPhases,
  powerQualityReplay, powerQualityReplayIndex, powerQualitySampleCount, powerQualitySampleInterval, powerQualityStation, powerQualityTrend,
  type PqEvent, type PqMetric, type PqModel, type PqPhaseValues, type PqTrendSample } from './powerQuality'
import { pqTargets, usePqSiteTrend } from './usePqSiteTrend'
import { usePqReportStation } from './usePqReportStation'
import { pqSiteReportStep } from './powerQualityReports'
import { inventoryBridgeUrl, useInventoryBridge } from './useInventoryBridge'
import { parkSite } from './siteInventory'
import { stationName } from './projectProfile'
import { hasCurrentStationAccess } from './siteScope'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean }>()
const ComtradeViewer = defineAsyncPage(() => import('./ComtradeViewer.vue'))
const query = useMonitorQuery('power-quality')
const { frame, snapshot: inventory, request, enabled: bridgeEnabled, state: bridgeState } = useInventoryBridge()
const received = inject<Ref<Telemetry | undefined>>('receivedTelemetry')
const delivery = computed(() => received?.value?.delivery)
const mode = computed(() => {
  const requestedMode = query.value.get('mode')
  if (requestedMode === 'replay' || requestedMode === 'site' || requestedMode === 'comtrade') return requestedMode
  return received?.value && !delivery.value ? 'replay' : 'site'
})
const replay = computed(() => mode.value === 'replay')
const sourceLabel = computed(() => replay.value ? '波形回放' : !delivery.value ? '本地数据'
  : delivery.value.mode === 'ingest' ? '设备上报' : '网关生成')
const model = computed<PqModel>({
  get: () => powerQualityModels.find(model => model === query.value.get('replayModel')) ?? powerQualityModels[0],
  set: value => updateRouteQuery({ replayModel: value }, { replace: true }),
})
const requested = computed(() => ({ site: query.value.get('site'), device: query.value.get('device'), model: query.value.get('model') }))
const hasArchiveContext = computed(() => Boolean(requested.value.site && requested.value.device && requested.value.model))
const site = computed(() => bridgeEnabled.value ? inventory.value?.sites.find(row => row.id === requested.value.site) : undefined)
const device = computed(() => site.value?.devices.find(row => row.id === requested.value.device && row.role === 'device' &&
  row.modelId === requested.value.model && powerQualityModels.some(model => model === row.modelId)))
const direct = computed(() => delivery.value && !requested.value.site && !requested.value.device && !requested.value.model)
const bound = computed(() => hasCurrentStationAccess() && (direct.value ||
  (site.value?.id === parkSite && device.value?.id === 'LOCAL-PARK-DEV-IN1' && device.value.telemetryDeviceCode === 'in1')))
const sourcePoints = computed(() => bound.value && !props.telemetryError && (!delivery.value || delivery.value.connected)
  ? props.points.filter(point => point.id.startsWith('in1.')) : [])
const stationReading = computed(() => powerQualityStation(sourcePoints.value, props.timestamp, delivery.value?.mode === 'ingest', Boolean(delivery.value)))
const stationStatus = computed(() => {
  if (!hasCurrentStationAccess()) return '站点访问受限'
  if (delivery.value && bound.value) return ['1 号进线', sourceBadge(sourceLabel.value)].filter(Boolean).join(' · ')
  if (!received?.value && !hasArchiveContext.value) return '当前采集站'
  return !device.value ? '设备档案' : !bound.value ? '待接入' : stationReading.value.time !== null ? '已关联本机采集源' : '暂无有效采集数据'
})
const stationReason = computed(() => {
  if (!hasCurrentStationAccess()) return '当前账号没有本站访问权限。'
  if (!received?.value && !hasArchiveContext.value) return props.telemetryError ? '站点采集服务不可用。' : '等待读取站点数据。'
  if (delivery.value && bound.value) {
    if (!delivery.value.sentAt) return '等待网关上报。'
    if (!delivery.value.connected || props.telemetryError) return '采集中断，暂无有效读数。'
    return stationReading.value.time === null ? '暂无有效进线读数。' : ''
  }
  if (!hasArchiveContext.value) return '从站点总览的 YQK-9200 或 YQK-9200B 设备档案进入站点数据。'
  if (!device.value) return bridgeEnabled.value && bridgeState.value === 'loading' ? '正在读取本站点设备档案。' : '当前设备档案不可用，或对应型号已变更。'
  if (!bound.value) return '设备已建档，完成采集绑定后可查看读数。'
  if (props.telemetryError || (props.timestamp && stationReading.value.time === null)) return '本站点采集离线，暂无有效读数。'
  if (!props.timestamp) return '等待' + stationName + '采集。'
  return stationName + '目前采集线电压、三相电流和总有功功率。'
})
const initialPosition = 8 * 60 + 24
const index = ref(initialPosition)
const playing = ref(false)
const stationPickedTime = ref<number>()
const replayMetric = ref<PqMetric>('voltage')
const stationMetric = ref<PqMetric>('activePower')
const metric = computed({
  get: () => (replay.value ? replayMetric : stationMetric).value,
  set: value => { (replay.value ? replayMetric : stationMetric).value = value },
})
const selectedEvent = ref(powerQualityEvents.find(event => event.sampleIndex === initialPosition)?.id)
const tabs = [
  { id: 'trend', label: '质量趋势' },
  { id: 'spectrum', label: '谐波频谱' },
  { id: 'phase', label: '三相数据' },
  { id: 'events', label: '事件记录' },
  { id: 'harmonics', label: '谐波报表' },
  { id: 'imbalance', label: '三相不平衡' },
  { id: 'assessment', label: '周期评估' },
] as const
type PqTab = typeof tabs[number]['id']
const replayTab = ref<PqTab>('trend')
const canReadHistory = computed(() => allows('analysis.view'))
const offeredTabs = computed(() => replay.value ? tabs : canReadHistory.value ? [tabs[0], ...tabs.slice(4)] : tabs.slice(0, 1))
const activeTab = computed(() => offeredTabs.value.find(tab => tab.id === query.value.get('tab'))?.id ?? 'trend')
const analysisKind = computed(() => activeTab.value === 'harmonics' || activeTab.value === 'imbalance' || activeTab.value === 'assessment' ? activeTab.value : undefined)
const tabList = ref<HTMLElement>()
const hasOpenedSpectrum = ref(false)
const selectedSnapshot = computed(() => replay.value ? powerQualityReplay(index.value) : stationReading.value)
const pickedTime = computed<number | undefined>({
  get: () => replay.value ? selectedSnapshot.value.time ?? undefined : stationPickedTime.value,
  set(value) {
    if (!replay.value) stationPickedTime.value = value
    else if (value !== undefined) seek(powerQualityReplayIndex(value))
  },
})
const basic: PqMetric[] = ['activePower', 'voltage', 'current']
const extended: PqMetric[] = ['frequency','powerFactor','voltageThd','currentThd','voltageUnbalance','currentUnbalance','reactivePower','apparentPower']
const stationMetrics = computed(() => delivery.value ? [...basic, ...extended.filter(key =>
  sourcePoints.value.some(point => point.id === pqTargets[key]?.total))] : basic)
watch(stationMetrics, options => { if (!options.includes(stationMetric.value)) stationMetric.value='activePower' })
const stationMetricDefinitions = {
  voltageThd: { label:'电压 THD', unit:'%', keys:['total'] },
  currentThd: { label:'电流 THD', unit:'%', keys:['total'] },
  activePower: { label: '总有功功率', unit: 'kW', keys: ['total'] },
  voltage: { label: '线电压', unit: 'kV', keys: ['total'] },
  current: { label: '电流', unit: 'A', keys: [...powerQualityPhases, 'total'], totalLabel: '电流（进线）' },
}
const stationTrend = usePqSiteTrend(computed(() => mode.value === 'site' && activeTab.value === 'trend' && canReadHistory.value &&
  stationReading.value.time !== null), metric, toRef(props, 'points'))
const stationReports = usePqReportStation(computed(() => {
  const section = analysisKind.value
  return mode.value === 'site' && canReadHistory.value && bound.value && stationReading.value.time !== null &&
    (section === 'imbalance' || section === 'assessment' || section === 'harmonics' && Boolean(delivery.value)) ? section : ''
}), toRef(props, 'points'), computed(() => Boolean(delivery.value)))
const trend = computed(() => {
  if (replay.value) return powerQualityTrend(metric.value)
  const rows = stationTrend.samples.value
  if (!delivery.value) return rows
  const measured = (row: PqTrendSample) => Object.values(row.values).some(Number.isFinite)
  // Keep internal gaps. Empty query boundaries are not observed sample times.
  const first = rows.findIndex(measured)
  if (first === -1) return []
  let last = rows.length - 1
  while (last > first && !measured(rows[last])) last--
  return rows.slice(first, last + 1)
})
const events = computed(() => replay.value ? [...powerQualityEvents] : [])
const eventKinds = { 'voltage-sag': '电压暂降', 'voltage-swell': '电压暂升', 'voltage-interruption': '短时中断', 'harmonic-distortion': '谐波变化' }
const eventKind = ref<PqEvent['kind'] | ''>('')
const eventSearch = ref('')
const visibleEvents = computed(() => {
  const term = eventSearch.value.trim().toLocaleLowerCase('zh-CN')
  return events.value.filter(event => (!eventKind.value || event.kind === eventKind.value) &&
    `${event.label} ${event.phase ?? '三相'} ${event.detail}`.toLocaleLowerCase('zh-CN').includes(term))
})
const activeEvent = computed(() => powerQualityEvents.find(event => event.id === selectedEvent.value))
const filteredActiveEvent = computed(() => activeEvent.value && !visibleEvents.value.includes(activeEvent.value) ? activeEvent.value : undefined)
const showTrend = computed(() => replay.value || (canReadHistory.value && stationReading.value.time !== null))
const showWorkspace = computed(() => showTrend.value || canReadHistory.value && Boolean(analysisKind.value))
const trendEmpty = computed(() => replay.value ? '此时段暂无回放读数。' : '本机采集源暂无该指标的有效历史。')
const fromSite = computed(() => returnHref(query.value.get('from'), 'sites') ?? routeHref('sites', { site: requested.value.site, device: requested.value.device }))

const siteTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const siteClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const precision = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const displayTime = (value: number | null) => value === null ? '—' : siteTime.format(value)
const display = (value: number | null, places = 2) => value === null ? '—' : (places === 3 ? precision : number).format(value)
const phaseMetrics: { key: keyof PqPhaseValues; label: string; unit: string; places?: number }[] = [
  { key: 'voltage', label: '相电压', unit: 'kV', places: 3 }, { key: 'current', label: '相电流', unit: 'A' },
  { key: 'activePower', label: '有功功率', unit: 'kW' }, { key: 'reactivePower', label: '无功功率', unit: 'kvar' },
  { key: 'powerFactor', label: '功率因数', unit: '', places: 3 },
  { key: 'voltageThd', label: '电压 THD', unit: '%' }, { key: 'currentThd', label: '电流 THD', unit: '%' },
]
function average(values: (number | null)[]) {
  return values.every((value): value is number => value !== null) ? values.reduce((sum, value) => sum + value, 0) / values.length : null
}

function peakPhase(key: 'voltageThd' | 'currentThd') {
  const values = powerQualityPhases.flatMap(phase => selectedSnapshot.value.phases[phase][key] ?? [])
  return values.length ? Math.max(...values) : null
}

const indicators = computed(() => {
  const data = selectedSnapshot.value
  const primary = [
    { label: '线电压', value: data.lineVoltageMeasured ?? average(powerQualityLinePairs.map(pair => data.lineVoltage[pair])), unit: 'kV', places: 3 },
    { label: replay.value ? '电流' : '进线电流', value: data.lineCurrentMeasured ?? (replay.value ? average(powerQualityPhases.map(phase => data.phases[phase].current)) : null), unit: 'A' },
    { label: '总有功功率', value: data.activePowerTotal, unit: 'kW' },
  ]
  if (!replay.value) return [...primary, ...powerQualityPhases.map(phase => ({ label: `${phase} 相电流`, value: data.phases[phase].current, unit: 'A', places: 2 }))]
  return [...primary,
    { label: '频率', value: data.frequency, unit: 'Hz' },
    { label: '电压 THD 最高相', value: peakPhase('voltageThd'), unit: '%' },
    { label: '电流 THD 最高相', value: peakPhase('currentThd'), unit: '%' },
  ]
})

const qualityReadings = computed(() => {
  const s = stationReading.value
  const rows: { id: PqMetric; label: string; unit: string; value: number | null | undefined; places?: number }[] = [
    {id:'frequency',label:'频率',unit:'Hz',value:s.frequency,places:3},
    {id:'powerFactor',label:'功率因数',unit:'',value:s.powerFactorTotal,places:3},
    {id:'voltageThd',label:'电压 THD',unit:'%',value:s.voltageThdTotal},
    {id:'currentThd',label:'电流 THD',unit:'%',value:s.currentThdTotal},
    {id:'voltageUnbalance',label:'电压不平衡度',unit:'%',value:s.voltageUnbalance},
    {id:'currentUnbalance',label:'电流不平衡度',unit:'%',value:s.currentUnbalance},
  ]
  return rows.filter(row => stationMetrics.value.includes(row.id))
})
function pickTrend(target: PqMetric) {
  if (!canReadHistory.value) return
  stationMetric.value=target
  stationPickedTime.value=undefined
  selectTab('trend')
}
function seek(position: number) {
  playing.value = false
  index.value = position
  if (!powerQualityEvents.some(event => event.id === selectedEvent.value && powerQualityReplayIndex(event.peakTime) === position)) selectedEvent.value = undefined
}

function togglePlayback() {
  if (!playing.value && index.value >= powerQualitySampleCount - 1) index.value = 0
  playing.value = !playing.value
  if (playing.value) selectedEvent.value = undefined
}

function setMode(value: 'replay' | 'site' | 'comtrade') {
  if (mode.value === value) return
  const target = value === 'site' ? analysisKind.value : value === 'replay' ? replayTab.value : null
  updateRouteQuery({ mode: value, tab: target === 'trend' ? null : target ?? null })
}

watch(mode, () => {
  playing.value = false
})
watch([activeTab, replay], ([tab, isReplay]) => {
  if (isReplay) replayTab.value = tab
  if (tab === 'spectrum') hasOpenedSpectrum.value = true
  if (analysisKind.value) playing.value = false
}, { immediate: true })
watch(() => device.value?.id, () => { stationPickedTime.value = undefined })
watch(playing, (running, _, cleanup) => {
  if (!running) return
  const timer = window.setInterval(() => {
    index.value++
    if (index.value >= powerQualitySampleCount - 1) playing.value = false
  }, 850)
  cleanup(() => window.clearInterval(timer))
})

function openEvent(id: string, fromRecord = false) {
  if (!replay.value) return
  const event = powerQualityEvents.find(row => row.id === id)
  if (!event) return
  replayMetric.value = event.kind === 'harmonic-distortion' ? 'currentThd' : 'voltage'
  seek(powerQualityReplayIndex(event.peakTime))
  selectedEvent.value = event.id
  if (fromRecord) selectTab('trend', true)
}

function selectTab(tab: PqTab, focus = false) {
  if (!offeredTabs.value.some(item => item.id === tab)) return
  updateRouteQuery({ tab: tab === 'trend' ? null : tab })
  if (focus) void nextTick(() => tabList.value?.querySelector<HTMLElement>('#pq-tab-' + tab)?.focus({ preventScroll: true }))
}

function navigateTabs(event: KeyboardEvent) {
  const index = offeredTabs.value.findIndex(tab => tab.id === activeTab.value)
  const count = offeredTabs.value.length
  const target = { ArrowLeft: (index - 1 + count) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 }[event.key]
  if (target === undefined) return
  event.preventDefault()
  const tab = offeredTabs.value[target]
  if (tab) selectTab(tab.id, true)
}

function exportTrend(samples: readonly PqTrendSample[], keys: readonly string[], label: string, unit: string) {
  if ((!replay.value && !canReadHistory.value) || !samples.length) return
  const deviceModel = replay.value ? model.value : device.value?.modelId ?? ''
  downloadReportCsv([
    ['数据来源', '型号', '时间（UTC+8）', '指标', '单位', ...keys.map(key => key === 'total' ? '汇总' : key)],
    ...samples.map(row => [sourceLabel.value, deviceModel, displayTime(row.time), label, unit, ...keys.map(key => row.values[key] ?? null)]),
  ], `电能质量-${sourceLabel.value}-${deviceModel}-${label}.csv`)
}

function exportEvents() {
  if (!replay.value || !visibleEvents.value.length) return
  downloadReportCsv([
    ['数据来源', '型号', '开始时间（UTC+8）', '结束时间（UTC+8）', '类型', '相别', '代表读数', '单位', '说明'],
    ...visibleEvents.value.map(event => ['波形回放', model.value, displayTime(event.time), displayTime(event.endTime), eventKinds[event.kind], event.phase ?? '三相', event.peak, event.unit, event.detail]),
  ], `电能质量-波形回放-${model.value}-事件.csv`)
}
</script>

<template>
  <main class="business-page pq-page" aria-labelledby="pq-title" :data-pq-mode="mode">
    <header class="pq-heading">
      <h1 id="pq-title">电能质量</h1>
      <div class="pq-source" role="group" aria-label="电能质量数据来源">
        <button type="button" :aria-pressed="replay" @click="setMode('replay')">波形回放</button>
        <button type="button" :aria-pressed="mode === 'site'" @click="setMode('site')">站点数据</button>
        <button type="button" :aria-pressed="mode === 'comtrade'" @click="setMode('comtrade')">离线录波</button>
      </div>
    </header>
    <ComtradeViewer v-if="mode === 'comtrade'" />
    <template v-else>
    <iframe v-if="bridgeEnabled && hasArchiveContext" :src="inventoryBridgeUrl" ref="frame" hidden tabindex="-1" aria-hidden="true"
      title="站点档案同步" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" @load="request" />
    <div v-if="replay" class="business-surface pq-replay">
      <label class="pq-field"><span>型号</span><select v-model="model" aria-label="回放型号"><option v-for="item in powerQualityModels" :key="item">{{ item }}</option></select></label>
      <button type="button" class="pq-control pq-play" :disabled="Boolean(analysisKind)" @click="togglePlayback"><Pause v-if="playing" :size="15" :stroke-width="1.5" aria-hidden="true" /><Play v-else :size="15" :stroke-width="1.5" aria-hidden="true" />{{ playing ? '暂停' : '播放' }}</button>
      <label class="pq-timeline"><span class="sr-only">回放定位</span><input type="range" min="0" :max="powerQualitySampleCount - 1" :value="index"
        :style="{ '--pq-progress': index * 100 / (powerQualitySampleCount - 1) + '%' }"
        aria-label="回放定位" :aria-valuetext="displayTime(selectedSnapshot.time)" @input="seek(Number(($event.target as HTMLInputElement).value))" /></label>
      <div class="pq-timestamp"><time data-pq-time :datetime="new Date(selectedSnapshot.time ?? 0).toISOString()">{{ displayTime(selectedSnapshot.time) }}</time><span>UTC+8</span></div>
    </div>
    <section v-else class="business-surface pq-station-status" aria-label="站点采集状态">
      <div>
        <div class="pq-station-label"><strong>{{ stationStatus }}</strong><span v-if="device && site" class="pq-mode-note">{{ site.name }} / {{ device.name }} · {{ device.modelId }}</span></div>
        <p v-if="stationReason">{{ stationReason }}</p>
        <p v-if="!canReadHistory">当前账号没有历史分析查看权限。</p>
      </div>
      <div class="pq-station-actions">
        <time v-if="stationReading.time" data-pq-time :datetime="new Date(stationReading.time).toISOString()">采集于 {{ displayTime(stationReading.time) }}</time>
        <a v-if="hasArchiveContext" class="pq-control" :href="fromSite" @click="followReturn($event, fromSite)"><ArrowLeft :size="14" :stroke-width="1.5" aria-hidden="true" />返回设备档案</a>
        <a v-else class="pq-control" href="#/sites">站点总览<ArrowRight :size="14" :stroke-width="1.5" aria-hidden="true" /></a>
      </div>
    </section>

    <section v-if="replay || stationReading.time !== null" class="business-surface pq-indicators" aria-label="电能质量关键指标">
      <article v-for="indicator in indicators" :key="indicator.label"><span>{{ indicator.label }}</span>
        <div><strong>{{ display(indicator.value, indicator.places) }}</strong><small>{{ indicator.unit }}</small></div>
      </article>
    </section>

    <section v-if="!replay && qualityReadings.length && stationReading.time" class="business-surface pq-quality-readings" aria-label="进线质量读数">
      <button v-for="row in qualityReadings" :key="row.id" type="button" :disabled="!canReadHistory" :aria-pressed="metric===row.id && activeTab==='trend'" @click="pickTrend(row.id)">
        <span>{{ row.label }}</span><b>{{ display(row.value ?? null, row.places) }} <small>{{ row.unit }}</small></b>
      </button>
    </section>

    <section v-if="showWorkspace" class="business-surface pq-workspace" aria-label="电能质量分析">
      <div v-if="replay || canReadHistory" ref="tabList" class="pq-tabs" role="tablist" aria-label="分析内容" @keydown="navigateTabs">
        <button v-for="tab in offeredTabs" :id="'pq-tab-' + tab.id" :key="tab.id" type="button" role="tab"
          :aria-selected="activeTab === tab.id" :aria-controls="'pq-panel-' + tab.id" :tabindex="activeTab === tab.id ? 0 : -1"
          @click="selectTab(tab.id)">{{ tab.label }}</button>
      </div>

      <div v-if="showTrend" v-show="activeTab === 'trend'" id="pq-panel-trend" class="pq-content" role="tabpanel"
        aria-labelledby="pq-tab-trend">
        <PqTrendChart :key="mode" v-model:metric="metric" v-model:picked-time="pickedTime" :samples="trend" :events="events"
          :selected-event-id="replay ? selectedEvent : undefined" :embedded="replay" exportable
          :sampling-interval="replay ? powerQualitySampleInterval : delivery ? pqSiteReportStep : undefined" :available-metrics="replay ? undefined : stationMetrics"
          :metric-overrides="replay ? undefined : stationMetricDefinitions" :loading="!replay && stationTrend.loading.value"
          :error="!replay && stationTrend.error.value" :empty-message="trendEmpty" @open-event="openEvent" @export="exportTrend" />
      </div>

      <div v-if="replay" v-show="activeTab === 'spectrum'" id="pq-panel-spectrum" class="pq-content" role="tabpanel" aria-labelledby="pq-tab-spectrum">
        <PqSpectrumChart v-if="hasOpenedSpectrum" :snapshot="selectedSnapshot" embedded empty-message="当前回放帧没有频谱数据。" />
      </div>

    <section v-if="replay" v-show="activeTab === 'phase'" id="pq-panel-phase" class="pq-content pq-phase" role="tabpanel" aria-labelledby="pq-tab-phase">
      <div class="pq-table-scroll" role="region" tabindex="0" aria-label="三相数据表">
        <table class="pq-table"><thead><tr><th scope="col">相别</th><th v-for="column in phaseMetrics" :key="column.key" scope="col">{{ column.label }} <small v-if="column.unit">{{ column.unit }}</small></th></tr></thead>
          <tbody><tr v-for="phase in powerQualityPhases" :key="phase"><th scope="row">{{ phase }} 相</th>
            <td v-for="column in phaseMetrics" :key="column.key">{{ display(selectedSnapshot.phases[phase][column.key], column.places) }}</td>
          </tr></tbody></table>
      </div>
    </section>

    <section v-if="replay" v-show="activeTab === 'events'" id="pq-panel-events" class="pq-content" role="tabpanel" aria-labelledby="pq-tab-events">
        <div class="pq-event-tools">
          <label class="pq-field"><span class="sr-only">事件类型</span><select v-model="eventKind"><option value="">全部事件</option><option v-for="(label, value) in eventKinds" :key="value" :value="value">{{ label }}</option></select></label>
          <label class="pq-search"><Search :size="15" :stroke-width="1.5" aria-hidden="true" /><input v-model="eventSearch" type="search" aria-label="搜索事件" placeholder="搜索事件名称或相别" /></label>
          <button type="button" class="pq-control" aria-label="导出事件 CSV" :disabled="!visibleEvents.length" @click="exportEvents"><Download :size="15" :stroke-width="1.5" aria-hidden="true" /><span>导出 CSV</span></button>
        </div>
        <div v-if="filteredActiveEvent" class="pq-filtered-event">
          <span>已定位事件 · 当前筛选未包含</span>
          <time :datetime="new Date(filteredActiveEvent.time).toISOString()">{{ siteClock.format(filteredActiveEvent.time) }}</time>
          <button type="button" class="pq-event-choice" aria-controls="pq-panel-trend" @click="openEvent(filteredActiveEvent.id, true)">
            {{ filteredActiveEvent.label }}<ArrowRight :size="13" :stroke-width="1.5" aria-hidden="true" />
          </button>
          <span>{{ display(filteredActiveEvent.peak) }} {{ filteredActiveEvent.unit }}</span>
        </div>
        <div v-if="visibleEvents.length" class="pq-table-scroll" role="region" tabindex="0" aria-label="电能质量事件表">
          <table class="pq-table pq-event-table"><thead><tr><th scope="col">发生时间</th><th scope="col">事件</th><th scope="col">相别</th><th scope="col">代表读数</th><th scope="col">说明</th></tr></thead>
            <tbody><tr v-row-selection v-for="event in visibleEvents" :key="event.id" :data-pq-event="event.id" :class="{ 'pq-selected-event': selectedEvent === event.id }">
              <td><time :datetime="new Date(event.time).toISOString()">{{ siteClock.format(event.time) }}</time></td>
              <th scope="row"><button type="button" data-row-select class="pq-event-choice" aria-controls="pq-panel-trend" :aria-current="selectedEvent === event.id ? 'true' : undefined" @click="openEvent(event.id, true)"><span><SearchHit :text="event.label" :query="eventSearch" /></span><ArrowRight :size="13" :stroke-width="1.5" aria-hidden="true" /></button></th>
              <td><SearchHit :text="event.phase ? `${event.phase} 相` : '三相'" :query="eventSearch" /></td><td>{{ display(event.peak) }} {{ event.unit }}</td><td><SearchHit :text="event.detail" :query="eventSearch" /></td>
            </tr></tbody></table>
        </div>
        <p v-else class="pq-empty" role="status">未找到匹配的回放事件。</p>
    </section>
    <div v-if="analysisKind" :id="'pq-panel-' + analysisKind" class="pq-content" role="tabpanel" :aria-labelledby="'pq-tab-' + analysisKind">
      <PqAdvancedAnalysis :kind="analysisKind" :replay="replay" :push="!replay && Boolean(delivery)" :frame-index="index" :source="sourceLabel"
        :model="replay ? model : device?.modelId ?? ''" :snapshot="selectedSnapshot" :station-reads="stationReports.reads.value"
        :pending="stationReports.pending.value" :error="stationReports.error.value" />
    </div>
    </section>

    </template>
  </main>
</template>
