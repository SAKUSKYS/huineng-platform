import { alarmLevelNames } from './alarmLevels'
import type { AlarmLevel } from './useMonitoringFeed'
import { sceneNames, type SceneId } from './projectScenes'
export type SiteProfile = Exclude<SceneId, 'microgrid'>
type Energy = { energyKwh: number | null; chargeKwh: number | null; dischargeKwh: number | null; coverage: number | null }
export type Sample = { time: number; powerKw: number | null }
type Alarm = { id: string; device: string; pointId: string | null; message: string; level: number; start: number }
export interface Site {
  id: string
  name: string
  port: number
  release?: string
  profile: SiteProfile
  status: 'online' | 'offline' | 'protected' | 'unknown'
  source: 'simulation' | null
  updatedAt: number | null
  onlineDevices: number | null
  totalDevices: number | null
  powerKw: number | null
  soc: number | null
  today: Energy
  yesterday: Energy
  alarms: Alarm[] | null
  trend: Sample[]
}
export type Snapshot = { timestamp: number; sites: Site[] }
export const meta = {
  distribution: { title: '配电负荷', energy: '用电量', image: 'room-power', tone: 'var(--theme-chart-primary)' },
  solar: { title: '光伏出力', energy: '发电量', image: 'pv-field', tone: 'var(--theme-chart-3)' },
  storage: { title: '储能功率', energy: '充电 / 放电', image: 'battery-park', tone: 'var(--theme-chart-2)' },
}
export const serviceState = { online: '在线', offline: '离线', protected: '需授权', unknown: '状态未知' }
export function siteUrl(site: Site, path = '') {
  return ['127.0.0.1', 'localhost'].includes(location.hostname) && Number.isInteger(site.port) && site.port > 0 && site.port < 65536
    ? 'http://' + location.hostname + ':' + site.port + '/' + path : ''
}
const numberFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
export const fmt = (value?: number | null) => value == null || !Number.isFinite(value) ? '—' : numberFormat.format(value)
export const clock = (epoch?: number | null, date = false) => epoch ? new Date(epoch + 28800000).toISOString().slice(date ? 5 : 11, 19).replace('T', ' ') : '—'
export const pct = (value: number | null) => value == null ? '—' : fmt(value * 100) + '%'
export const quantity = (s: Site, period: 'today' | 'yesterday') => {
  const day = s[period]
  return s.profile === 'storage' ? fmt(day?.chargeKwh) + ' / ' + fmt(day?.dischargeKwh) : fmt(day?.energyKwh)
}
export function comparison(s: Site) {
  if ((s.today?.coverage ?? 0) < 0.9 || (s.yesterday?.coverage ?? 0) < 0.9) return null
  const metric = s.profile === 'storage' ? 'dischargeKwh' : 'energyKwh'
  const current = s.today[metric], base = s.yesterday[metric]
  return current == null || base == null || base <= 0 ? null : (current - base) / base
}
export function movement(s: Site) {
  const delta = comparison(s)
  return delta == null ? '—' : (delta > 0 ? '+' : '') + pct(delta)
}
export function siteName(s: Site) { return s.name || sceneNames[s.profile] }
export function monitoringState(s: Site) {
  return s.status !== 'online' ? serviceState[s.status] : s.powerKw == null ? '功率缺测' :
    !s.totalDevices ? '无设备数据' : s.onlineDevices !== s.totalDevices ? '设备离线' : '正常'
}
export const mainPoint = { distribution: 'in1.p', solar: 'pv1.p', storage: 'ess1.p' }
export function siteHistory(site: Site, point: string, hours: number, at?: number) {
  if (!point || site.status !== 'online') return ''
  return siteUrl(site, '#/history?point=' + encodeURIComponent(point) + '&hours=' + hours + (at ? '&at=' + at : ''))
}
export function incidents(s: Site) {
  const items = (s.alarms || []).map(a => ({
    site: s, id: a.id, point: a.pointId, priority: a.level, level: alarmLevelNames[a.level as AlarmLevel] ?? '告警',
    time: a.start, device: a.device, message: a.message,
    url: siteUrl(s, '#/alarms?alarm=' + encodeURIComponent(a.id)),
  }))
  const state = monitoringState(s)
  if (state !== '正常') items.push({ site: s, id: 'communication', point: null, priority: 0, level: '通信', time: 0,
    device: '—', message: state, url: s.status === 'online' ? siteUrl(s, '#/devices') : '' })
  return items
}
export const step = 15 * 60 * 1000
export function linePath(samples: Sample[], x: (t: number) => number, y: (n: number) => number) {
  let path = '', last: number | undefined
  for (const sample of samples) {
    if (sample.powerKw == null) { last = undefined; continue }
    const point = x(sample.time).toFixed(2) + ',' + y(sample.powerKw).toFixed(2)
    path += last !== undefined && sample.time - last === step ? 'L' + point : 'M' + point + 'h0.01'
    last = sample.time
  }
  return path
}

// The gateway returns the current, unfinished quarter as the last bucket.
// Show it on the trace, but keep it out of extrema and comparisons.
export function stationSeries(site: Site, end: number, hours: number) {
  const samples = new Map<number, number>()
  if (site.status === 'online') {
    for (const { time, powerKw } of site.trend) {
      if (powerKw != null && Number.isFinite(powerKw)) samples.set(time, powerKw)
    }
  }
  const data = Array.from({ length: hours * 4 }, (_, i) => {
    const time = end - (hours * 4 - i - 1) * step
    return { time, powerKw: samples.get(time) ?? null }
  })
  const previous = data.map(({ time }) => ({
    time, powerKw: time === end ? null : samples.get(time - 96 * step) ?? null,
  }))
  type Reading = { time: number; value: number }
  let peak: Reading | undefined, valley: Reading | undefined, deviation: Reading | undefined
  let total = 0, valid = 0, pairs = 0
  data.forEach(({ time, powerKw }, i) => {
    if (time === end || powerKw == null) return
    if (!peak || powerKw > peak.value) peak = { time, value: powerKw }
    if (!valley || powerKw < valley.value) valley = { time, value: powerKw }
    total += powerKw
    valid++
    const prior = previous[i].powerKw
    if (prior == null) return
    pairs++
    const difference = powerKw - prior
    if (!deviation || Math.abs(difference) > Math.abs(deviation.value)) deviation = { time, value: difference }
  })
  return { site, id: site.id, label: sceneNames[site.profile], color: meta[site.profile].tone,
    data, previous, peak, valley, deviation, pairs, mean: valid ? total / valid : null, valid }
}
export type StationSeries = ReturnType<typeof stationSeries>
export function signedValue(value?: number) {
  return (value != null && value > 0 ? '+' : '') + fmt(value)
}
