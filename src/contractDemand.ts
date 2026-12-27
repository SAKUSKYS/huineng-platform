import { DAY, siteDate } from './energyCalendar'
import { demandDays, demandWindow, type DemandSlot } from './demandAnalysis'
import type { HistorySample } from './useMonitoringFeed'

export type Contract = {
  current: number
  price: number
  allowance: number
  multiplier: number
  growth: number
  proposed: number | null
}
type Measured = DemandSlot & { demand: number }

export function demandEvidence(samples: HistorySample[], latest: number) {
  const start = Math.ceil((latest - 7 * DAY) / demandWindow) * demandWindow
  const end = Math.floor(latest / demandWindow) * demandWindow
  const dates = Array.from({ length: 8 }, (_, i) => siteDate(end - (7 - i) * DAY))
  const days = demandDays(samples, dates, 0, 1440, end).map(day => {
    const slots = day.slots.filter(row => row.start >= start)
    const valid = slots.filter((s): s is Measured => s.demand !== null)
    const peak = valid.reduce<Measured | null>((best, s) => !best || s.demand > best.demand ? s : best, null)
    return { date: day.date, slots, valid, peak }
  }).filter(d => d.slots.length)
  const readings = days.flatMap(d => d.valid).sort((a,b) => b.demand - a.demand || a.start - b.start)
  const distinct = new Set<number>()
  const peaks = readings.filter(s => {
    // One row per local hour keeps a single sustained spike from crowding out other peaks.
    const hour = Math.floor(s.start / 3_600_000)
    if (distinct.has(hour)) return false
    distinct.add(hour)
    return true
  }).slice(0, 8)
  const count = readings.length
  const total = (end - start) / demandWindow
  const p95 = count ? readings[count - Math.ceil(count * .95)].demand : null
  return { days, start, end, count, total, peaks, readings, p95, complete: count === total, peak: peaks[0] ?? null }
}

export function contractError(c: Contract) {
  const kw = (n: number) => Number.isFinite(n) && n > 0 && n <= 1e7
  if (!kw(c.current)) return '请填写当前合同需量，范围 0 至 1000 万 kW（不含 0）'
  if (!Number.isFinite(c.price) || c.price <= 0 || c.price > 10000) return '请填写每千瓦需量单价，最高 10000 元'
  if (!Number.isFinite(c.allowance) || c.allowance < 0 || c.allowance > 100) return '请填写 0 至 100% 的超限宽限'
  if (!Number.isFinite(c.multiplier) || c.multiplier < 1 || c.multiplier > 100) return '请填写 1 至 100 倍的超限倍率'
  if (!Number.isFinite(c.growth) || c.growth < 0 || c.growth > 100) return '负荷增长范围为 0 至 100%'
  if (c.proposed !== null && !kw(c.proposed)) return '拟申报需量须为正数，最高 1000 万 kW'
  return ''
}

const currency = (amount: number) => Math.round(amount * 100) / 100

// A user-defined, single-cycle linear charge. The allowance only affects
// excess demand. It does not reduce the declared base charge.
export function quoteContract(c: Contract, kw: number, peak: number) {
  const ceiling = kw * (1 + c.allowance / 100)
  const excess = peak - ceiling > 1e-8 ? peak - ceiling : 0
  const base = currency(c.price * kw)
  const extra = currency(excess * c.multiplier * c.price)
  return { kw, ceiling, excess, base, extra, total: currency(base + extra) }
}

export function evaluateContract(c: Contract, observed: ReturnType<typeof demandEvidence>) {
  const p = observed.peak?.demand
  if (contractError(c) || p == null || p <= 0 || p > 1e7) return null
  const peak = p * (1 + c.growth / 100)
  const current = quoteContract(c, c.current, peak)
  const boundary = peak / (1 + c.allowance / 100)
  // The piecewise linear tariff changes slope at the allowance boundary.
  // Compare the surrounding whole kW choices and leave the contract unchanged.
  const ceiling = Math.ceil(boundary - 1e-8)
  const options = new Map<number, string[]>()
  function append(kw: number, title: string) {
    if (kw > 0 && kw <= 1e7) options.set(kw, [...(options.get(kw) ?? []), title])
  }
  append(c.current, '现合同')
  if (c.proposed !== null) append(c.proposed, '拟申报')
  append(ceiling, '免超限临界值')
  append(ceiling - 1, '临界值下调 1 kW')
  append(Math.ceil(peak - 1e-8), '覆盖峰值')
  const rows = Array.from(options, ([kw, labels]) => {
    const quote = quoteContract(c, kw, peak)
    return { ...quote, title: labels.join(' / '), difference: currency(quote.total - current.total) }
  })
  const lowest = observed.complete && rows.length > 1
    ? rows.reduce((a, b) => b.total < a.total ? b : a) : null
  const exceeded = observed.readings.filter(r => r.demand > current.ceiling + 1e-8)
  return { peak, rows, lowest, current, exceeded }
}
