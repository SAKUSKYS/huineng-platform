import type { Point } from './model'
import type { HistorySample } from './useMonitoringFeed'

export const HOUR = 3_600_000
export const INCOMER = 'in1.p'
export type EnergyHours = 24 | 168
export type Span = { start: number; end: number }
export type PowerCircuit = { id: string; name: string }
export type Peak = { value: number; time: number }
export type EnergyReading = { energy: number | null; average: number | null; peak: Peak | null; coverage: number }
export type EnergyBucket = Span & EnergyReading
type Interval = Span & { startPower: number; endPower: number }

const stepByHours: Record<EnergyHours, number> = { 24: 4 * 60_000, 168: 24 * 60_000 }
const formatter = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' })
const shortDay = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' })
const shortHour = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function circuitList(points: Point[]): PowerCircuit[] {
  const branches = points
    .filter(point => point.unit === 'kW' && /^out\d+\.p$/.test(point.id))
    .map(point => ({ id: point.id, name: point.device }))
    .sort((a, b) => a.id.localeCompare(b.id, 'zh-CN', { numeric: true }))
  return [{ id: INCOMER, name: points.find(point => point.id === INCOMER)?.device ?? '1号进线' }, ...branches]
}

export const timeText = (time: number) => dateTime.format(time)
export const numberText = (value: number | null | undefined) => value == null ? '—' : formatter.format(value)
export const coverageText = (coverage: number) => coverage === 1 ? '100%' : coverage > 0.999 ? '>99.9%'
  : coverage > 0 && coverage < 0.001 ? '<0.1%' : [Math.floor(coverage * 1000) / 10, '%'].join('')
export const bucketLabel = (time: number, hours: EnergyHours) => (hours === 24 ? shortHour : shortDay).format(time)
export const readHours = (params: URLSearchParams): EnergyHours => params.get('hours') === '168' ? 168 : 24

export function filterHref(page: 'energy' | 'reports' | 'history', hours: EnergyHours, point: string, at?: number) {
  const query = new URLSearchParams({ hours: String(hours), point })
  if (at !== undefined) query.set('at', String(at))
  return '#/' + page + '?' + query.toString()
}

export function powerIntervals(samples: HistorySample[], hours: EnergyHours, step = stepByHours[hours]): Interval[] {
  const result: Interval[] = []
  for (let i = 1; i < samples.length; i++) {
    const previous = samples[i - 1]!
    const current = samples[i]!
    const elapsed = current.time - previous.time
    if (current.breakBefore || !Number.isFinite(elapsed) || elapsed <= 0 || elapsed > step) continue
    if (!hasReading(previous) || !hasReading(current)) continue
    result.push({ start: previous.time, end: current.time, startPower: previous.value, endPower: current.value })
  }
  return result
}

function hasReading(sample: HistorySample): sample is { time: number; value: number } {
  return sample.value !== null && Number.isFinite(sample.value)
}

function energyIn(interval: Interval, start: number, end: number) {
  const duration = interval.end - interval.start
  const delta = interval.endPower - interval.startPower
  const from = interval.startPower + delta * (start - interval.start) / duration
  const to = interval.startPower + delta * (end - interval.start) / duration
  return (from + to) / 2 * (end - start) / HOUR
}

export function calculateEnergy(intervals: Interval[], window: Span, samples: HistorySample[] = [], includeEnd = true): EnergyReading {
  let energy = 0
  let duration = 0
  let peak: Peak | null = null
  for (const interval of intervals) {
    const start = Math.max(interval.start, window.start)
    const end = Math.min(interval.end, window.end)
    if (end <= start) continue
    energy += energyIn(interval, start, end)
    duration += end - start
  }
  for (const sample of samples) {
    if (!hasReading(sample) || sample.time < window.start || sample.time > window.end || (!includeEnd && sample.time === window.end)) continue
    if (!peak || sample.value > peak.value) peak = { value: sample.value, time: sample.time }
  }
  return {
    energy: duration ? energy : null, average: duration ? energy / (duration / HOUR) : null, peak,
    coverage: duration ? Math.min(1, duration / (window.end - window.start)) : 0,
  }
}

export function energyBuckets(samples: HistorySample[], hours: EnergyHours, window: Span): EnergyBucket[] {
  const intervals = powerIntervals(samples, hours)
  const result: EnergyBucket[] = []
  const next = new Date(window.start)
  if (hours === 24) next.setMinutes(0, 0, 0)
  else next.setHours(0, 0, 0, 0)
  for (let start = window.start; start < window.end;) {
    // Hour buckets follow elapsed hours, so repeated wall-clock hours stay distinct.
    if (hours === 24) next.setTime(next.getTime() + HOUR)
    else next.setDate(next.getDate() + 1)
    const end = Math.min(window.end, next.getTime())
    if (end <= start) continue
    result.push({ start, end, ...calculateEnergy(intervals, { start, end }, samples, end === window.end) })
    start = end
  }
  return result
}

export function compareBranches(branches: ReturnType<typeof powerIntervals>[], window: Span) {
  const totals = branches.map(() => 0)
  const pointers = branches.map(() => 0)
  let duration = 0
  while (branches.length && branches.every((branch, index) => pointers[index]! < branch.length)) {
    const current = branches.map((branch, index) => branch[pointers[index]!]!)
    const nextEdge = Math.min(...current.map(interval => interval.end))
    const start = Math.max(window.start, ...current.map(interval => interval.start))
    const end = Math.min(window.end, nextEdge)
    if (end > start) {
      current.forEach((interval, i) => { totals[i] = totals[i]! + energyIn(interval, start, end) })
      duration += end - start
    }
    if (nextEdge >= window.end) break
    current.forEach((interval, i) => { if (interval.end === nextEdge) pointers[i] = pointers[i]! + 1 })
  }
  const combined = totals.reduce((sum, value) => sum + value, 0)
  return {
    energy: totals.map(value => duration ? value : null),
    shares: totals.map(value => duration && combined > 0 && totals.every(total => total >= 0) ? value / combined : null),
    coverage: duration ? Math.min(1, duration / (window.end - window.start)) : 0,
  }
}

export function reportCsv(rows: (string | number | null)[][]) {
  const contents = rows.map(row => row.map(value => {
    if (value === null) return ''
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
    const safe = /^[\s]*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value) ? "'" + value : value
    return '"' + safe.replaceAll('"', '""') + '"'
  }).join(',')).join('\r\n')
  return '\uFEFF' + contents + '\r\n'
}

export function downloadReportCsv(rows: (string | number | null)[][], filename: string) {
  const blob = new Blob([reportCsv(rows)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
