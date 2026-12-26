import { demoSolarIrradiance, type DemoLocation, type PanelOrientation } from './demoWeather'
import { HOUR, type Span } from './energy'
import { DAY, SITE_OFFSET, siteDate } from './energyCalendar'
import { demoInverterPower, renewablesDemoHistory, renewablesDemoInverters, renewablesDemoPlane, renewablesDemoPlant, renewablesDemoStep } from './renewablesDemo'
import { demoSolarTotals, type SolarPeriod } from './solarEnergy'

export type SolarScheme = PanelOrientation & { installedKwp: number; ratedKw: number; lossPercent: number }
export const baselineSolarScheme: SolarScheme = { ...renewablesDemoPlane, installedKwp: renewablesDemoPlant.installedKwp,
  ratedKw: renewablesDemoPlant.ratedKw, lossPercent: Number(((1 - renewablesDemoPlant.efficiency) * 100).toFixed(6)) }
export const solarSchemeLimits = {
  installedKwp: { min: .1, max: 100_000 }, ratedKw: { min: .1, max: 100_000 }, lossPercent: { min: 0, max: 95 },
  tilt: { min: 0, max: 90 }, azimuth: { min: 0, max: 360 },
} as const

export function validateSolarScheme(draft: Record<keyof SolarScheme, string | number>): SolarScheme | undefined {
  const result = Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, String(value).trim() ? Number(value) : NaN])) as SolarScheme
  for (const key of Object.keys(solarSchemeLimits) as (keyof SolarScheme)[]) {
    const { min, max } = solarSchemeLimits[key]
    if (!Number.isFinite(result[key]) || result[key] < min || result[key] > max) return undefined
  }
  return result
}

export function percent(numerator: number, denominator: number) {
  return Number.isFinite(numerator) && denominator > 0 && Number.isFinite(denominator) ? numerator / denominator * 100 : null
}

export function relativeSolarChange(current: number, previous: number) {
  return percent(current - previous, previous)
}

export function solarRatings(inverterId?: string) {
  if (!inverterId) return { installedKwp: renewablesDemoPlant.installedKwp, ratedKw: renewablesDemoPlant.ratedKw }
  const inverter = renewablesDemoInverters.find(item => item.id === inverterId)
  return inverter ? { installedKwp: inverter.dcKwp, ratedKw: inverter.ratedKw } : undefined
}

function shiftPeriod(start: number, period: SolarPeriod, amount: number) {
  if (period === 'day') return start + amount * DAY
  const date = new Date(start + SITE_OFFSET)
  return (period === 'month' ? date.setUTCMonth(date.getUTCMonth() + amount, 1) : date.setUTCFullYear(date.getUTCFullYear() + amount, 0, 1)) - SITE_OFFSET
}

export function matchedSolarWindows(period: SolarPeriod, window: Span) {
  const previousStart = shiftPeriod(window.start, period, -1)
  const elapsed = Math.min(window.end - window.start, window.start - previousStart)
  return { current: { start: window.start, end: window.start + elapsed }, previous: { start: previousStart, end: previousStart + elapsed } }
}

