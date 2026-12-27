import { calculateEnergy, HOUR, powerIntervals, type EnergyHours, type Span } from './energy'
import { siteDate, siteDateTime } from './energyCalendar'
import { demandSampleStep, demandWindow } from './demandAnalysis'
import { compareTariffs, type ComparisonBook, type Segment } from './tariffComparison'
import type { HistorySample } from './useMonitoringFeed'

type Side = keyof ComparisonBook
type Interval = ReturnType<typeof powerIntervals>[number]
type Mode = 'spread' | 'peak-valley'
export interface ShiftTerms {
  ratio: number
  power: number | null
  limit: number | null
  unitCost: number
  mode: Mode
}
export function shiftError(t: ShiftTerms) {
  if (!Number.isFinite(t.ratio) || t.ratio <= 0 || t.ratio > 100) return '可移比例须大于 0 且不超过 100%'
  for (const [label, n] of [['可移功率', t.power], ['移入上限', t.limit]] as const) {
    if (n !== null && (!Number.isFinite(n) || n <= 0 || n > 1e7)) return label + '须大于 0 且不超过 1000 万 kW'
  }
  if (!Number.isFinite(t.unitCost) || t.unitCost < 0 || t.unitCost > 10000) return '单位成本须在 0 至 10000 元/kWh 之间'
  if (t.mode !== 'spread' && t.mode !== 'peak-valley') return '移峰范围无效'
  return ''
}
type Reading = Span & {
  rule: string; band: string; price: number; min: number; max: number; kw: number; bill: number
  peak: boolean; valley: boolean
}
type Slot = Reading & { delta: number }
type Day = {
  date: string; total: number; reverse: number; readings: Reading[]
}
const quarter = demandWindow / HOUR
const epsilon = 1e-9

function readSlot(span: Span, intervals: Interval[], rates: Segment[], side: Side) {
  const r = calculateEnergy(intervals, span)
  if (r.coverage !== 1 || r.average === null || !rates.length) return null
  let min = Infinity, max = -Infinity
  for (const p of intervals) {
    for (const t of [Math.max(span.start, p.start), Math.min(span.end, p.end)]) {
      const kw = p.startPower + (p.endPower - p.startPower) * ((t - p.start) / (p.end - p.start))
      min = Math.min(min, kw)
      max = Math.max(max, kw)
    }
  }
  // The original bill follows measured power. A constant kW adjustment pays
  // the time-weighted price instead, including minute-level tariff changes.
  let bill = 0, price = 0
  const kinds = new Set<string>()
  for (const segment of rates) {
    const start = Math.max(span.start, segment.start), end = Math.min(span.end, segment.end)
    const rate = segment[side]
    bill += calculateEnergy(intervals, { start, end }).energy! * rate.price
    price += (end - start) / demandWindow * rate.price
    kinds.add(rate.kind)
  }
  const bands = Array.from(kinds)
  return { ...span, min, max, kw: r.average, price, bill, rule: rates[0][side].rule.name, band: bands.join('/'),
    peak: bands.every(k => k === '尖峰' || k === '峰'), valley: bands.every(k => k === '深谷' || k === '谷') }
}

export function shiftWindows(samples: HistorySample[], hours: EnergyHours, span: Span, book: ComparisonBook, side: Side) {
  const days: Day[] = []
  // Do not silently splice unordered or duplicated measurements.
  if (samples.some((s, i) => !Number.isFinite(s.time) || i > 0 && s.time <= samples[i - 1].time)) return null
  const intervals = powerIntervals(samples, hours, demandSampleStep)
  const rates = compareTariffs([], hours, span, book)
  let a = 0, b = 0
  for (let start = Math.ceil(span.start / demandWindow) * demandWindow; start + demandWindow <= span.end; start += demandWindow) {
    const date = siteDate(start), end = start + demandWindow
    if (days.at(-1)?.date !== date) days.push({ date, total: 0, reverse: 0, readings: [] })
    const day = days.at(-1)!
    day.total++
    while (intervals[a]?.end <= start) a++
    while (rates[b]?.end <= start) b++
    let j = a, k = b
    while (intervals[j]?.start < end) j++
    while (rates[k]?.start < end) k++
    const slot = readSlot({ start, end }, intervals.slice(a,j), rates.slice(b,k), side)
    if (slot && slot.min < 0) day.reverse++
    else if (slot) day.readings.push(slot)
  }
  return days
}

