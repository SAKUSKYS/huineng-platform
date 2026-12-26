import type { Delivery, DeviceBinding, Point, Telemetry } from './model'
import { isLivePoint } from './readingEvidence'
import { gatewayPlant, pvStep } from './solarPlant'
import type { DayGeneration, HistoryFeed, HistorySample } from './useMonitoringFeed'

export type SolarDevice = {
  code: string; name: string; gatewayId: string; binding?: DeviceBinding
  link?: Delivery; points: Map<string, Point>; source: string; keys: Set<string>
}
export type SolarFrame = Pick<SolarDevice, 'code' | 'points' | 'source'>
export const isSolarCode = (id: string) => /^pv\d+$/.test(id)

export function solarDevices(frame?: Telemetry): SolarDevice[] {
  const link = frame?.delivery
  if (!frame || !link) return []
  // Older accounts may have permission for history but no live point register.
  if (!frame.points.length && !frame.site?.bindings && !link.channels) {
    return [{ code: 'pv1', name: '光伏逆变器', gatewayId: link.gatewayId, link, keys: new Set(['p','irr','pdc']),
      points: new Map(), source: '暂无有效测点' }]
  }
  const bindings = new Map(frame.site?.bindings?.filter(b => b.model === 'solar-inverter').map(b => [b.deviceId, b]))
  const grouped = new Map<string, Point[]>([...bindings.keys()].map(code => [code, []]))
  for (const p of frame.points) {
    const code = p.id.split('.')[0]
    if (!bindings.has(code) && (bindings.size || !isSolarCode(code))) continue
    if (!grouped.has(code)) grouped.set(code, [])
    grouped.get(code)!.push(p)
  }
  return [...grouped].map(([code, rows]) => {
    const binding = bindings.get(code)
    const gatewayId = binding?.gatewayId ?? rows[0]?.gatewayId ?? link.gatewayId
    const channel = link.channels ? link.channels.find(item => item.gatewayId === gatewayId) : link
    const points = new Map<string, Point>()
    const keys = new Set<string>()
    for (const p of rows) {
      if (p.gatewayId && p.gatewayId !== gatewayId) continue
      const key = p.id.slice(code.length + 1)
      keys.add(key)
      if (link.connected && channel?.connected && channel.sentAt != null && frame.scenario !== 'offline' &&
          link.sentAt === frame.timestamp && isLivePoint(p) &&
          (channel.mode === 'ingest' ? p.time <= channel.sentAt : p.time === channel.sentAt)) points.set(key, p)
    }
    const source = !link.connected || !channel?.connected ? (channel?.sentAt ? '网关上报中断' : '等待网关首次上报')
      : frame.scenario === 'offline' ? '网关在线 · 离线场景' : !points.size ? '暂无有效测点'
      : channel.mode === 'ingest' ? '设备上报' : '网关仿真'
    return { code, name: binding?.name || rows[0]?.device || code, binding, gatewayId, link: channel, points, keys, source }
  })
}

export function plantRating(devices: SolarDevice[]) {
  if (devices.length === 1 && !devices[0].binding && devices[0].code === 'pv1' && devices[0].link?.mode === 'simulation') return gatewayPlant
  const sum = (key: 'ratedKw' | 'dcKwp') => devices.length && devices.every(d => (d.binding?.[key] ?? 0) > 0)
    ? devices.reduce((s, d) => s + d.binding![key]!, 0) : undefined
  return { dc: sum('dcKwp'), ac: sum('ratedKw'), tilt: undefined }
}

// Sum only additive quantities. An aggregate never links to a physical measurement.
export function solarFrame(devices: SolarDevice[]): SolarFrame | undefined {
  if (devices.length < 2) return devices[0]
  const points = new Map<string, Point>()
  const dc = plantRating(devices).dc
  for (const key of ['p','pdc','q','irr','s','temp','panel','eff']) {
    const values = devices.map(d => d.points.get(key)).filter(isLivePoint)
    if (values.length !== devices.length || values.some(p => p.unit !== values[0].unit)) continue
    let value = values.reduce((s, p) => s + p.value, 0)
    if (key === 'irr') value = dc ? values.reduce((s, p, i) => s + p.value * devices[i].binding!.dcKwp!, 0) / dc : value / values.length
    if (key === 'panel' || key === 'temp') value = Math.max(...values.map(p => p.value))
    if (key === 's') {
      if (!values.every(p => p.value === values[0].value)) continue
      value = values[0].value
    }
    if (key === 'eff') {
      const ac = points.get('p')?.value, input = points.get('pdc')?.value
      if (ac == null || !input || input < 0) continue
      value = ac / input * 100
    }
    points.set(key, { id: 'station.' + key, device: '全站', name: values[0].name, unit: values[0].unit, value,
      quality: values.some(p => p.quality === 'alarm') ? 'alarm' : 'good', time: Math.max(...values.map(p => p.time)) })
  }
  const available = devices.filter(d => d.points.has('p')).length
  return { code: 'station', points, source: '有功有效 ' + available + '/' + devices.length + ' 台' }
}

export type SolarKey = 'p' | 'pdc' | 'irr'
export type SolarHistory = Map<string, HistoryFeed>
export function dayGeneration(devices: SolarDevice[], history: SolarHistory, key: 'today' | 'yesterday') {
  const readings = devices.map(d => history.get(d.code + '.p')?.[key])
  if (!readings.some(Boolean)) return
  const available = readings.filter((r): r is DayGeneration => !!r && Number.isFinite(r.energyKwh) && r.coverage > 0 && r.coverage <= 1)
  return { partial: available.length > 0 && available.length < devices.length,
    energy: available.length ? available.reduce((s, r) => s + r.energyKwh!, 0) : null,
    coverage: available.reduce((s, r) => s + r.coverage, 0) / devices.length }
}

// Gateways have independent clocks. Align the union of their measurement times
// only within the same valid intervals used for energy integration. Never bridge
// a null sample, a gap longer than the query step or a missing device.
export function solarHistory(devices: SolarDevice[], history: SolarHistory, key: SolarKey) {
  const feeds = devices.map(d => history.get(d.code + '.' + key))
  const backfillRanges = feeds.flatMap(item => item?.backfillRanges ?? [])
  const rows = feeds.map(feed => feed?.samples ?? [])
  if (rows.length < 2) return { samples: rows[0] ?? [], backfillRanges }
  const dc = key === 'irr' && plantRating(devices).dc
  const weights = devices.map(d => key !== 'irr' ? 1 : dc ? d.binding!.dcKwp! / dc : 1 / devices.length)
  const times = [...new Set(rows.flatMap(series => series.map(r => r.time)))].sort((a,b) => a - b)
  const indexes = rows.map(() => 0)
  const samples = times.map((time): HistorySample => {
    let value = 0, backfilled = false, receivedAt = 0
    for (let i = 0; i < rows.length; i++) {
      const series = rows[i]
      while (indexes[i] < series.length && series[indexes[i]].time < time) indexes[i]++
      const right = series[indexes[i]], left = series[indexes[i] - 1]
      if (right?.value == null) return { time, value: null }
      if (right.time === time) {
        value += right.value * weights[i]
        if (right.backfilled) {
          backfilled = true
          receivedAt = Math.max(receivedAt, right.receivedAt ?? 0)
        }
      } else {
        if (left?.value == null || right.time - left.time > pvStep) return { time, value: null }
        value += (left.value + (right.value - left.value) * (time - left.time) / (right.time - left.time)) * weights[i]
      }
    }
    return backfilled ? { time, value, backfilled, receivedAt: receivedAt || undefined } : { time, value }
  })
  return { samples, backfillRanges }
}
