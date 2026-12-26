import { beijingDayStart } from './renewablesDemo'
import { microgridIntervals, type MicrogridReading } from './microgridAnalysis'
import type { Span } from './energy'

// Existing microgrid demonstration billing. The storage routes use metered
// intervals and the station tariff instead.
export const demoExportRate = 0.32

export function demoPurchaseRate(time: number) {
  const hour = (time - beijingDayStart(time)) / 3_600_000
  if (hour < 7) return 0.36
  if ((hour >= 10 && hour < 15) || (hour >= 17 && hour < 21)) return 1.16
  return 0.74
}

function gridCost(power: number, rate: number, hours: number) {
  return power * (power >= 0 ? rate : demoExportRate) * hours
}

export function estimatedGridCosts(readings: MicrogridReading[], measuredRange?: Span) {
  let withoutStorage = 0
  let withStorage = 0
  for (const { reading, start, end } of microgridIntervals(readings, !!measuredRange, measuredRange)) {
    // A real interval may straddle a change of rate at a Beijing hour boundary.
    for (let time = start; time < end;) {
      const until = Math.min(end, (Math.floor(time / 3_600_000) + 1) * 3_600_000)
      const hours = (until - time) / 3_600_000
      const rate = demoPurchaseRate(time)
      withoutStorage += gridCost(reading.loadKw - reading.solarKw, rate, hours)
      withStorage += gridCost(reading.gridKw, rate, hours)
      time = until
    }
  }
  return { withoutStorage, withStorage, savings: withoutStorage - withStorage }
}
