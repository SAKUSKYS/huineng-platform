import { calculateEnergy, HOUR, powerIntervals, type EnergyHours, type Peak, type Span } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import type { HistorySample } from './useMonitoringFeed'

type PowerInterval = ReturnType<typeof powerIntervals>[number]

function interpolate(interval: PowerInterval, time: number) {
  const fraction = (time - interval.start) / (interval.end - interval.start)
  return interval.startPower + (interval.endPower - interval.startPower) * fraction
}

function clip(interval: PowerInterval, start: number, end: number, origin = 0): PowerInterval {
  return {
    start: start - origin, end: end - origin,
    startPower: interpolate(interval, start), endPower: interpolate(interval, end),
  }
}

function alignedIntervals(intervals: PowerInterval[], origin: number, duration: number) {
  return intervals.flatMap(interval => {
    const start = Math.max(interval.start, origin)
    const end = Math.min(interval.end, origin + duration)
    return end > start ? [clip(interval, start, end, origin)] : []
  })
}

function matchedIntervals(today: PowerInterval[], earlier: PowerInterval[]) {
  const current: PowerInterval[] = []
  const previous: PowerInterval[] = []
  let currentIndex = 0
  let previousIndex = 0
  while (currentIndex < today.length && previousIndex < earlier.length) {
    const left = today[currentIndex]!
    const right = earlier[previousIndex]!
    const start = Math.max(left.start, right.start)
    const end = Math.min(left.end, right.end)
    if (end > start) {
      current.push(clip(left, start, end))
      previous.push(clip(right, start, end))
    }
    if (left.end <= right.end) currentIndex++
    if (right.end <= left.end) previousIndex++
  }
  return { current, previous }
}

function summarize(intervals: PowerInterval[], duration: number) {
  const endpoints = intervals.flatMap(interval => [
    { value: interval.startPower, time: interval.start },
    { value: interval.endPower, time: interval.end },
  ])
  const energy = calculateEnergy(intervals, { start: 0, end: duration }, endpoints)
  const minimum = endpoints.reduce<Peak | null>((low, candidate) =>
    !low || candidate.value < low.value ? candidate : low, null)
  const factor = energy.average !== null && energy.average >= 0 && energy.peak && energy.peak.value > 0
    ? energy.average / energy.peak.value : null
  return { ...energy, minimum, factor }
}

export function analyzeLoad(samples: HistorySample[], hours: EnergyHours, day: string, available: Span) {
  const start = siteDayStart(day)
  if (start === null || start >= available.end) return undefined
  const previousStart = start - DAY
  const duration = Math.min(DAY, available.end - start)
  const measured = powerIntervals(samples, hours).flatMap(interval => {
    const from = Math.max(interval.start, available.start)
    const to = Math.min(interval.end, available.end)
    return to > from ? [clip(interval, from, to)] : []
  })
  const current = alignedIntervals(measured, start, duration)
  const previous = alignedIntervals(measured, previousStart, duration)
  const common = matchedIntervals(current, previous)
  const commonCurrent = calculateEnergy(common.current, { start: 0, end: duration })
  const commonPrevious = calculateEnergy(common.previous, { start: 0, end: duration })
  return {
    current, previous, start, previousStart, duration, previousDate: siteDate(previousStart),
    currentReading: summarize(current, duration), previousReading: summarize(previous, duration),
    overlap: commonCurrent.coverage,
    difference: commonCurrent.average === null || commonPrevious.average === null ? null : commonCurrent.average - commonPrevious.average,
  }
}

export function readPower(intervals: PowerInterval[], offset: number) {
  const match = intervals.find(interval => interval.start <= offset && offset <= interval.end)
  return match ? interpolate(match, offset) : null
}

export function loadCsvRows(profile: NonNullable<ReturnType<typeof analyzeLoad>>) {
  const rows: (string | number | null)[][] = [['站点时段', '本日平均有功功率(kW)', '本日覆盖率(%)', '对照日平均有功功率(kW)', '对照日覆盖率(%)']]
  const rounding = (value: number | null) => value === null ? null : Math.round(value * 1000) / 1000
  for (let start = 0; start < profile.duration; start += HOUR / 2) {
    const end = Math.min(start + HOUR / 2, profile.duration)
    const current = calculateEnergy(profile.current, { start, end })
    const previous = calculateEnergy(profile.previous, { start, end })
    rows.push([offsetClock(start) + '–' + offsetClock(end), rounding(current.average), rounding(current.coverage * 100),
      rounding(previous.average), rounding(previous.coverage * 100)])
  }
  return rows
}

export function offsetClock(offset: number) {
  const minutes = Math.floor(offset / 60_000)
  return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
}
