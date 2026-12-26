import { calculateEnergy, HOUR, powerIntervals, type EnergyHours, type EnergyReading, type Span } from './energy'
import type { HistorySample } from './useMonitoringFeed'

export const SITE_OFFSET = 8 * HOUR
export const DAY = 24 * HOUR
export const tariffKinds = ['峰', '平', '谷'] as const
export type TariffKind = typeof tariffKinds[number]
export type TariffBand = { start: string; end: string; kind: TariffKind }
export type TariffPlan = { rates: Record<TariffKind, number>; bands: TariffBand[] }
type ParsedBand = { start: number; end: number; kind: TariffKind }
export type TariffSlice = Span & EnergyReading & { kind: TariffKind; price: number; cost: number | null }

export const defaultPlan: TariffPlan = {
  rates: { 峰: 0.86, 平: 0.58, 谷: 0.31 },
  bands: [
    { start: '00:00', end: '07:00', kind: '谷' },
    { start: '07:00', end: '10:00', kind: '平' },
    { start: '10:00', end: '12:00', kind: '峰' },
    { start: '12:00', end: '17:00', kind: '平' },
    { start: '17:00', end: '21:00', kind: '峰' },
    { start: '21:00', end: '24:00', kind: '谷' },
  ],
}

const date = (time: number) => new Date(time + SITE_OFFSET).toISOString()
export const siteDate = (time: number) => date(time).slice(0, 10)
export const siteDateTime = (time: number, showSeconds = false) => date(time).slice(0, showSeconds ? 19 : 16).replace('T', ' ')

export function siteDayStart(day: string) {
  const time = Date.parse(day + 'T00:00:00+08:00')
  return Number.isFinite(time) && siteDate(time) === day ? time : null
}

export function siteHourLabels(day: string) {
  const start = siteDayStart(day)
  if (start === null) return []
  return Array.from({ length: 24 }, (_, hour) => ({
    start: start + hour * HOUR, end: start + (hour + 1) * HOUR, hour: String(hour).padStart(2, '0') + ':00',
  }))
}

function parseClock(value: string, allowEndOfDay: boolean) {
  if (typeof value !== 'string') return null
  if (allowEndOfDay && value === '24:00') return 1440
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3))
}

export function validateTariffPlan(plan: TariffPlan): { bands: ParsedBand[]; error: string } {
  if (tariffKinds.some(kind => !Number.isFinite(plan.rates?.[kind]) || plan.rates[kind] < 0)) return { bands: [], error: '请为峰、平、谷填写非负数字单价。' }
  if (!Array.isArray(plan.bands) || !plan.bands.length) return { bands: [], error: '请至少填写一个分时时段。' }
  const bands: ParsedBand[] = []
  for (const [index, band] of plan.bands.entries()) {
    const start = parseClock(band?.start, false)
    const end = parseClock(band?.end, true)
    if (start === null || end === null || start >= end || !tariffKinds.includes(band?.kind)) {
      return { bands: [], error: '第 ' + (index + 1) + ' 行时间不正确。请填写递增的 HH:mm，末段可填 24:00。' }
    }
    bands.push({ start, end, kind: band.kind })
  }
  bands.sort((a, b) => a.start - b.start)
  let next = 0
  for (const band of bands) {
    if (band.start < next) return { bands: [], error: '时段有重叠，请检查起止时间。' }
    if (band.start > next) return { bands: [], error: '时段有空档，请连续覆盖 00:00 至 24:00。' }
    next = band.end
  }
  return next === 1440 ? { bands, error: '' } : { bands: [], error: '时段未覆盖至 24:00。' }
}

export function tariffSlices(samples: HistorySample[], hours: EnergyHours, window: Span, plan: TariffPlan): TariffSlice[] {
  const { bands, error } = validateTariffPlan(plan)
  if (error || window.end <= window.start) return []
  const intervals = powerIntervals(samples, hours)
  const rows: TariffSlice[] = []
  for (let day = siteDayStart(siteDate(window.start))!; day < window.end; day += DAY) {
    for (const band of bands) {
      const start = Math.max(window.start, day + band.start * 60_000)
      const end = Math.min(window.end, day + band.end * 60_000)
      if (end <= start) continue
      const reading = calculateEnergy(intervals, { start, end })
      const price = plan.rates[band.kind]
      rows.push({ start, end, kind: band.kind, price, ...reading, cost: reading.energy === null ? null : reading.energy * price })
    }
  }
  return rows
}

export function sumTariffSlices(rows: TariffSlice[]) {
  let energy: number | null = null
  let cost: number | null = null
  let duration = 0
  let valid = 0
  for (const row of rows) {
    const length = row.end - row.start
    duration += length
    valid += length * row.coverage
    if (row.energy !== null) energy = (energy ?? 0) + row.energy
    if (row.cost !== null) cost = (cost ?? 0) + row.cost
  }
  return { energy, cost, coverage: duration > 0 ? valid / duration : 0 }
}
