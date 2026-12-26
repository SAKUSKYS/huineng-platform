import { cabinets } from './distributionRoom'
import type { Point, Telemetry } from './model'
import { isValidPoint } from './pointDisplay'

export const electricalMetrics = [
  { id: 'ia', label: '三相电流', keys: ['ia', 'ib', 'ic'], unit: 'A', names: ['A 相', 'B 相', 'C 相'] },
  { id: 'vab', label: '线间电压', keys: ['vab', 'vbc', 'vca'], unit: 'V', names: ['AB', 'BC', 'CA'] },
  { id: 'uab', label: '线间电压', keys: ['uab', 'ubc', 'uca'], unit: 'kV', names: ['AB', 'BC', 'CA'] },
  { id: 'ua', label: '三相电压', keys: ['ua', 'ub', 'uc'], unit: 'V', names: ['A 相', 'B 相', 'C 相'] },
  { id: 'load', label: '主变负载率', keys: ['kva'], unit: '%' },
  { id: 'p', label: '有功功率', keys: ['p'], unit: 'kW' },
  { id: 'q', label: '无功功率', keys: ['q'], unit: 'kvar' },
  { id: 'kva', label: '视在功率', keys: ['kva'], unit: 'kVA' },
  { id: 'pf', label: '功率因数', keys: ['pf'], unit: '' },
  { id: 'temp', label: '设备温度', keys: ['temp'], unit: '℃' },
  { id: 'f', label: '频率', keys: ['f'], unit: 'Hz' },
  { id: 'i', label: '电流', keys: ['i'], unit: 'A' },
  { id: 'u', label: '线电压', keys: ['u'], unit: 'V' },
  { id: 'thdu', label: '电压畸变率', keys: ['thdu'], unit: '%' },
  { id: 'thdi', label: '电流畸变率', keys: ['thdi'], unit: '%' },
  { id: 'unbu', label: '电压不平衡度', keys: ['unbu'], unit: '%' },
  { id: 'unbi', label: '电流不平衡度', keys: ['unbi'], unit: '%' },
]
const units = new Map<string, string>([['s', '']])
for (const metric of electricalMetrics) {
  if (metric.id !== 'load') for (const key of metric.keys) units.set(key, metric.unit)
}

export function electricalDevices(frame: Telemetry) {
  const online = frame.delivery?.connected && frame.delivery.sentAt != null && frame.scenario !== 'offline'
  return cabinets.flatMap(cabinet => {
    const points = new Map<string, Point>()
    for (const point of frame.points) {
      if (!point.id.startsWith(cabinet.id + '.')) continue
      const key = point.id.slice(cabinet.id.length + 1)
      if (units.has(key)) points.set(key, point)
    }
    if (!points.size) return []
    const valid = (key: string) => {
      const point = points.get(key)
      return online && point && point.unit === units.get(key) && isValidPoint(point)
        && (key !== 's' || point.value === 0 || point.value === 1)
    }
    const read = (key: string) => valid(key) ? points.get(key)!.value : null
    const alarm = (key: string) => Boolean(valid(key) && points.get(key)?.quality === 'alarm')
    const keys = [...points.keys()]
    const count = keys.filter(valid).length
    const state = read('s')
    return [{ ...cabinet, name: [...points.values()][0]!.device, points, read, alarm, count,
      position: state === 1 ? '合位' : state === 0 ? '分位' : '—',
      status: !count ? '失联' : keys.some(alarm) ? '越限' : count < points.size ? '缺测' : '在线' }]
  })
}

export function loadRate(kva: number | null, capacity: number) {
  return kva != null && kva >= 0 && capacity > 0 && Number.isFinite(capacity) ? kva / capacity * 100 : null
}

export type ElectricalLine = { id: string; name: string; current: number | null; available: boolean }
