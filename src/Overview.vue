<script setup lang="ts">
import './workspace-reveal.css'
import MetricValue from './MetricValue.vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { OverviewEnergyStrip } from './asyncPages'
import {
  Activity, ArrowLeft, Bell, Building2, ChartNoAxesCombined, ChevronDown,
  Check, CircleAlert, CircleCheck, Copy, Gauge, ListOrdered, Maximize, Minimize, Monitor,
  RadioTower, RefreshCw, Signal, Zap, ChevronRight, TrendingUp,
} from 'lucide-vue-next'
import { readPreferences } from './observingPreferences'
import OverviewLoadChart from './OverviewLoadChart.vue'
import { alarmLevelNames, alarmState, alarmStateLabel, highestAlarmLevel } from './alarmLevels'
import { calculateEnergy, circuitList, coverageText, INCOMER, numberText, powerIntervals } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import type { Point, Delivery } from './model'
import { equipmentSummary, healthLabel } from './readingEvidence'
import { menuVisible } from './menuPreferences'
import { displayHref, followLink, followReturn, readLocation, routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { alarmDetailHref } from './useOperations'
import { clockTime, stamp, useAlarmFeed, useMonitoringFeed, type AlarmEvent, type HistoryFeed } from './useMonitoringFeed'
import { allows, canOpen, canReadHistory } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { session } from './session'
import { parkSite } from './siteInventory'
import { createWorkspaceReveal } from './useWorkspaceReveal'
import { isDistributionProject, projectName, stationName } from './projectProfile'
import { roomCabinet, transformerKva } from './distributionRoom'
import ScreenPowerFlow from './ScreenPowerFlow.vue'
import ScreenTitle from './ScreenTitle.vue'
import ScreenThemeToggle from './ScreenThemeToggle.vue'
import { useScreenTheme } from './screenTheme'
import './screen-electric.css'
import DistributionDiagram from './DistributionDiagram.vue'

const props = defineProps<{ delivery?: Delivery; points: Point[]; timestamp?: number; telemetryError: boolean; screen?: boolean; display?: boolean; screenReturn?: string; fullscreen?: boolean }>()
const screenTheme = useScreenTheme()
const vReveal = createWorkspaceReveal()
const entryVisit = ref(0)
watch(() => props.screen, () => { entryVisit.value++ })
const entryKey = (key: string) => entryVisit.value + ':' + key
const emit = defineEmits<{ refresh: []; toggleFullscreen: [] }>()

const preference = readPreferences()
const mainIncomer = INCOMER
const ranges = [{ hours: 1, label: '1 小时' }, { hours: 6, label: '6 小时' }, { hours: 24, label: '24 小时' }, { hours: 168, label: '7 天' }] as const
const displayLevels = [3, 2, 1] as const
const metrics = [
  { key: 'u', label: '线电压', unit: 'V' }, { key: 'i', label: '进线电流', unit: 'A' },
  { key: 'p', label: '有功功率', unit: 'kW' }, { key: 'q', label: '无功功率', unit: 'kvar' },
  { key: 'pf', label: '功率因数', unit: '', digits: 3 }, { key: 'f', label: '频率', unit: 'Hz', digits: 2 },
]
const nfmt = Intl.NumberFormat('zh-CN')
const params = useMonitorQuery('overview', 'screen')
const energyPanels = computed(() => {
  const site = params.value.get('site')
  if (isDistributionProject || props.screen || session.value?.mode !== 'demo' || (site !== null && site !== parkSite)) return
  const visible = (route: 'solar-monitoring' | 'storage' | 'microgrid') => canOpen(route) &&
    menuVisible(route) && !platformRouteRestriction(route)
  const panels = { solar: visible('solar-monitoring'), storage: visible('storage'), grid: visible('microgrid') }
  return panels.solar || panels.storage || panels.grid ? panels : undefined
})
const viewRanges = computed(() => props.delivery ? [{ hours: 0, label: '5 分钟' }, ...ranges] : ranges)
const hours = computed(() => {
  const source = props.screen && props.screenReturn ? readLocation(props.screenReturn) : undefined
  const raw = params.value.get('hours') ?? (source?.route === 'overview' ? source.query.get('hours') : null) ??
    (preference.range === 'auto' ? null : preference.range)
  if (props.delivery && (!raw || raw === 'recent')) return 0
  return ranges.find(range => range.hours === Number(raw))?.hours ?? 24
})
const screenBack = computed(() => props.screenReturn || routeHref('overview'))
const screenBackLabel = computed(() => readLocation(screenBack.value).route === 'overview' ? '返回总览' : '返回上一页')
const displayQuery = computed(() => {
  const query = new URLSearchParams()
  if (isDistributionProject && params.value.get('view') === 'load') query.set('view', 'load')
  if (params.value.has('hours') || readLocation(screenBack.value).query.has('hours')) {
    query.set('hours', hours.value === 0 ? 'recent' : String(hours.value))
  }
  return query
})
const displayLink = computed(() => displayHref(displayQuery.value))
const copied = ref(false)
const manualAddress = ref('')
const addressField = ref<HTMLInputElement>()
let copyTimer: number | undefined
watch(params, () => { copied.value = false; manualAddress.value = '' })
onBeforeUnmount(() => window.clearTimeout(copyTimer))

async function copyDisplayAddress() {
  // A shareable link contains the time range only, never session or return parameters.
  const address = new URL(window.location.pathname + displayLink.value, window.location.origin).href
  try {
    await navigator.clipboard.writeText(address)
    manualAddress.value = ''
    copied.value = true
    window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => { copied.value = false }, 2200)
  } catch {
    manualAddress.value = address
    await nextTick()
    addressField.value?.select()
  }
}

function setHours(value: number) {
  updateRouteQuery({ hours: value === 0 ? 'recent' : value })
}
const historyAllowed = computed(() => !isDistributionProject || (canReadHistory() && canOpen('history') && !platformRouteRestriction('history')))
const canTrend = computed(() => canReadHistory() && canOpen('history') && !platformRouteRestriction('history'))
const showDiagram = computed(() => isDistributionProject && (!historyAllowed.value || (props.screen && params.value.get('view') !== 'load')))
const circuits = computed(() => circuitList(props.points))
// Keep a local selection across screen/display without adding station details to the copied URL.
const screenPoint = ref(mainIncomer)
watch([() => props.screen, circuits], ([screen, rows]) => {
  if (!screen || !rows.some(row => row.id === screenPoint.value)) screenPoint.value = mainIncomer
})
const circuit = computed(() => {
  const id = props.screen ? screenPoint.value : params.value.get('circuit') + '.p'
  return circuits.value.find(row => row.id === id) ?? circuits.value[0]!
})
function chooseCircuit(id: string) {
  updateRouteQuery({ circuit: id === mainIncomer ? null : id.split('.')[0] }, { replace: true })
}
const feedPoint = computed(() => circuit.value.id)
const recentHistory = useMonitoringFeed<HistoryFeed>(computed(() => !showDiagram.value && hours.value === 0 ?
  `/api/history?point=${feedPoint.value}&hours=1${feedPoint.value === mainIncomer ? '' : '&recent=1'}` : ''), 2_000)