type Pair = { from: Slot; to: Slot; kw: number; kwh: number; gross: number; net: number }
function matchDay(day: Day, t: ShiftTerms) {
  const slots: Slot[] = day.readings.map(r => ({ ...r, delta: 0 }))
  const peak = slots.length ? Math.max(...slots.map(r => r.kw)) : null
  const limit = peak === null ? null : Math.min(peak, t.limit ?? Infinity)
  const power = t.power ?? Infinity
  const sources = slots.filter(r => t.mode === 'spread' || r.peak)
    .sort((a,b) => b.price - a.price || b.kw - a.kw || a.start - b.start)
  const sinks = slots.filter(r => t.mode === 'spread' || r.valley)
    .sort((a,b) => a.price - b.price || a.kw - b.kw || a.start - b.start)
  const pairs: Pair[] = []
  let i = 0, j = 0, moved = 0, gross = 0
  // Positive spreads only. With equal-length intervals and no inter-day
  // carry, exhaust the highest sale / lowest purchase margin first.
  while (i < sources.length && j < sinks.length && limit !== null) {
    const from = sources[i], to = sinks[j]
    const spread = from.price - to.price
    if (spread <= t.unitCost + epsilon) break
    const removable = Math.min(power, from.min * t.ratio / 100) + from.delta
    const headroom = Math.min(power, limit - to.max) - to.delta
    if (removable <= epsilon) { i++; continue }
    if (headroom <= epsilon) { j++; continue }
    const kw = Math.min(removable, headroom), kwh = kw * quarter
    pairs.push({ from, to, kw, kwh, gross: kwh * spread, net: kwh * (spread - t.unitCost) })
    from.delta -= kw
    to.delta += kw
    moved += kwh
    gross += kwh * spread
    if (removable <= headroom) i++
    if (headroom <= removable) j++
  }
  const before = slots.reduce((sum,r) => sum + r.bill, 0)
  const cost = moved * t.unitCost
  const afterPeak = slots.length ? Math.max(...slots.map(r => r.kw + r.delta)) : null
  return { date: day.date, total: day.total, reverse: day.reverse, slots, pairs, moved,
    peak, afterPeak, limit, before, after: before - gross + cost, gross, cost, net: gross - cost }
}

export function shiftPlan(windows: Day[], terms: ShiftTerms) {
  if (shiftError(terms)) return null
  const days = windows.map(d => matchDay(d, terms))
  const sum = (key: 'total' | 'reverse' | 'moved' | 'before' | 'gross' | 'cost') => days.reduce((n,d) => n + d[key], 0)
  const count = days.reduce((n,d) => n + d.slots.length, 0)
  const total = sum('total'), reverse = sum('reverse')
  const moved = sum('moved'), before = sum('before'), gross = sum('gross'), cost = sum('cost')
  // Round each charge once at the end. Derive both displayed totals from
  // those lines so the comparison can be reconciled to the cent.
  const cents = (v: number) => Math.round(v * 100)
  const net = cents(gross) - cents(cost)
  return { days, total, count, reverse, missing: total - count - reverse, moved,
    before: count ? cents(before) / 100 : null, after: count ? (cents(before) - net) / 100 : null,
    gross: count ? cents(gross) / 100 : null, cost: count ? cents(cost) / 100 : null, net: count ? net / 100 : null }
}

export function shiftCsv(plan: NonNullable<ReturnType<typeof shiftPlan>>, terms: ShiftTerms, side: Side, span: Span, point: string, source: string) {
  const stamp = (t: number) => siteDateTime(t, true)
  return [
    ['日内移峰测算 · 北京时间', point, source, side === 'current' ? '当前电价' : '备选电价', stamp(span.start), stamp(span.end)],
    ['移峰范围', terms.mode === 'spread' ? '全部价差' : '尖峰及峰至谷及深谷', '可移比例 %', terms.ratio, '可移功率 kW', terms.power,
      '移入上限 kW', terms.limit ?? '日内观测峰值', '单位成本 元/kWh', terms.unitCost],
    ['仅完整正向窗口 · 每段等功率 · 不跨日 · 不计基本电费及力调 · 移入不抬高当日观测峰值 · 原费、价差收益与成本分别汇总至分'],
    ['纳入窗口', '缺测', '含反送', '移峰 kWh', '原电量费 元', '价差收益 元', '移峰成本 元', '调整后含成本 元', '净节省 元'],
    [plan.count, plan.missing, plan.reverse, plan.moved, plan.before, plan.gross, plan.cost, plan.after, plan.net],
    [],
    ['日期', '纳入窗口', '全部窗口', '移入上限 kW', '原峰值 kW', '调整后峰值 kW', '移峰 kWh', '净节省 元'],
    ...plan.days.map(d => [d.date,d.slots.length,d.total,d.limit,d.peak,d.afterPeak,d.slots.length ? d.moved : null,d.slots.length ? d.net : null]),
    [],
    ['移出起点', '移入起点', '移出价 元/kWh', '移入价 元/kWh', '移峰 kW', '移峰 kWh', '价差收益 元', '净节省 元'],
    ...plan.days.flatMap(d => d.pairs.map(p => [stamp(p.from.start),stamp(p.to.start),p.from.price,p.to.price,p.kw,p.kwh,p.gross,p.net])),
    [],
    ['起点', '终点', '规则', '档位', '等功率均价 元/kWh', '原功率 kW', '调整量 kW', '调整后 kW', '原电量费 元', '调整后电量费 元'],
    ...plan.days.flatMap(d => d.slots.map(r => [stamp(r.start),stamp(r.end),r.rule,r.band,r.price,r.kw,r.delta,r.kw+r.delta,
      r.bill,r.bill + r.delta * quarter * r.price])),
  ]
}
