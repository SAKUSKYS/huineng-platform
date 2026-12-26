import { demoWeatherStep, estimatePvPower, type DemoPlant } from './demoWeather'
import { HOUR } from './energy'
import { siteDate } from './energyCalendar'

export type SolarForecastSeries = 'ghi' | 'poa'
export type SolarForecastReading = { time: number; ghi: number | null; poa: number | null }
type ForecastSpan = { start: number; end: number }
type ForecastDay = { date: string; expected: number; covered: number; sampleSum: number; windows: ForecastSpan[] }

export const solarForecastWindowThreshold = 100

export function buildSolarForecastOutlook(
  readings: readonly SolarForecastReading[],
  basis: SolarForecastSeries,
  plant?: DemoPlant,
) {
  const days = new Map<string, ForecastDay>()
  let peak: { time: number; value: number } | undefined
  let sampleSum = 0
  let covered = 0
  for (const reading of readings) {
    const date = siteDate(reading.time)
    const day = days.get(date) ?? { date, expected: 0, covered: 0, sampleSum: 0, windows: [] }
    days.set(date, day)
    day.expected++
    const irradiance = reading[basis]
    if (irradiance == null || !Number.isFinite(irradiance) || irradiance < 0) continue
    const value = plant ? estimatePvPower(irradiance, plant) : irradiance
    day.covered++
    covered++
    day.sampleSum += value
    sampleSum += value
    if (!peak || value > peak.value) peak = { time: reading.time, value }
    if (irradiance < solarForecastWindowThreshold) continue
    const last = day.windows.at(-1)
    if (last?.end === reading.time) last.end += demoWeatherStep
    else day.windows.push({ start: reading.time, end: reading.time + demoWeatherStep })
  }
  const accumulated = (sum: number) => sum * demoWeatherStep / HOUR / (plant ? 1 : 1000)
  return {
    basis, covered, expected: readings.length, peak, total: covered ? accumulated(sampleSum) : null, hasPlant: Boolean(plant),
    days: [...days.values()].map(({ sampleSum: daySum, ...day }) => ({
      ...day, amount: day.covered ? accumulated(daySum) : null,
      share: !day.covered || !sampleSum ? null : daySum / sampleSum,
      effectiveMinutes: day.windows.reduce((duration, span) => duration + (span.end - span.start) / 60_000, 0),
    })),
  }
}

export type SolarForecastOutlook = ReturnType<typeof buildSolarForecastOutlook>