const overviewHistory = useMonitoringFeed<HistoryFeed>(computed(() => showDiagram.value || (hours.value === 24 && feedPoint.value === mainIncomer) || !hours.value ? '' : `/api/history?point=${feedPoint.value}&hours=${hours.value}`), 10_000)
const dailyHistory = useMonitoringFeed<HistoryFeed>(computed(() => !showDiagram.value && (!props.screen || (hours.value === 24 && feedPoint.value === mainIncomer)) ? `/api/history?point=${mainIncomer}&hours=24` : ''), 10_000)
const selectedHistory = computed(() => !hours.value ? recentHistory : hours.value === 24 && feedPoint.value === mainIncomer ? dailyHistory : overviewHistory)
const history = computed(() => {
  const feed = selectedHistory.value.data.value
  if (props.screen && feed && feed.point !== feedPoint.value) return
  return !hours.value && feed ? { ...feed, samples: feed.recent ?? [] } : feed
})
const liveWindow = computed(() => {
  if (hours.value) return
  const end = Math.max(recentHistory.updatedAt.value ?? 0, history.value?.samples.at(-1)?.time ?? 0)
  return end ? { start: end - 300_000, end } : undefined
})
// New gateways may only have seconds of data. Keep all real samples and
// outage gaps, trimming only time before acquisition started.
const screenSeries = computed(() => {
  const samples = history.value?.samples ?? []
  const end = liveWindow.value?.end ?? samples.at(-1)?.time
  const first = props.delivery?.firstSampleAt
  const measured = samples.find(sample => sample.value !== null)?.time
  const requested = hours.value ? hours.value * 3_600_000 : 300_000
  if (end && first && measured && first < end && end - Math.min(first, measured) < requested * .75) {
    const start = Math.min(first, measured)
    const seconds = Math.ceil((end - start) / 1000)
    const span = seconds < 120 ? seconds + ' 秒' : seconds < 7200 ? Math.floor(seconds / 60) + ' 分钟' : Math.floor(seconds / 3600) + ' 小时'
    return { samples: samples.filter(sample => sample.time >= start), range: { start, end }, caption: '已采时段 ' + span }
  }
  return { samples, range: liveWindow.value, caption: '' }
})
const historyError = computed(() => selectedHistory.value.error.value)
const historyLoadingMessage = computed(() => selectedHistory.value.pending.value && !history.value ? '正在读取负荷历史…' : undefined)
const { data: alarms, error: alarmError, updatedAt: alarmUpdatedAt, refresh: loadAlarms } = useAlarmFeed()
const events = computed(() => alarms.value?.events)
const refreshing = ref(false)
const todayStart = ref(localMidnight())

const devices = computed(() => equipmentSummary(props.points, props.delivery, props.telemetryError))
const deviceTotal = computed(() => props.timestamp ? devices.value.total : undefined)
const onlineCount = computed(() => deviceTotal.value === undefined || props.telemetryError || props.delivery?.connected === false
  ? undefined : devices.value.online)
const offlineCount = computed(() => onlineCount.value === undefined ? undefined : devices.value.offline)
const onlinePercent = computed(() => onlineCount.value === undefined || !devices.value.total ? undefined : Math.round(onlineCount.value / devices.value.total * 100))
const partialNote = computed(() => {
  const { partial, offline, unknown } = devices.value
  if (onlineCount.value == null) return '设备在线率 —'
  return [partial && ('部分失效 ' + partial), offline && ('停报 ' + offline), unknown && ('未知 ' + unknown)]
    .filter(Boolean).join(' · ') || ('设备在线率 ' + onlinePercent.value + '%')
})
const activeAlarms = computed(() => events.value?.filter(event => event.end === null))
const activeAlarmLevel = computed(() => highestAlarmLevel(activeAlarms.value))
const todayAlarms = computed(() => events.value?.filter(event => event.start >= todayStart.value && event.start < todayStart.value + DAY))
const todayCount = computed(() => todayAlarms.value?.length)
const lastDay = computed(() => events.value?.filter(event => event.start >= (alarmUpdatedAt.value ?? Date.now()) - 86_400_000))
const distribution = computed(() => {
  let offset = 0
  return displayLevels.map(level => {
    const count = lastDay.value?.filter(event => event.level === level).length
    const ratio = lastDay.value?.length ? 100 * (count ?? 0) / lastDay.value.length : 0
    const segment = { level, label: alarmLevelNames[level], count, offset, ratio }
    offset += ratio
    return segment
  })
})
const topDevices = computed(() => {
  const counts = new Map<string, number>()
  for (const event of lastDay.value ?? []) {
    if (event.pointId) counts.set(event.device, (counts.get(event.device) ?? 0) + 1)
  }
  return [...counts].sort(([a, n], [b, m]) => m - n || a.localeCompare(b, 'zh-CN')).slice(0, 4)
})
let screenRankVisit = -1
const screenEntryRank = ref(new Set<string>())
watch([() => props.screen, lastDay], ([screen, entries]) => {
  if (!screen || !entries || screenRankVisit === entryVisit.value) return
  screenRankVisit = entryVisit.value
  screenEntryRank.value = new Set(topDevices.value.map(([name]) => name))
}, { immediate: true })
const alarmRows = computed(() => activeAlarms.value?.length ? activeAlarms.value : events.value ?? [])
const screenAlarms = computed(() => [...(activeAlarms.value ?? []), ...(events.value?.filter(event => event.end !== null) ?? [])].slice(0, 5))
const alertMode = computed(() => activeAlarms.value?.length ? '未恢复'
  : screenAlarms.value.some(event => alarmState(event) === 'manual') ? '最近结束' : '最近恢复')
