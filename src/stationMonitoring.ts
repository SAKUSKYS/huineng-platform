import { beijingDayStart } from './renewablesDemo'
import { parkSite } from './siteInventory'
import { isDistributionProject, stationName } from './projectProfile'

export const monitoringStep = 5 * 60_000
export const monitoringGroups = { equipment: '设备', safety: '电气安全', environment: '站房环境' } as const
export const monitoringScenarios = { normal: '正常运行', inspection: '异常巡检', offline: '采集异常' } as const
const mainRoom = isDistributionProject ? stationName : '园区主配电室'
export const stationDemoSites = [{ id: parkSite, name: stationName, room: mainRoom }]
if (!isDistributionProject) stationDemoSites.push({ id: 'LOCAL-PARK-02', name: '西区配电站', room: '西区配电室' })
export type MonitoringGroup = keyof typeof monitoringGroups
export type MonitoringScenario = keyof typeof monitoringScenarios
export type MonitoringMetric = {
  id: string; label: string; unit: string; base: number; variation?: number; digits?: number
  states?: Record<number, string>
}
export type MonitoringDevice = {
  id: string; group: MonitoringGroup; kind: string; name: string; code: string; location: string; spec: string; metrics: MonitoringMetric[]
}
export type MonitoringEvent = {
  id: string; deviceId: string; metricId: string; at: number; end: number | null; severity: 'attention' | 'critical' | 'connection';
  title: string; value?: number
}
export type MonitoringStatus = 'normal' | 'attention' | 'critical' | 'connection' | 'unbound'
export const monitoringStatus = { normal: '正常', attention: '需关注', critical: '异常', connection: '采集中断', unbound: '未接入' } as const
export const monitorEventLevels = { attention: '提醒', critical: '异常', connection: '采集异常' } as const

type NumberMetric = [id: string, label: string, unit: string, base: number, variation?: number, digits?: number]
const metric = ([id, label, unit, base, variation, digits]: NumberMetric): MonitoringMetric => ({ id, label, unit, base, variation, digits })
const state = (id: string, label: string, base: number, states: Record<number, string>): MonitoringMetric => (
  { id, label, unit: '', base, states }
)
const numbers = (source: NumberMetric[]) => source.map(metric)
const temperature = (base: number): NumberMetric[] => [
  ['tempA', 'A 相温度', '°C', base - 1, 4.4], ['tempB', 'B 相温度', '°C', base + 2, 5.2],
  ['tempC', 'C 相温度', '°C', base, 4.2],
]

function transformer(name: string, code: string, location: string, kVA: number, base: number, ratio: number): MonitoringDevice {
  return { id: 'transformer', group: 'equipment', kind: '变压器', name, code, location, spec: `干式变压器 · ${kVA.toLocaleString('zh-CN')} kVA`,
    metrics: numbers([['load', '负载率', '%', ratio, 12], ...temperature(base),
      ['capacity', '视在功率', 'kVA', kVA], ['fan', '风机组', '组', 2, 0, 0]]) }
}

function switchgear(name: string, code: string, location: string, voltage: number): MonitoringDevice {
  return { id: 'switchgear', group: 'equipment', kind: '开关柜', name, code, location, spec: `${voltage} kV 进线 · 真空断路器`,
    metrics: [...numbers([['voltage', '母线电压', 'kV', voltage * 1.01, .12, 2],
      ['amp', '馈线电流', 'A', 72, 16], ['contact', '触头最高温度', '°C', 42, 4.1]]),
    state('breaker', '分合位置', 1, { 0: '分位', 1: '合位' }), state('interlock', '联锁反馈', 1, { 0: '未就绪', 1: '就绪' })] }
}