export function summarizeSolarPerformance(window: Span, location: DemoLocation, inverterId?: string) {
  const ratings = solarRatings(inverterId)
  if (!ratings || window.end <= window.start) return undefined
  const frames = renewablesDemoHistory(window, renewablesDemoStep, location)
  if (frames.length < 2) return undefined
  let irradiation = 0
  let horizontalIrradiation = 0
  let productionHours = 0
  let loadEnergy = 0
  let directEnergy = 0
  let peakAt: number | null = null
  let strongest = 0
  const samples = frames.map(frame => ({ frame, power: inverterId ? demoInverterPower(frame, inverterId) ?? 0 : frame.solarKw,
    radiation: demoSolarIrradiance(frame.timestamp, location, renewablesDemoPlane) }))
  for (const [index, sample] of samples.entries()) {
    if (sample.power > strongest) {
      strongest = sample.power
      peakAt = sample.frame.timestamp
    }
    const next = samples[index + 1]
    if (!next) break
    const duration = (next.frame.timestamp - sample.frame.timestamp) / HOUR
    irradiation += ((sample.radiation.poa ?? 0) + (next.radiation.poa ?? 0)) / 2000 * duration
    horizontalIrradiation += (sample.radiation.ghi + next.radiation.ghi) / 2000 * duration
    if (sample.power > 0 || next.power > 0) productionHours += duration
    if (!inverterId) {
      loadEnergy += (sample.frame.loadKw + next.frame.loadKw) / 2 * duration
      directEnergy += (Math.min(sample.power, sample.frame.loadKw) + Math.min(next.power, next.frame.loadKw)) / 2 * duration
    }
  }
  const totals = demoSolarTotals(frames, inverterId)
  const ratedHours = totals.generated / ratings.ratedKw
  return { ...totals, ...ratings, peakAt, irradiation, horizontalIrradiation, productionHours,
    yield: totals.generated / ratings.installedKwp, ratedHours, capacityFactor: percent(ratedHours, (window.end - window.start) / HOUR),
    performanceRatio: percent(totals.generated, ratings.installedKwp * irradiation), selfUse: percent(totals.selfUsed, totals.generated),
    exportShare: percent(totals.exported, totals.generated), directCoverage: inverterId ? null : percent(directEnergy, loadEnergy),
  }
}

export function inverterSolarComparison(window: Span, location: DemoLocation) {
  const frames = renewablesDemoHistory(window, renewablesDemoStep, location)
  if (frames.length < 2) return []
  return renewablesDemoInverters.map(inverter => {
    const totals = demoSolarTotals(frames, inverter.id)
    return { ...inverter, ...totals, yield: totals.generated / inverter.dcKwp, utilization: percent(totals.peak, inverter.ratedKw) }
  })
}

export function solarSchemeBuckets(period: SolarPeriod, window: Span, location: DemoLocation, scheme: SolarScheme) {
  const rows: (Span & { label: string; baseline: number; estimate: number; clipping: number; poa: number; peak: number })[] = []
  if (!validateSolarScheme(scheme)) return rows
  const efficiency = 1 - scheme.lossPercent / 100
  for (let start = window.start; start < window.end;) {
    const end = Math.min(window.end, period === 'year' ? shiftPeriod(start, 'month', 1) : start + (period === 'month' ? DAY : HOUR))
    const date = siteDate(start)
    const label = period === 'year' ? date.slice(5, 7) + '月' : period === 'month' ? date.slice(5) :
      new Date(start + SITE_OFFSET).toISOString().slice(11, 16)
    const frames = renewablesDemoHistory({ start, end }, renewablesDemoStep, location)
    const row = { start, end, label, baseline: 0, estimate: 0, clipping: 0, poa: 0, peak: 0 }
    let prior: { time: number; baseline: number; estimate: number; clipping: number; poa: number } | undefined
    for (const frame of frames) {
      const poa = (demoSolarIrradiance(frame.timestamp, location, scheme).poa ?? 0) / 1000
      const uncapped = poa * scheme.installedKwp * efficiency
      const clipped = Math.min(scheme.ratedKw, uncapped)
      const estimate = Math.min(scheme.ratedKw, Math.round(clipped * 1000) / 1000)
      const item = { time: frame.timestamp, baseline: frame.solarKw, estimate, clipping: uncapped - clipped, poa }
      row.peak = Math.max(row.peak, estimate)
      if (prior) {
        const halfDuration = (item.time - prior.time) / HOUR / 2
        row.baseline += (item.baseline + prior.baseline) * halfDuration
        row.estimate += (item.estimate + prior.estimate) * halfDuration
        row.clipping += (item.clipping + prior.clipping) * halfDuration
        row.poa += (item.poa + prior.poa) * halfDuration
      }
      prior = item
    }
    rows.push(row)
    start = end
  }
  return rows
}