const alarmTone = { active: 'danger', manual: 'muted', recovered: 'success' }
const telemetryState = computed(() => {
  if (props.telemetryError) return { tone: 'danger', label: '采集连接中断' }
  if (props.delivery && !props.delivery.connected && props.delivery.sentAt) return { tone: 'danger', label: '网关断联' }
  if (!props.timestamp || (props.screen && props.delivery && !props.delivery.sentAt)) return { tone: 'muted', label: '等待首次采集' }
  if (!deviceTotal.value) return { tone: 'muted', label: '暂无设备测点' }
  if (!onlineCount.value && !devices.value.partial) return { tone: 'danger', label: '无有效测点' }
  if (offlineCount.value) return { tone: 'warning', label: '部分设备停报' }
  if (devices.value.partial || devices.value.unknown) return { tone: 'warning', label: '部分测点失效' }
  if (props.points.some(point => point.quality === 'alarm')) return { tone: 'warning', label: '存在测点越限' }
  return { tone: 'success', label: '采集正常' }
})
const stationStats = computed(() => [
  { label: '设备总数', value: deviceTotal.value, unit: '台' },
  devices.value.partial && onlineCount.value != null
    ? { label: '部分失效', value: devices.value.partial, unit: '台', tone: 'danger' }
    : { label: '点位总数', value: props.timestamp ? props.points.length : undefined, unit: '个' },
  { label: '在线设备', value: onlineCount.value, unit: '台', tone: 'success' },
  { label: devices.value.unknown && onlineCount.value != null ? '停报 / 未知' : '停报设备',
    value: offlineCount.value == null ? undefined : offlineCount.value + devices.value.unknown, unit: '台',
    tone: offlineCount.value || devices.value.unknown ? 'danger' : '' },
])
const pointById = computed(() => new Map(props.points.map(point => [point.id, point])))
const offline = computed(() => props.telemetryError || !!props.delivery && (!props.delivery.connected || props.delivery.sentAt == null))
const transformerLoad = computed(() => {
  const point = pointById.value.get('hv-t1.kva')
  const kva = point?.unit === 'kVA' ? reading(point) : null
  return kva == null || kva < 0 ? '—' : (kva / transformerKva * 100).toFixed(1) + '%'
})
const branches = computed(() => {
  const readings = circuits.value.filter(circuit => circuit.id !== mainIncomer)
    .map((circuit, index) => {
      const prefix = circuit.id.slice(0, -1)
      const value = reading(pointById.value.get(circuit.id))
      const contact = reading(pointById.value.get(prefix + 's'))
      const alarm = props.points.some(p => p.id.startsWith(prefix) && p.quality === 'alarm' && reading(p) != null)
      return { ...circuit, colorIndex: index % 4, value, alarm,
        status: alarm ? '越限' : value === null ? '缺测' : contact === 0 ? '分闸' : '' }
    })
  const valid = readings.flatMap(circuit => circuit.value === null ? [] : [circuit.value])
  const total = valid.length ? valid.reduce((sum, value) => sum + value, 0) : null
  const canShowShares = total !== null && total > 0 && valid.every(value => value >= 0)
  let offset = 0
  const segments = readings.map(circuit => {
    const ratio = canShowShares && circuit.value !== null ? 100 * circuit.value / total : null
    const gap = ratio === null || ratio === 100 ? 0 : Math.min(.7, ratio * .2)
    const segment = { ...circuit, ratio, offset, arc: (ratio ?? 0) - gap }
    offset += ratio ?? 0
    return segment
  })
  const ranked = [...segments].sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity))
  return { circuits: ranked, segments, total, validCount: valid.length, canShowShares, hasReverse: valid.some(value => value < 0) }
})
const circuitGroup = ref(preference.group)
const runOverview = ref<HTMLElement>()
const circuitOpen = ref(preference.details === 'open')
let circuitChoice = preference.details !== 'auto'
watch(runOverview, (element, _, onCleanup) => {
  if (!element) return
  const observer = new ResizeObserver(([entry]) => {
    if (entry && !circuitChoice) circuitOpen.value = entry.contentRect.width >= 1450 && entry.contentRect.height >= 850
  })
  observer.observe(element)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

function syncCircuit(event: Event) {
  const open = (event.currentTarget as HTMLDetailsElement).open
  if (open === circuitOpen.value) return
  circuitChoice = true
  circuitOpen.value = open
}

const runCircuits = computed(() => {
  const ids = new Map<string, Point[]>()
  for (const point of props.points) {
    const id = point.id.split('.')[0]!
    if (circuitGroup.value === 'low' ? !/^(?:in|out)\d+$/.test(id) : !id.startsWith('hv-')) continue
    const members = ids.get(id) ?? []
    members.push(point)
    ids.set(id, members)
  }
  return [...ids].map(([id, members]) => {
    const first = members[0]!
    const point = (key: string) => pointById.value.get(`${id}.${key}`)
    const phaseCurrents = ['ia', 'ib', 'ic'].map(key => reading(point(key)))
    const voltage = point('u') ?? point('uab')
    const current = reading(point('i')) ?? (phaseCurrents.every(value => value !== null) ? phaseCurrents.reduce<number>((sum, value) => sum + (value ?? 0), 0) / 3 : null)
    const power = point('p')
    const contact = reading(point('s'))
    const health = devices.value.health.get(id) ?? 'unknown'
    const status = props.telemetryError ? '连接中断' : members.some(member => member.quality === 'alarm') && (health === 'online' || health === 'partial')
      ? '越限' : healthLabel[health]
    return { id, name: roomCabinet(id)?.model ?? first.device, voltage: reading(voltage), voltageUnit: voltage?.unit, current, phaseCurrents,
      power: reading(power), contact, status,
      powerAlarm: power?.quality === 'alarm', currentAlarm: ['i', 'ia', 'ib', 'ic'].some(key => point(key)?.quality === 'alarm'),
    }
  })
})
const deviceDetail = (id: string) => routeHref('device', { device: id.split('.')[0], from: readLocation().href })
const incomerDevice = computed(() => pointById.value.get(mainIncomer)?.device ?? '1号进线')
function screenValue(key: string, unit: string) {
  const point = pointById.value.get(feedPoint.value.slice(0, -1) + key)
  const value = point?.unit === unit ? reading(point) : null
  return { value, alarm: value !== null && point?.quality === 'alarm' }
}
const liveMetrics = computed(() => metrics.map(metric => {
  if (feedPoint.value !== mainIncomer) {
    if (metric.key === 'i') metric = { ...metric, label: '回路电流' }
    if (metric.key === 'u' && !pointById.value.has(feedPoint.value.slice(0, -1) + 'u')) {
      metric = { ...metric, key: 'vab', label: 'AB 线电压' }
    }
  }
  return { ...metric, ...screenValue(metric.key, metric.unit) }
}))
const phases = computed(() => ['A', 'B', 'C'].map(label => ({
  label, current: screenValue('i' + label.toLowerCase(), 'A'), voltage: screenValue('u' + label.toLowerCase(), 'V'),
})))
const phaseMax = computed(() => Math.max(0, ...phases.value.map(row => row.current.value ?? 0)))
const phaseBalance = computed(() => [screenValue('unbi', '%'), screenValue('unbu', '%')])
// An empty alarm day should still expose missing measurements, not imply a healthy site.
const liveAlarmStatus = computed(() => !alarmError.value && !!events.value &&
  !['muted', 'danger'].includes(telemetryState.value.tone))
const showQuality = computed(() => !alarmError.value && lastDay.value?.length === 0 && !!props.timestamp && props.points.length > 0)
const screenDistribution = computed(() => {
  if (!showQuality.value) return distribution.value
  const counts = { good: 0, alarm: 0, stale: 0 }
  for (const p of props.points) counts[reading(p) === null ? 'stale' : p.quality]++
  let offset = 0
  return (['good', 'alarm', 'stale'] as const).map(level => {
    const count = counts[level]
    const ratio = 100 * count / props.points.length
    const label = { good: '正常', alarm: '越限', stale: '缺测' }[level]
    const segment = { level, label, count, offset, ratio }
    offset += ratio
    return segment
  })
})
const screenTotal = computed(() => showQuality.value ? props.points.length : lastDay.value?.length)
// The lower panel uses absolute power for bar lengths and keeps the signed readings.
const showFeeders = computed(() => props.screen && !alarmError.value && events.value !== undefined &&
  !topDevices.value.length && branches.value.validCount > 0)
const feederScale = computed(() => Math.max(0, ...branches.value.circuits.map(row => Math.abs(row.value ?? 0))))
const parameterGroups = {
  电流: { u:'线电压', i:'运行电流', ia:'A 相电流', ib:'B 相电流', ic:'C 相电流' },
  电压: { vab:'AB 线电压', vbc:'BC 线电压', vca:'CA 线电压', ua:'A 相电压', ub:'B 相电压', uc:'C 相电压' },
  功率: { p:'有功功率', q:'无功功率', kva:'视在功率', pf:'功率因数', f:'频率', temp:'温度' },
  质量: { thdu:'电压 THD', thdi:'电流 THD', pf:'功率因数', unbu:'电压不平衡', unbi:'电流不平衡', temp:'温度' },
}
type ParameterGroup = keyof typeof parameterGroups
const parameterGroup = computed({
  get: () => params.value.get('electrical') as ParameterGroup | null,
  set: (group: ParameterGroup) => updateRouteQuery({ electrical: group === '电流' ? null : group }, { replace:true }),
})
const circuitPoints = computed(() => {
  const prefix = feedPoint.value.slice(0, -1)
  return Object.fromEntries(Object.entries(parameterGroups).map(([group, fields]) => [group,
    Object.entries(fields).map(([key, name]) => {
      const suffix = key === 'u' && feedPoint.value !== mainIncomer ? 'p' : key
      const label = suffix === 'p' ? '有功功率' : name
      const id = prefix + suffix
      const point = pointById.value.get(id)
      const value = reading(point)
      return { id, label, registered: !!point, unit:point?.unit, alarm: value != null && point?.quality === 'alarm',
        text: value == null ? '—' : value.toFixed(suffix === 'pf' ? 3 : /^(thd|unb|f)/.test(suffix) ? 2 : 1),
        href: point && canTrend.value ? routeHref('history', { point:id, hours:hours.value || 1 }) : undefined }
    }),
  ]))
})
const availableGroups = computed(() => (Object.keys(parameterGroups) as ParameterGroup[]).filter(group =>
  group === '电流' || circuitPoints.value[group].some(row => row.registered)))
const currentGroup = computed(() => parameterGroup.value && availableGroups.value.includes(parameterGroup.value) ? parameterGroup.value : '电流')
const keyParameters = computed(() => circuitPoints.value[currentGroup.value])
const dayReadings = computed(() => {
  const samples = dailyHistory.data.value?.samples ?? []
  const end = samples.at(-1)?.time
  if (end === undefined || end < todayStart.value || end >= todayStart.value + DAY) return null
  return calculateEnergy(powerIntervals(samples, 24), { start: todayStart.value, end }, samples)
})
const dayReadingsError = dailyHistory.error
const dailyEnergyDescription = computed(() => {
  if (dayReadingsError.value) return dayReadings.value ? '估算 · 上次记录' : '历史暂不可用'
  if (dayReadings.value?.energy == null) return '估算 · 等待有效采样'
  return `估算 · 覆盖 ${coverageText(dayReadings.value.coverage)}`
})
const ratioText = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const updateTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const historyValues = computed(() => history.value?.samples.flatMap(sample => sample.value === null ? [] : [sample.value]) ?? [])
const loadStats = computed(() => {
  const values = historyValues.value
  return [
    { label: '当前负荷', value: props.screen ? screenValue('p', 'kW').value : reading(pointById.value.get(mainIncomer)), key: 'current' },
    { label: '期间峰值', value: values.length ? Math.max(...values) : null, key: 'peak' },
    { label: '期间均值', value: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null, key: 'average' },
  ]
})
const emptyHistory = computed(() => {
  if (historyError.value) return '暂时无法获取负荷历史'
  return history.value?.samples.length ? '所选时段暂无有效样本' : '所选时段暂无历史数据'
})

function reading(point: Point | undefined) {
  if (offline.value || (props.screen && !props.timestamp)) return null
  if (!point || props.telemetryError || point.quality === 'stale' || point.value === null || !Number.isFinite(point.value)) return null
  return point.value
}

function localMidnight() {
  return siteDayStart(siteDate(Date.now()))!
}

function metricValue(value: number | null) {
  return value === null ? '—' : value.toFixed(1)
}

function countValue(value: number | undefined) {
  return value === undefined ? '—' : nfmt.format(value)
}

function alarmHref(event: AlarmEvent) {
  return alarmDetailHref(event.id, event.device, event.pointId ?? undefined)
}

function liveTime(timestamp: number | undefined) {
  return timestamp ? clockTime(timestamp) : '—'
}

async function refresh() {
  if (refreshing.value) return
  refreshing.value = true
  emit('refresh')
  try {
    await Promise.all([recentHistory.refresh(), overviewHistory.refresh(), dailyHistory.refresh(), loadAlarms()])
  } finally {
    refreshing.value = false
  }
}

watch([dailyHistory.pending, alarmUpdatedAt], () => { todayStart.value = localMidnight() })
</script>

<template>
  <main v-if="!screen" ref="runOverview" class="run-overview" data-route-motion="off" aria-labelledby="run-title">
    <div class="run-content">
      <h1 id="run-title" class="sr-only">运行总览</h1>

      <section v-if="delivery" aria-label="采集链路" class="run-delivery" :data-connected="delivery.connected && !telemetryError && !delivery.channels?.some(c => !c.connected)">
        <strong v-if="delivery.channels?.length" :title="delivery.channels.map(c => c.gatewayId).join(' · ')"><RadioTower :size="15" />网关 {{ delivery.channels.filter(c => c.connected).length }}/{{ delivery.channels.length }}</strong>
        <strong v-else :title="delivery.gatewayId"><RadioTower :size="15" />{{ delivery.gatewayId === 'gateway' ? '采集网关' : delivery.gatewayId }}</strong>
        <span class="run-link-status">{{ telemetryError ? '平台连接中断' : !delivery.sentAt ? '等待首帧' : !delivery.connected ? '网关断联' : delivery.channels?.some(c => !c.connected) ? '部分网关未连接' : !onlineCount && !devices.partial ? '已连接 · 无有效测点' : devices.partial || devices.unknown || devices.offline ? '已连接 · 部分失效' : '上报正常' }}</span>
        <span><template v-if="delivery.mode === 'ingest'">外部采集 · </template>{{ delivery.intervalMs / 1000 }} 秒 / 批</span>
        <span>最近发送 <b>{{ liveTime(delivery.sentAt ?? undefined) }}</b></span>
        <span>平台接收 <b>{{ liveTime(delivery.lastReceivedAt ?? undefined) }}</b></span>
        <span title="最近七天内入库的不同批次">已收 <b data-frame-count>{{ nfmt.format(delivery.frames) }}</b> 批</span>
      </section>

      <section class="run-kpis" :class="{ 'run-kpis-with-alarms': allows('alarms.view'), 'run-kpis-live': !historyAllowed }" aria-label="站点统计">
        <div class="run-kpi run-kpi-load">
          <span class="run-kpi-label">总进线负荷</span>
          <span class="run-value"><strong v-reveal="{ kind: 'number', key: entryKey('incomer'), ready: loadStats[0]?.value != null }"><MetricValue :value="numberText(loadStats[0]?.value)" /></strong><small>kW</small></span>
          <span class="run-kpi-note">{{ isDistributionProject ? 'T1 主变负载率 ' + transformerLoad : incomerDevice + '有功功率' }}</span>
        </div>
        <div v-if="historyAllowed" class="run-kpi">
          <span class="run-kpi-label">今日用电量</span>
          <span class="run-value"><strong v-reveal="{ kind: 'number', key: entryKey('energy'), ready: dayReadings?.energy != null, order: 1 }"><MetricValue :value="numberText(dayReadings?.energy)" /></strong><small>kWh</small></span>
          <span class="run-kpi-note">{{ dailyEnergyDescription }}</span>
        </div>
        <div v-if="historyAllowed" class="run-kpi">
          <span class="run-kpi-label">今日峰值</span>
          <span class="run-value"><strong v-reveal="{ kind: 'number', key: entryKey('peak'), ready: dayReadings?.peak != null, order: 2 }"><MetricValue :value="numberText(dayReadings?.peak?.value)" /></strong><small>kW</small></span>
          <span class="run-kpi-note">{{ dayReadings?.peak ? `发生于 ${clockTime(dayReadings.peak.time)}${dayReadingsError ? ' · 上次记录' : ''}` : '进线最大采样值' }}</span>
        </div>
        <div class="run-kpi">
          <span class="run-kpi-label">在线设备</span>
          <span class="run-value"><strong v-reveal="{ kind: 'number', key: entryKey('online'), ready: onlineCount !== undefined, order: 3 }">{{ countValue(onlineCount) }}</strong><small>/ {{ countValue(deviceTotal) }} 台</small></span>
          <span class="run-kpi-note">{{ partialNote }}</span>
        </div>
        <div v-if="allows('alarms.view')" class="run-kpi">
          <span class="run-kpi-label">未恢复告警</span>
          <span class="run-value"><strong v-reveal="{ kind: 'number', key: entryKey('alerts'), ready: activeAlarms !== undefined, order: 4 }" :data-alarm-level="activeAlarmLevel">{{ countValue(activeAlarms?.length) }}</strong><small>条</small></span>
          <span class="run-kpi-note">{{ alarmError ? '告警接口暂不可用' : `今日告警 ${countValue(todayCount)} 条` }}</span>
        </div>
      </section>

      <div class="run-grid">
        <section v-if="showDiagram" class="run-paper">
          <header class="run-section-head"><h2>一次接线图</h2></header>
          <DistributionDiagram :points="pointById" :offline="offline" :load="transformerLoad" />
        </section>
        <section v-else class="run-paper run-load" aria-labelledby="run-load-title">
          <header class="run-section-head">
            <div class="run-source">
              <h2 id="run-load-title">负荷曲线</h2>
              <select :value="feedPoint" aria-label="负荷与电参回路" data-select-search-label="搜索回路名称或编码"
                @change="chooseCircuit(($event.target as HTMLSelectElement).value)">
                <option v-for="row in circuits" :key="row.id" :value="row.id"
                  :data-select-search="roomCabinet(row.id.split('.')[0])?.code ?? (row.id === mainIncomer ? '总进线' : '')">{{ row.name }}</option>
              </select>
            </div>
            <div class="run-tabs" role="group" aria-label="负荷曲线时间范围">
              <button v-for="range in viewRanges" :key="range.hours" type="button" :aria-pressed="range.hours === hours" @click="setHours(range.hours)">{{ range.label }}</button>
            </div>
          </header>
          <div class="run-chart"><OverviewLoadChart :range="liveWindow" tone="theme" :samples="history?.samples ?? []" :backfill-ranges="history?.backfillRanges" :hours="hours"
            :empty="emptyHistory" :loading-message="historyLoadingMessage" :error="historyError" :unit="history?.unit || 'kW'" /></div>
          <footer class="run-chart-foot">
            <div class="run-load-summary">
              <span class="run-chart-key"><i></i>有功功率 <b>{{ numberText(reading(pointById.get(feedPoint))) }}</b> kW</span>
              <span class="run-average">区间均值 <b>{{ numberText(loadStats[2]?.value) }}</b> kW</span>
              <span v-if="historyError && history" class="run-alert-text">显示上次记录</span>
              <time v-if="timestamp && !telemetryError" :datetime="new Date(timestamp).toISOString()">采集于 {{ updateTime.format(timestamp) }}</time>
              <span v-else class="run-dot" :data-tone="telemetryState.tone">{{ telemetryState.label }}</span>
            </div>
            <button type="button" class="run-control" :aria-busy="refreshing" @click="refresh">
              <RefreshCw :size="15" :stroke-width="1.65" :class="{ 'is-spinning': refreshing }" />刷新数据
            </button>
          </footer>
        </section>

        <section class="run-paper run-branch" aria-labelledby="run-branch-title">
          <header class="run-section-head">
            <h2 id="run-branch-title">支路负荷分布</h2>
            <button v-if="feedPoint !== mainIncomer" class="run-control" @click="chooseCircuit(mainIncomer)"><ArrowLeft :size="15"/>总进线</button>
            <p v-else>低压出线 · 有功功率</p>
          </header>
          <div class="run-ring">
            <svg viewBox="0 0 140 140" aria-hidden="true">
              <circle class="run-ring-track" cx="70" cy="70" r="61" />
              <circle v-for="(branch, index) in branches.segments" :key="branch.id" v-show="branch.ratio !== null"
                class="run-ring-segment" :data-color="branch.colorIndex" :class="{ 'is-selected': feedPoint === branch.id }" cx="70" cy="70" r="61" pathLength="100"
                v-reveal="{ kind: 'arc', key: entryKey('circuit-arc-' + branch.id), ready: branch.value !== null, quiet: branch.arc === 0,
                  transition: 'arc', transitionReady: branch.ratio !== null, order: index }"
                :style="{ '--workspace-reveal-arc': branch.arc + ' 100' }"
                :stroke-dasharray="`${branch.arc} 100`"
                :stroke-dashoffset="-branch.offset" transform="rotate(-90 70 70)" />
            </svg>
            <div class="run-ring-value">
              <span>支路合计</span>
              <strong v-reveal="{ kind: 'number', key: entryKey('branch-total'), ready: branches.total !== null, order: 2 }">{{ numberText(branches.total) }}</strong>
              <small>kW</small>
            </div>
          </div>
          <ul v-if="branches.circuits.length" class="run-branch-list" aria-label="支路负荷占比">
            <li v-for="(branch, index) in branches.circuits" :key="branch.id" :data-selected="branch.id === feedPoint">
              <i :data-color="branch.colorIndex" :class="{ 'run-branch-missing': branch.value === null }"></i>
              <button :aria-pressed="branch.id === feedPoint" :aria-label="'查看' + branch.name + '电参'" @click="chooseCircuit(branch.id)">
                {{ branch.name }}<ChevronRight :size="14"/>
                <span v-if="branch.status" :class="branch.alarm ? 'run-alert-text' : 'run-contact'">{{ branch.status }}</span>
              </button>
              <strong>{{ numberText(branch.value) }}<small v-if="branch.value !== null"> kW</small></strong>
              <small class="run-share">{{ branch.ratio === null ? '—' : ratioText.format(branch.ratio / 100) }}
                <span v-show="branch.ratio !== null" class="run-share-track" aria-hidden="true">
                  <span v-reveal="{ kind: 'bar', key: entryKey('share-' + branch.id), ready: branch.value !== null, quiet: !branch.ratio,
                    transition: 'width', transitionReady: branch.ratio !== null, transitionTarget: String(branch.ratio), order: index }"
                    :style="{ width: (branch.ratio ?? 0) + '%' }" />
                </span>
              </small>
            </li>
          </ul>
          <p v-else class="run-empty run-branch-empty" role="status">{{ telemetryError ? '无法读取支路数据' : timestamp ? '暂无支路功率测点' : '正在读取支路数据…' }}</p>
          <footer class="run-branch-foot">
            <span v-if="branches.hasReverse">存在反向功率，暂停计算占比</span>
            <span v-else-if="branches.validCount < branches.circuits.length">有效支路 {{ branches.validCount }} / {{ branches.circuits.length }} 条</span>
            <span v-else-if="branches.circuits.length && !branches.canShowShares">支路合计为零</span>
          </footer>
        </section>

        <section v-if="allows('alarms.view')" class="run-paper" aria-labelledby="run-alarms-title">
          <header class="run-section-head">
            <div><h2 id="run-alarms-title">近期告警</h2><p v-if="alarmRows.length">{{ alertMode }}</p></div>
          </header>
          <p v-if="alarmError" class="run-notice" role="status">{{ events ? `告警读取失败，显示 ${liveTime(alarmUpdatedAt)} 的记录。` : '告警接口暂不可用。' }}</p>
          <ul v-if="alarmRows.length" class="run-alarm-list">
            <li v-for="event in alarmRows.slice(0, 4)" :key="event.id" class="run-alarm-row">
              <span class="alarm-level-tag" :data-alarm-level="event.level">{{ alarmLevelNames[event.level] }}</span>
              <span class="run-alarm-message"><a class="detail-link" data-quiet :href="alarmHref(event)">{{ event.message }}</a><small>{{ event.device }} · {{ alarmStateLabel(event) }}</small></span>
              <time :datetime="new Date(event.start).toISOString()">{{ stamp(event.start) }}</time>
            </li>
          </ul>
          <p v-else-if="!alarmError || events" class="run-empty" role="status">{{ events ? '暂无告警记录' : '正在读取告警…' }}</p>
          <footer v-if="lastDay" class="run-panel-foot">
            <span>近 24 小时</span><span v-for="level in distribution" :key="level.level" :data-alarm-level="level.level">{{ level.label }} {{ countValue(level.count) }}</span>
          </footer>
        </section>

        <section class="run-paper run-electrical" aria-labelledby="run-metrics-title">
          <header class="run-section-head">
            <h2 id="run-metrics-title">{{ circuit.name }}电参</h2>
            <div class="run-tabs" role="group" aria-label="电参类型" v-if="availableGroups.length > 1">
              <button v-for="group in availableGroups" :key="group" :aria-pressed="group === currentGroup"
                @click="parameterGroup = group">{{ group }}</button>
            </div>
          </header>
          <div class="run-metrics" :class="{ 'run-three-columns':keyParameters.length === 6 }">
            <component v-for="(metric, index) in keyParameters" :is="metric.href ? 'a' : 'div'" :key="metric.id" class="run-metric"
              :data-point="metric.id" :href="metric.href" :title="metric.href ? '查看' + circuit.name + metric.label + '趋势' : undefined">
              <span>{{ metric.label }} <TrendingUp v-if="metric.href" :size="14" aria-label="历史趋势" /></span>
              <span class="run-value"><strong :class="{ 'run-alert-text': metric.alarm }"
                v-reveal="{ kind:'number', key:entryKey('parameter-' + metric.id), ready:metric.text !== '—', order:index }">{{ metric.text }}</strong><small>{{ metric.unit }}</small></span>
            </component>
          </div>
        </section>
      </div>

      <OverviewEnergyStrip v-if="energyPanels" :solar="energyPanels.solar" :storage="energyPanels.storage"
        :grid="energyPanels.grid" :refresh-at="timestamp" />

      <details v-if="isDistributionProject && !showDiagram" class="run-paper run-circuit">
        <summary><h2>一次接线图</h2><span>{{ stationName }} · T1 主变负载率 {{ transformerLoad }}</span><ChevronDown :size="16" /></summary>
        <DistributionDiagram :points="pointById" :offline="offline" :load="transformerLoad" />
      </details>
      <details class="run-paper run-circuit" :open="circuitOpen" @toggle="syncCircuit">
        <summary><h2>实时进出线运行</h2><span>高低压设备、开关状态与电参</span><ChevronDown :size="16" /></summary>
      <header class="run-section-head">

        <div class="run-tabs" role="group" aria-label="回路类型">
          <button type="button" :aria-pressed="circuitGroup === 'low'" @click="circuitGroup = 'low'">低压回路</button>
          <button type="button" :aria-pressed="circuitGroup === 'high'" @click="circuitGroup = 'high'">高压设备</button>
        </div>
      </header>
      <div class="run-table-wrap" tabindex="0" role="region" aria-label="实时进出线运行表">
        <table class="run-table run-circuit-table">
          <thead><tr><th scope="col">回路 / 设备</th><th scope="col">运行状态</th><th scope="col">开关状态</th><th scope="col" class="run-number">线电压</th><th scope="col" class="run-number">运行电流（A）</th><th v-for="phase in ['A', 'B', 'C']" :key="phase" scope="col" class="run-number">{{ phase }} 相（A）</th><th scope="col" class="run-number">有功功率（kW）</th></tr></thead>
          <tbody>
            <tr v-for="circuit in runCircuits" :key="circuit.id" :class="{ 'run-incomer': circuit.id === 'in1' }">
              <th scope="row"><a v-if="allows('devices.view')" class="detail-link" :href="deviceDetail(circuit.id)" @click="followLink($event, deviceDetail(circuit.id), { returnTo: readLocation().href })">{{ circuit.name }}</a>
                <span v-else>{{ circuit.name }}</span><small>{{ roomCabinet(circuit.id)?.code ?? circuit.id }}</small></th>
              <td><span class="run-dot" :data-tone="circuit.status === '在线' ? 'success' : circuit.status === '越限' || circuit.status === '部分失效' ? 'warning' : 'danger'">{{ circuit.status }}</span></td>
              <td>{{ circuit.contact === null ? '—' : circuit.contact ? '合闸' : '分闸' }}</td>
              <td class="run-number">{{ metricValue(circuit.voltage) }}<template v-if="circuit.voltage !== null"> {{ circuit.voltageUnit }}</template></td>
              <td class="run-number" :class="{ 'run-alert-text': circuit.currentAlarm && circuit.current !== null }">{{ metricValue(circuit.current) }}</td>
              <td v-for="(value, index) in circuit.phaseCurrents" :key="index" class="run-number">{{ metricValue(value) }}</td>
              <td class="run-number" :class="{ 'run-alert-text': circuit.powerAlarm && circuit.power !== null }">{{ metricValue(circuit.power) }}</td>
            </tr>
            <tr v-if="!runCircuits.length"><td colspan="9" class="run-empty">{{ telemetryError ? '采集接口不可用' : timestamp ? '暂无回路测点' : '正在读取实时测点…' }}</td></tr>
          </tbody>
        </table>
      </div>
      <footer class="run-table-note">总电流缺测时取三相均值。</footer>
      </details>
    </div>
  </main>
  <main v-else class="overview overview-screen" :data-screen-theme="screenTheme" data-route-motion="off" :class="{ 'screen-expanded': fullscreen }">
    <div class="overview-inner">
      <div class="screen-masthead">
        <header class="screen-head">
          <a v-if="display" class="ov-control" :href="routeHref('screen', displayQuery)"><ArrowLeft :size="15" />退出值守</a>
          <a v-else class="ov-control" :href="screenBack" @click="followReturn($event, screenBack)"><ArrowLeft :size="15" />{{ screenBackLabel }}</a>
          <ScreenTitle :name="projectName" subject="配电" />
          <div class="head-actions">
            <a v-if="!display" class="ov-control" :href="displayLink"><Monitor :size="15" />进入值守</a>
            <ScreenThemeToggle v-model="screenTheme" />
            <button class="ov-control copy-display" type="button" aria-live="polite" :aria-label="copied ? '已复制值守地址' : '复制值守地址'"
              :title="copied ? '已复制值守地址' : '复制值守地址'" @click="copyDisplayAddress">
              <Check v-if="copied" :size="15" /><Copy v-else :size="15" /><span>{{ copied ? '已复制' : '复制值守地址' }}</span>
            </button>
            <button class="ov-control icon-control" type="button" :aria-busy="refreshing" aria-label="立即刷新" title="立即刷新" @click="refresh"><RefreshCw :size="15" :class="{ 'is-spinning': refreshing }" /></button>
            <button class="ov-control screen-fullscreen" type="button" :aria-label="fullscreen ? '退出全屏' : '全屏显示'" :title="fullscreen ? '退出全屏' : '全屏显示'" @click="emit('toggleFullscreen')">
              <Minimize v-if="fullscreen" :size="15" /><Maximize v-else :size="15" /><span>{{ fullscreen ? '退出全屏' : '全屏显示' }}</span>
            </button>
          </div>
        </header>
      </div>

      <label v-if="manualAddress" class="notice manual-address">请手动复制值守地址
        <input ref="addressField" :value="manualAddress" readonly @focus="addressField?.select()" />
      </label>
      <div v-if="alarmError" class="notice" role="status"><CircleAlert :size="14" />{{ events ? `告警接口中断，显示 ${liveTime(alarmUpdatedAt)} 获取的记录。` : '告警接口中断，当前无法读取告警数据。' }}</div>

      <div class="board" :class="{ 'without-alarms': !allows('alarms.view'), 'room-screen': isDistributionProject }">
        <section class="station-panel" aria-label="站点统计">
          <header class="panel-head">
            <h2><Building2 :size="17" /><span :title="stationName">{{ stationName === projectName ? '设备状态' : stationName }}</span></h2>
          </header>
          <div class="station-body">
            <div class="gauge">
              <svg viewBox="0 0 120 120" aria-hidden="true">
                <g transform="rotate(135 60 60)" fill="none">
                  <circle cx="60" cy="60" r="56" pathLength="100" stroke="currentColor" stroke-width="4"
                    stroke-dasharray=".28 2.22" stroke-opacity=".6" />
                  <circle cx="60" cy="60" r="48" pathLength="100" stroke="var(--ov-line)" stroke-dasharray="75 25" stroke-width="7"/>
                  <circle cx="60" cy="60" r="48" pathLength="100" stroke="currentColor" :stroke-dasharray="(onlinePercent ?? 0) * .75 + ' 100'" stroke-width="7"/>
                </g>
              </svg>
              <div><b>{{ countValue(onlinePercent) }}<small v-if="onlinePercent != null">%</small></b><span>设备在线率</span></div>
            </div>
            <div class="station-counts">
              <div v-for="stat in stationStats" :key="stat.label" :class="stat.tone">
                <span>{{ stat.label }}</span><div><b>{{ countValue(stat.value) }}</b><small>{{ stat.unit }}</small></div>
              </div>
            </div>
          </div>
        </section>

        <section class="metrics-panel" aria-labelledby="overview-metrics-title">
          <header class="panel-head">
            <h2 id="overview-metrics-title"><Activity :size="17"/>实时指标</h2><span>{{ circuit.name }}</span>
          </header>
          <div class="live-grid">
            <div v-for="metric in liveMetrics" :key="metric.key" :class="{ warning: metric.alarm }">
              <span>{{ metric.label }}</span>
              <div><b>{{ metric.value === null ? '—' : metric.value.toFixed(metric.digits ?? 1) }}</b><small>{{ metric.unit }}</small></div>
            </div>
          </div>
        </section>

        <section class="phase-panel" aria-labelledby="screen-phase-title">
          <header class="panel-head"><h2 id="screen-phase-title"><Signal :size="17"/>三相参数</h2><span>{{ circuit.name }}</span></header>
          <div class="phase-body">
            <div class="phase-line"><span>相别</span><span>电流 / A</span><span>相电压 / V</span></div>
            <div v-for="row in phases" :key="row.label" class="phase-line" :data-phase="row.label">
              <strong>{{ row.label }}</strong>
              <div class="phase-reading">
                <span v-if="phaseMax && row.current.value !== null" class="phase-bar" aria-hidden="true"><i :style="{ width: 100 * Math.max(row.current.value, 0) / phaseMax + '%' }"></i></span>
                <b :class="{ warning: row.current.alarm }">{{ metricValue(row.current.value) }}</b>
              </div>
              <b :class="{ warning: row.voltage.alarm }">{{ metricValue(row.voltage.value) }}</b>
            </div>
            <div v-if="phaseBalance.some(item => item.value !== null)" class="phase-line phase-balance">
              <span>不平衡度</span>
              <b v-for="(item, index) in phaseBalance" :key="index" :class="{ warning: item.alarm }">
                {{ item.value === null ? '—' : item.value.toFixed(2) + '%' }}
              </b>
            </div>
          </div>
        </section>
        <section class="flow-panel" aria-labelledby="screen-flow-title">
          <header class="panel-head">
            <h2 id="screen-flow-title"><Zap :size="17"/>配电功率流</h2>
            <span class="feed" :class="telemetryState.tone">{{ telemetryState.label }}</span>
            <time :datetime="timestamp ? new Date(timestamp).toISOString() : undefined">更新于 {{ liveTime(timestamp) }}</time>
          </header>
          <ScreenPowerFlow :circuits="circuits" :points="pointById" :read="reading" v-model="screenPoint" />
        </section>

        <section v-if="showDiagram" class="diagram-panel" aria-labelledby="room-line-title">
          <header class="panel-head">
            <h2 id="room-line-title"><Zap :size="17" />一次接线图</h2>
            <button v-if="historyAllowed" type="button" class="ov-control" @click="updateRouteQuery({ view: 'load' })">负荷曲线</button>
          </header>
          <DistributionDiagram :points="pointById" :offline="offline" :load="transformerLoad" />
        </section>
        <section v-if="!showDiagram" class="curve-panel" :class="{ 'room-load': isDistributionProject }" aria-labelledby="overview-load-title">
          <header class="panel-head">
            <h2 id="overview-load-title"><ChartNoAxesCombined :size="17" />负荷曲线</h2>
            <button v-if="isDistributionProject" type="button" class="ov-control" @click="updateRouteQuery({ view: null })">一次接线图</button>
            <div class="range-picker" role="group" aria-label="负荷曲线时间范围">
              <button v-for="range in viewRanges" :key="range.hours" type="button" :aria-pressed="range.hours === hours" @click="setHours(range.hours)">{{ range.label }}</button>
            </div>
          </header>
          <div class="chart-summary">
            <div v-for="(stat, index) in loadStats" :key="stat.key" class="chart-stat" :class="stat.key">
              <span>{{ stat.label }}</span><p><strong v-reveal="{ kind: 'number', key: entryKey(feedPoint + stat.key), ready: stat.value !== null, order: index }"
                class="number">{{ metricValue(stat.value) }}</strong><small>kW</small></p>
            </div>
          </div>
          <div class="chart-area"><OverviewLoadChart :range="screenSeries.range" :selection="feedPoint" :label="circuit.name + '有功功率曲线'" :samples="screenSeries.samples" :backfill-ranges="history?.backfillRanges" :hours="hours"
            :empty="emptyHistory" :loading-message="historyLoadingMessage" :error="historyError" :unit="history?.unit || 'kW'" /></div>
          <footer class="chart-foot">
            <span class="chart-key"><i></i>{{ circuit.name }} · 有功功率</span>
            <span v-if="screenSeries.caption" class="chart-span">{{ screenSeries.caption }}</span>
            <span v-if="historyError && history" class="chart-warning">显示上次历史记录</span>
          </footer>
        </section>

        <template v-if="allows('alarms.view')">
        <section class="alarms-panel" aria-labelledby="overview-alarms-title">
          <header class="panel-head">
            <h2 id="overview-alarms-title"><Bell :size="16" />实时告警</h2>
            <span v-if="screenAlarms.length" class="panel-subtitle">{{ activeAlarms?.length ? '未恢复优先' : alertMode }}</span>
            <span v-else-if="showQuality && liveAlarmStatus" class="panel-subtitle">近 24 小时无告警</span>
          </header>
          <div class="alarm-counts">
            <span :data-alarm-level="activeAlarmLevel">未恢复告警 <b>{{ countValue(liveAlarmStatus || activeAlarms?.length ? activeAlarms?.length : undefined) }}</b></span>
            <span :data-alarm-level="highestAlarmLevel(todayAlarms)">今日告警 <b>{{ countValue(liveAlarmStatus || todayCount ? todayCount : undefined) }}</b></span>
          </div>
          <div v-if="screenAlarms.length" class="alarm-list" tabindex="0" role="region" aria-label="近期告警记录">
            <a v-for="event in screenAlarms" :key="event.id" class="alarm-link" data-quiet :href="alarmHref(event)" :title="event.message" :data-alarm-level="event.level">
              <span class="alarm-level-tag">{{ alarmLevelNames[event.level] }}</span>
              <strong>{{ event.message }}</strong>
              <span :class="alarmTone[alarmState(event)]">{{ alarmStateLabel(event) }}</span>
              <span>{{ event.device }}<template v-if="event.pointId"> · {{ event.pointId }}</template></span>
              <time>{{ stamp(event.start) }}</time>
            </a>
          </div>
          <div v-else class="alarm-empty" :class="{ healthy: events && !alarmError }" role="status">
            <template v-if="liveAlarmStatus">
              <CircleCheck :size="28" :stroke-width="1.5" aria-hidden="true" />
              <div>暂无告警记录<time v-if="alarmUpdatedAt">上次检查 {{ liveTime(alarmUpdatedAt) }}</time></div>
            </template>
            <template v-else>{{ alarmError ? '暂时无法读取告警' : !events ? '正在读取告警…' : '采集数据不足，告警状态待确认' }}</template>
          </div>
        </section>

        <section class="distribution-panel" aria-labelledby="overview-levels-title">
          <header class="panel-head">
            <h2 id="overview-levels-title"><Gauge :size="17" />{{ showQuality ? '测点质量' : '告警分布' }}</h2>
            <span class="panel-subtitle">{{ showQuality ? '实时' : '近 24 小时' }}</span>
          </header>
          <div class="distribution-body">
            <div class="donut" :aria-label="showQuality ? `实时测点 ${screenTotal} 个` : `近 24 小时告警 ${countValue(screenTotal)} 条`">
              <svg viewBox="0 0 100 100" aria-hidden="true">
                <circle cx="50" cy="50" r="41" fill="none" stroke="var(--ov-line)" stroke-width="8" />
                <circle v-for="(level, index) in screenDistribution" :key="level.level" v-show="level.ratio > 0"
                  :data-alarm-level="showQuality ? undefined : level.level" :data-quality="showQuality ? level.level : undefined"
                  v-reveal="{ kind: 'arc', key: entryKey('alarm-arc-' + level.level), ready: level.count !== undefined, quiet: level.ratio === 0,
                    transition: 'arc', order: index }"
                  :style="{ '--workspace-reveal-arc': level.ratio + ' ' + (100 - level.ratio) }"
                  cx="50" cy="50" r="41" fill="none" stroke-width="8" pathLength="100" :stroke-dasharray="`${level.ratio} ${100 - level.ratio}`" :stroke-dashoffset="-level.offset" transform="rotate(-90 50 50)" />
              </svg>
              <div class="donut-label"><strong class="number" v-reveal="{ kind: 'number', key: entryKey('screen-total-' + showQuality), ready: screenTotal !== undefined }">{{ countValue(screenTotal) }}</strong><span>{{ showQuality ? '实时测点' : '告警总数' }}</span></div>
            </div>
            <div class="level-list">
              <div v-for="level in screenDistribution" :key="level.level" :data-alarm-level="showQuality ? undefined : level.level"
                :data-quality="showQuality ? level.level : undefined">
                <i></i><span>{{ level.label }}</span><b class="number">{{ countValue(level.count) }}</b>
                <small v-if="screenTotal">{{ Math.round(level.ratio) }}%</small>
              </div>
            </div>
          </div>
        </section>

        <section class="rank-panel" aria-labelledby="overview-rank-title">
          <header class="panel-head">
            <h2 id="overview-rank-title"><ListOrdered :size="16" />{{ showFeeders ? '出线有功功率' : '告警设备排行' }}</h2>
            <span class="panel-subtitle">{{ showFeeders ? '实时 · kW' : '近 24 小时' }}</span>
          </header>
          <div v-if="showFeeders" class="rank-body feeder-ranks">
            <div v-for="row in branches.circuits.slice(0, 4)" :key="row.id" class="alarm-rank-row"
              :class="{ warning: row.alarm || (row.value !== null && row.value < 0) }">
              <span class="rank-name" :title="row.name">{{ row.name }}</span>
              <span class="rank-track" aria-hidden="true"><i :style="{ width: feederScale ? Math.abs(row.value ?? 0) / feederScale * 100 + '%' : '0' }"></i></span>
              <strong class="number">{{ metricValue(row.value) }}</strong>
            </div>
          </div>
          <div v-else-if="topDevices.length" class="rank-body">
            <div v-for="([name, count], index) in topDevices" :key="name" class="alarm-rank-row">
              <span class="rank-num number">{{ String(index + 1).padStart(2, '0') }}</span><span class="rank-name" :title="name">{{ name }}</span>
              <span class="rank-track"><i v-reveal="{ kind: 'bar', key: entryKey('rank-' + name), ready: screenEntryRank.has(name),
                transition: 'width', transitionReady: true, transitionTarget: String(count / topDevices[0]![1]), order: index }"
                :style="{ width: `${100 * count / topDevices[0]![1]}%` }"></i></span>
              <strong class="number">{{ count }}</strong>
            </div>
          </div>
          <div v-else class="alarm-empty" :class="{ healthy: events && !alarmError }" role="status">
            <CircleCheck v-if="liveAlarmStatus" :size="24" :stroke-width="1.5" aria-hidden="true" />
            {{ alarmError ? '告警排行暂不可用' : !events ? '正在读取告警排行…' : liveAlarmStatus ? '近 24 小时无设备告警排行' : '等待有效采集数据' }}
          </div>
        </section>
        </template>
      </div>
    </div>
  </main>
</template>

<style scoped src="./overview.css"></style>
<style scoped src="./overview-business.css"></style>