function capacitor(code: string, location: string, rated: number, banks: number): MonitoringDevice {
  return { id: 'capacitor', group: 'equipment', kind: '电容器', name: '低压无功补偿柜', code, location,
    spec: `${banks} 组电容 · ${rated} kvar`,
    metrics: [...numbers([['reactive', '补偿容量', 'kvar', rated, 0, 0],
      ['banks', '投运组数', '组', banks, 0, 0], ['pf', '功率因数', '', .96, .015, 3], ['temperature', '柜内温度', '°C', 35, 3.2]]),
    state('mode', '补偿状态', 1, { 0: '暂停', 1: '自动补偿' })] }
}

function branch(id: string, name: string, code: string, location: string, rated: number, load: number): MonitoringDevice {
  return { id, group: 'equipment', kind: '微断支路', name, code, location, spec: `智能微断 · 额定 ${rated} A`,
    metrics: [...numbers([['amp', '支路电流', 'A', rated * load, rated * .11],
      ['load', '支路负载率', '%', rated], ['contact', '端子温度', '°C', 36 + load * 7, 4], ['leak', '支路剩余电流', 'mA', 7 + load * 9, 3]]),
    state('breaker', '开关位置', 1, { 0: '分位', 1: '合位' })] }
}

function safety(prefix: string, location: string): MonitoringDevice[] {
  return [
    { id: 'leak', group: 'safety', kind: '漏电监测', name: '剩余电流监测器', code: prefix + '-LEK-01', location, spec: '主进线剩余电流与中性线监测',
      metrics: [...numbers([['residual', '剩余电流', 'mA', 82, 17], ['neutral', '中性线电流', 'A', 12, 2.3],
        ['sensorTemp', '检测端温度', '°C', 34, 4]]), state('online', '感知状态', 1, { 1: '在线' })] },
    { id: 'thermo', group: 'safety', kind: '分相测温', name: '电缆接点测温终端', code: prefix + '-THM-01', location, spec: '三相母排接点测温',
      metrics: numbers([...temperature(41), ['spread', '最大相间温差', '°C', 0], ['ambient', '柜内温度', '°C', 29, 2.4]]) },
    { id: 'pd', group: 'safety', kind: '局放监测', name: '开关柜局放监测器', code: prefix + '-PD-01', location, spec: '暂态地电压与脉冲计数',
      metrics: numbers([['tev', 'TEV 幅值', 'dBmV', 15, 3.2], ['counts', '脉冲计数', '次/5分钟', 8, 5, 0],
        ['noise', '环境噪声参考', 'dBmV', 7, 1.5]]) },
    { id: 'fire', group: 'safety', kind: '消防电源', name: '消防双路电源监控', code: prefix + '-FPM-01', location, spec: '主路与备用线路独立采样',
      metrics: [...numbers([['main', '主路电压', 'V', 224, 3.3, 0], ['backup', '备用路电压', 'V', 221, 2.6, 0],
        ['frequency', '在供线路频率', 'Hz', 50, .08, 2]]), state('active', '当前供电', 1, { 1: '主路', 2: '备用路' })] },
  ]
}

function environment(prefix: string, room: string): MonitoringDevice[] {
  return [
    { id: 'room-climate', group: 'environment', kind: '温湿度', name: '站房温湿度探头', code: prefix + '-ENV-01', location: room, spec: '室内温湿度及通风反馈',
      metrics: [...numbers([['roomTemp', '室内温度', '°C', 25.8, 1.9], ['humidity', '相对湿度', '%RH', 58.5, 7.6],
        ['airTemp', '回风温度', '°C', 27.2, 1.6]]), state('fans', '通风反馈', 1, { 0: '停运', 1: '运行' })] },
    { id: 'water', group: 'environment', kind: '水浸', name: '电缆沟水浸探测器', code: prefix + '-WTR-01', location: '电缆沟集水区', spec: '浸水接点与积水深度',
      metrics: [state('water', '水浸状态', 0, { 0: '干燥', 1: '探测到水浸' }), ...numbers([['depth', '积水深度', 'mm', 0, 0],
        ['sensorTemp', '探头温度', '°C', 19, 1.1]])] },
    { id: 'smoke', group: 'environment', kind: '烟感', name: '室内烟感探测器', code: prefix + '-SMK-01', location: room, spec: '烟感与通信反馈',
      metrics: [state('smoke', '烟感状态', 0, { 0: '正常', 1: '触发' }), state('link', '通信状态', 1, { 1: '在线' }),
        metric(['power', '模块供电', 'V', 24, .35])] },
  ]
}

