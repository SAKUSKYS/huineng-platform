import { calculateEnergy, compareBranches, HOUR, powerIntervals, type EnergyHours, type Span } from './energy'
import { DAY } from './energyCalendar'
import type { HistorySample } from './useMonitoringFeed'

// The gateway.energy simulation models a single south-facing array. No rating
// is inferred for an ingest stream, even when its device has the same ID.
export const gatewayPlant = { dc: 410, ac: 350, tilt: 25 }
export const pvStep = 300_000
export type PvSamples = Record<'p' | 'pdc' | 'irr', HistorySample[]>
export function summarizePlant(samples: PvSamples, range: Span, hours: EnergyHours, capacity?: number) {
  const ac = powerIntervals(samples.p, hours, pvStep)
  const dc = powerIntervals(samples.pdc, hours, pvStep)
  const sun = powerIntervals(samples.irr, hours, pvStep)
  function calculate(window: Span) {
    const generation = calculateEnergy(ac, window, samples.p, window.end === range.end)
    const incident = calculateEnergy(sun, window).energy
    // Restrict each ratio to the common valid intervals of its two channels.
    const { energy: [output, irradiance], coverage: commonCoverage } = compareBranches([ac, sun], window)
    const [converted, input] = compareBranches([ac, dc], window).energy
    return { ...window, ...generation, commonCoverage,
      irradiation: incident == null ? null : incident / 1000,
      pr: capacity && output != null && irradiance != null && irradiance > 0 ? output * 100000 / irradiance / capacity : null,
      efficiency: converted != null && input != null && input > 0 ? converted * 100 / input : null,
      yieldHours: generation.energy != null && capacity ? generation.energy / capacity : null }
  }
  const step = hours === 24 ? HOUR : DAY
  const rows = []
  for (let start = range.start; start < range.end; start += step) {
    rows.push(calculate({ start, end: Math.min(start + step, range.end) }))
  }
  return { rows, total: calculate(range) }
}

export function reusableSolarInputs(reading: ReturnType<typeof summarizePlant>['total']) {
  const { irradiation, pr, commonCoverage } = reading
  if (commonCoverage < .99 || irradiation == null || irradiation < 0 || irradiation > 24 ||
    pr == null || !Number.isFinite(pr) || pr < 0 || pr > 100) return
  return { hours: Number(irradiation.toFixed(3)), pr: Number(pr.toFixed(2)) }
}

export function solarDecimal(value?: number | null, precision = 2) {
  return value == null || !Number.isFinite(value) ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: precision })
}

export function solarNumber(input: string | number, maximum = Number.MAX_SAFE_INTEGER) {
  const n = Number(input)
  return String(input).trim() && Number.isFinite(n) && n >= 0 && n <= maximum ? n : null
}
