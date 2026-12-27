import { DAY } from './energyCalendar'
import type { Span } from './energy'
import type { HistorySample } from './useMonitoringFeed'

export type BatteryKey = 'tmin' | 'tmax' | 'soh'
export type BatteryArchive = Partial<Record<BatteryKey, HistorySample[]>>
type Reading = HistorySample & { value: number }

function index(rows: HistorySample[] = [], window: Span) {
  const map = new Map<number, HistorySample>()
  for (const row of rows) {
    if (!Number.isSafeInteger(row.time) || row.time < window.start || row.time > window.end) continue
    // Ambiguous duplicates cannot establish an extremum or a duration.
    map.set(row.time, map.has(row.time) || !Number.isFinite(row.value) ? { time: row.time, value: null } : row)
  }
  return map
}

export function batteryReview(data: BatteryArchive, window: Span, maxGap: number, threshold: number | '') {
  const low = index(data.tmin, window), high = index(data.tmax, window), health = index(data.soh, window)
  const times = [...new Set([...low.keys(), ...high.keys()])].sort((a, b) => a - b)
  const delta: HistorySample[] = []
  let unmatched = 0, inverted = 0
  for (const time of times) {
    const a = low.get(time), b = high.get(time)
    if (a?.value == null || b?.value == null || b.value < a.value) {
      if (a?.value != null && b?.value != null) inverted++
      else if (a?.value != null || b?.value != null) unmatched++
      delta.push({time, value:null})
      continue
    }
    delta.push({ time, value: Number((b.value - a.value).toFixed(6)), backfilled: a.backfilled || b.backfilled,
      breakBefore: a.breakBefore || b.breakBefore })
  }
  const soh = [...health.values()].sort((a,b) => a.time - b.time).map(row =>
    row.value != null && row.value >= 0 && row.value <= 100 ? row : { time: row.time, value: null })
  function summarize(rows: HistorySample[], limit?: number) {
    let first: Reading | undefined, last: Reading | undefined, peak: Reading | undefined
    let previous: Reading | undefined, duration = 0, above = 0, count = 0, replay = 0, over = 0
    const samples: HistorySample[] = []
    for (const row of rows) {
      if (row.value == null) {
        samples.push(row)
        previous = undefined
        continue
      }
      const current = { ...row, value: row.value }
      if (previous) {
        const span = row.time - previous.time
        if (row.breakBefore || span > maxGap) samples.push({time: previous.time + span / 2, value:null})
        else {
          duration += span
          if (limit != null && previous.value > limit && current.value > limit) above += span
        }
      }
      if (limit != null && current.value > limit) over++
      if (!peak || current.value > peak.value) peak = current
      if (!first) first = current
      previous = last = current
      samples.push(row)
      count++
      if (current.backfilled) replay++
    }
    return { samples, count, replay, first, last, peak, over, duration, above,
      coverage: duration && window.end > window.start ? duration / (window.end - window.start) : 0 }
  }
  const spread = summarize(delta, threshold !== '' && threshold >= 0 && Number.isFinite(threshold) ? threshold : undefined)
  const state = summarize(soh)
  const loss = state.first && state.last && state.count > 1 ? state.first.value - state.last.value : undefined
  return { spread, state, loss, unmatched, inverted }
}

export type ReturnPlan = Record<'investment' | 'annualCost' | 'days' | 'decline' | 'years', number | ''>

// The base always spans complete days. Never inflate a partial sample to daily revenue.
export function baseRevenue(net: number, duration: number, hours: number) {
  if (![24, 168].includes(hours) || !Number.isFinite(net) || duration !== DAY * (hours / 24)) return
  return net * 24 / hours
}

export function payback(daily: number | undefined, input: ReturnPlan) {
  const { investment, annualCost, days, decline, years } = input
  if (daily == null || !Number.isFinite(daily) || Math.abs(daily) > 1e10) return
  if (!investment || investment <= 0 || investment > 1e12 || annualCost === '' || annualCost < 0 || annualCost > 1e12 ||
      !days || days <= 0 || days > 365 || !Number.isInteger(days) || decline === '' || decline < 0 || decline > 100 ||
      !years || years <= 0 || years > 50 || !Number.isInteger(years) ||
      ![investment, annualCost, decline].every(Number.isFinite)) return
  let balance = -investment, recovery: number | undefined
  const rows = []
  for (let year = 1; year <= years; year++) {
    const factor = (1 - decline / 100) ** (year - 1)
    const revenue = daily * days * factor
    const flow = revenue - annualCost
    if (recovery == null && flow > 0 && balance + flow >= 0) recovery = year - 1 - balance / flow
    balance += flow
    rows.push({ year, factor, revenue, flow, balance })
  }
  return { recovery, balance, roi: 100 * balance / investment, rows }
}