const profiles: Record<string, MonitoringDevice[]> = {
  [parkSite]: [
    transformer('1 号配电变压器', 'PARK-TR-001', '低压配电区 · 1 号位', 1250, 64, 68),
    switchgear('主进线开关柜', 'PARK-MT-001', '高压配电区 · AH01', 10),
    capacitor('PARK-CAP-001', '低压配电区 · GG08', 240, 8),
    branch('mcb-light', '公共照明支路', 'PARK-MCB-01', '照明配电箱 AL-01', 32, .48),
    branch('mcb-ac', '生产空调支路', 'PARK-MCB-02', '动力配电箱 AP-02', 63, .68),
    branch('mcb-critical', '应急照明支路', 'PARK-MCB-03', '应急配电箱 ALE-01', 25, .37),
    ...safety('PARK', '主配电室 · 监测柜'),
    ...environment('PARK', mainRoom),
  ],
  'LOCAL-PARK-02': [
    transformer('西区 1 号变压器', 'WEST-TR-001', '西区配电室 · 主变位', 800, 56, 53),
    switchgear('西区出线开关柜', 'WEST-SW-003', '西区高压区 · AH03', 10),
    capacitor('WEST-CAP-002', '西区低压区 · GG04', 180, 6),
    branch('mcb-light', '仓储照明支路', 'WEST-MCB-01', '照明配电箱 WL-01', 32, .44),
    branch('mcb-ac', '西区通风支路', 'WEST-MCB-02', '动力配电箱 WP-02', 40, .54),
    ...safety('WEST', '西区配电室 · 监测柜'),
    ...environment('WEST', '西区配电室'),
  ],
}

export function stationMonitoringDevices(id: string) { return profiles[id] ?? [] }

const hour = 3_600_000
export function stationMonitoringEvents(siteId: string, scenario: MonitoringScenario, anchor: number): MonitoringEvent[] {
  if (!profiles[siteId]) return []
  const west = siteId !== parkSite
  if (scenario === 'offline') return [
    { id: 'capture-climate', deviceId: 'room-climate', metricId: 'roomTemp', at: anchor - .5 * hour, end: null,
      title: '环境网关采集中断', severity: 'connection' },
    { id: 'capture-pd', deviceId: 'pd', metricId: 'tev', at: anchor - .75 * hour, end: null,
      title: '局放采集通道中断', severity: 'connection' },
    { id: 'capture-switch', deviceId: 'switchgear', metricId: 'voltage', at: anchor - 4 * hour, end: anchor - 3.5 * hour,
      title: '开关柜采集恢复', severity: 'connection' },
  ]
  const historical: MonitoringEvent[] = [{
    id: 'recovered-thermal', deviceId: 'thermo', metricId: 'tempB', at: anchor - 4.5 * hour, end: anchor - 3.75 * hour,
    title: 'B 相接点温度异常', severity: 'attention', value: west ? 67.8 : 75.2,
  }]
  if (scenario === 'normal') return historical
  return [
    { id: 'leak-rise', deviceId: 'leak', metricId: 'residual', at: anchor - .75 * hour, end: null,
      title: '剩余电流异常升高', severity: 'critical', value: west ? 356 : 418 },
    { id: 'wet', deviceId: 'water', metricId: 'water', at: anchor - .5 * hour, end: null,
      title: '电缆沟感知水浸', severity: 'critical', value: 1 },
    { id: 'fire-fallback', deviceId: 'fire', metricId: 'main', at: anchor - 2.25 * hour, end: anchor - 1.5 * hour,
      title: '主路电压异常，备用路供电', severity: 'critical', value: west ? 130 : 137 },
    { id: 'pd-spike', deviceId: 'pd', metricId: 'tev', at: anchor - 6 * hour, end: anchor - 5.25 * hour,
      title: '局放幅值波动', severity: 'attention', value: west ? 37.2 : 41.5 },
    { id: 'mcb-open', deviceId: 'mcb-ac', metricId: 'breaker', at: anchor - 2 * hour, end: null,
      title: '支路开关反馈分位', severity: 'attention', value: 0 },
    { id: 'tr-hot', deviceId: 'transformer', metricId: 'tempB', at: anchor - 1.25 * hour, end: null,
      title: '变压器 B 相温度异常', severity: 'attention', value: west ? 91.4 : 98.4 },
    ...historical,
  ]
}

