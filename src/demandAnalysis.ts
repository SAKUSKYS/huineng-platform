import { calculateEnergy, compareBranches, HOUR, powerIntervals, type Span } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import type { HistorySample } from './useMonitoringFeed'

const MINUTE = 60_000
export const demandWindow = 15 * MINUTE
export const demandSampleStep = 5 * MINUTE
export type DemandPeriod = 'day' | 'week' | 'month'
export type DemandSlot = Span & { demand: number | null; coverage: number }
export type DemandDay = { date: string; start: number; slots: DemandSlot[]; peak: DemandSlot | null; coverage: number; validWindows: number }

function intervals(samples: HistorySample[]) {
  const breaks = new Set(samples.filter(s => s.breakBefore).map(s => s.time))
  return powerIntervals(samples, 168, demandSampleStep).filter(s => !breaks.has(s.end))
}

export function demandDates(selected: string, period: DemandPeriod, latest: number) {
  const selectedStart = siteDayStart(selected)
  if (selectedStart === null) return []
  const month = selected.slice(0, 7)
  const first = period === 'month' ? siteDayStart(`${month}-01`)! : selectedStart - (period === 'week' ? 6 * DAY : 0)
  const dates: string[] = []
  for (let time = first; time <= latest; time += DAY) {
    const date = siteDate(time)
    if (period === 'month' ? !date.startsWith(month) : time > selectedStart) break
    dates.push(date)
  }
  return dates
}

export function demandDays(samples: HistorySample[], dates: string[], startMinute: number, endMinute: number, latest: number): DemandDay[] {
  const series = intervals(samples)
  return dates.flatMap(date => {
    const start = siteDayStart(date)
    if (start === null) return []
    const from = start + startMinute * MINUTE
    const until = Math.min(start + endMinute * MINUTE, latest)
    const measured = series.filter(interval => interval.start < until && interval.end > from)
    const slots: DemandSlot[] = []
    let peak: DemandSlot | null = null
    let validWindows = 0
    let coverage = 0
    for (let begin = from; begin + demandWindow <= until; begin += demandWindow) {
      const window = { start: begin, end: begin + demandWindow }
      const reading = calculateEnergy(measured, window)
      const slot = { ...window, demand: reading.coverage === 1 ? reading.average : null, coverage: reading.coverage }
      slots.push(slot)
      coverage += slot.coverage
      if (slot.demand === null) continue
      validWindows++
      if (peak?.demand == null || slot.demand > peak.demand) peak = slot
    }
    return [{ date, start, slots, peak, coverage: slots.length ? coverage / slots.length : 0, validWindows }]
  })
}

export function demandBranchShares(branches: HistorySample[][], window: Span) {
  const overlap = compareBranches(branches.map(intervals), window)
  return {
    coverage: overlap.coverage,
    demand: overlap.energy.map(energy => energy === null || overlap.coverage < 1 ? null : energy * HOUR / (window.end - window.start)),
    shares: overlap.coverage === 1 ? overlap.shares : overlap.shares.map(() => null),
  }
}