export function stationDeviceStatus(device: MonitoringDevice, at: number, events: MonitoringEvent[]): MonitoringStatus {
  const active = events.filter(event => event.deviceId === device.id && at >= event.at && (event.end === null || at < event.end))
  if (active.some(event => event.severity === 'connection')) return 'connection'
  if (active.some(event => event.severity === 'critical')) return 'critical'
  return active.length ? 'attention' : 'normal'
}

export function stationMetricReading(device: MonitoringDevice, key: string, timestamp: number, events: MonitoringEvent[], siteId: string): number | null {
  const chosen = device.metrics.find(item => item.id === key)
  if (!chosen) return null
  const active = events.find(event => event.deviceId === device.id && timestamp >= event.at && (event.end === null || timestamp < event.end))
  if (active?.severity === 'connection') return null
  if (active?.metricId === key && active.value !== undefined) return active.value
  const fraction = (timestamp - beijingDayStart(timestamp)) / (hour * 24)
  const phase = siteId === parkSite ? .1 : 1.05
  const wave = .68 * Math.sin(fraction * 2 * Math.PI - 2) +
    .23 * Math.sin(fraction * 8 * Math.PI + phase) + .09 * Math.sin(fraction * 26 * Math.PI + chosen.label.length)
  if (device.id === 'capacitor') {
    const banks = device.metrics.find(item => item.id === 'banks')?.base ?? 0
    const count = Math.max(1, Math.min(banks, Math.round(banks * (.62 + wave * .31))))
    if (key === 'banks') return count
    if (key === 'reactive') return count * chosen.base / banks
  }
  if (device.id === 'transformer' && key === 'capacity') {
    return chosen.base * (stationMetricReading(device, 'load', timestamp, events, siteId) ?? 0) / 100
  }
  if (device.kind === '微断支路') {
    if (active?.metricId === 'breaker' && ['amp', 'load'].includes(key)) return 0
    if (key === 'load') return 100 * (stationMetricReading(device, 'amp', timestamp, events, siteId) ?? 0) / chosen.base
  }
  if (device.id === 'thermo' && key === 'spread') {
    const values = ['tempA', 'tempB', 'tempC'].map(id => stationMetricReading(device, id, timestamp, events, siteId) ?? 0)
    return Math.max(...values) - Math.min(...values)
  }
  if (device.id === 'fire' && key === 'active' && active?.metricId === 'main') return 2
  if (device.id === 'water' && key === 'depth' && active?.metricId === 'water') return 18 + wave * 3
  if (device.id === 'pd' && key === 'counts' && active?.metricId === 'tev') return 56 + Math.round(wave * 8)
  if (chosen.states) return chosen.base
  const value = Math.max(0, chosen.base + (chosen.variation ?? 0) * wave)
  return Number(value.toFixed(chosen.digits ?? 1))
}

export function monitoringValue(value: number | null, metric: MonitoringMetric) {
  if (value === null) return '—'
  if (metric.states) return metric.states[value] ?? '—'
  return value.toLocaleString('zh-CN', { maximumFractionDigits: metric.digits ?? 1 })
}
