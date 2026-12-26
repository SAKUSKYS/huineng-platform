import { maxEnergyInterval, renewablesDemoBatteryEfficiency, renewablesDemoBatteryKwh, renewablesDemoStep } from './renewablesDemo'
import type { Span } from './energy'

export const microgridTimeZone = 'Asia/Shanghai'
export const storagePowerLimit = 180
const intervalHours = renewablesDemoStep / 3_600_000
const meterNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const meterTime = new Intl.DateTimeFormat('zh-CN', { timeZone: microgridTimeZone,
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export type MicrogridReading = import('./model').EnergyFrame

export function energyNumber(value: number) {
  return meterNumber.format(Math.abs(value) < 0.05 ? 0 : value)
}

export function energyTime(value: number) { return meterTime.format(value) }

// Validate the original pair before clipping it to a report period. A short
// piece of a long outage must never be counted as a measured interval.
export function* microgridIntervals(readings: MicrogridReading[], measured: boolean, range?: Span) {
  for (const [index, reading] of readings.entries()) {
    const next = readings[index + 1]
    if (measured && (!next || next.gapBefore)) continue
    const last = measured ? next!.timestamp : reading.timestamp + renewablesDemoStep
    if (last - reading.timestamp > maxEnergyInterval) continue
    const start = Math.max(reading.timestamp, range?.start ?? reading.timestamp)
    const end = Math.min(last, range?.end ?? last)
    if (end > start && [reading.loadKw, reading.solarKw, reading.batteryKw, reading.gridKw].every(Number.isFinite)) {
      yield { reading, start, end }
    }
  }
}

export function microgridTotals(readings: MicrogridReading[], measuredIntervals = false, range?: Span) {
  let solar = 0
  let locallyUsedSolar = 0
  let load = 0
  let charge = 0
  let discharge = 0
  let imported = 0
  let exported = 0
  let peakImport = 0
  let duration = 0
  for (const { reading, start, end } of microgridIntervals(readings, measuredIntervals, range)) {
    duration += end - start
    const hours = (end - start) / 3_600_000
    const charging = Math.max(0, -reading.batteryKw)
    solar += reading.solarKw * hours
    load += reading.loadKw * hours
    charge += charging * hours
    discharge += Math.max(0, reading.batteryKw) * hours
    imported += Math.max(0, reading.gridKw) * hours
    exported += Math.max(0, -reading.gridKw) * hours
    locallyUsedSolar += Math.min(reading.solarKw, reading.loadKw + charging) * hours
    peakImport = Math.max(peakImport, reading.gridKw)
  }
  const efficiency = renewablesDemoBatteryEfficiency
  return { solar, load, charge, discharge, imported, exported, peakImport, duration,
    selfUse: solar > 0 ? 100 * locallyUsedSolar / solar : null,
    loss: charge * (1 - efficiency) + discharge * (1 / efficiency - 1) }
}

export function simulateDispatch(readings: MicrogridReading[], reserve: number, importLimit: number) {
  const efficiency = renewablesDemoBatteryEfficiency
  const capacity = renewablesDemoBatteryKwh
  const storedReserve = capacity * reserve / 100
  let stored = capacity * (readings[0]?.soc ?? 0) / 100
  return readings.map(reading => {
    const netLoad = reading.loadKw - reading.solarKw
    const chargePower = Math.min(Math.max(0, -netLoad), storagePowerLimit,
      Math.max(0, capacity * 0.95 - stored) / (intervalHours * efficiency))
    const dischargePower = Math.min(Math.max(0, netLoad - importLimit), storagePowerLimit,
      Math.max(0, stored - storedReserve) * efficiency / intervalHours)
    const next = { ...reading, batteryKw: dischargePower - chargePower,
      gridKw: netLoad + chargePower - dischargePower, soc: 100 * stored / capacity }
    stored += (chargePower * efficiency - dischargePower / efficiency) * intervalHours
    return next
  })
}

const powerStyles = {
  solarKw: { name: '光伏功率', color: 'var(--theme-chart-3)', dash: '' },
  loadKw: { name: '负荷功率', color: 'var(--theme-chart-primary)', dash: '' },
  batteryKw: { name: '储能功率', color: 'var(--theme-chart-2)', dash: '8 3' },
  gridKw: { name: '电网功率', color: 'var(--theme-chart-4)', dash: '3 3' },
  soc: { name: 'SOC', color: 'var(--theme-chart-primary)', dash: '' },
} as const

export function energySamples(readings: MicrogridReading[], key: keyof typeof powerStyles) {
  const samples: { time: number; value: number | null }[] = []
  for (const [index, item] of readings.entries()) {
    const last = readings[index - 1]
    if (last && (item.gapBefore || item.timestamp - last.timestamp > maxEnergyInterval)) {
      const gap = Math.min(renewablesDemoStep, (item.timestamp - last.timestamp) / 2)
      samples.push({ time: last.timestamp + gap, value: null })
    }
    samples.push({ time: item.timestamp, value: item[key] })
  }
  return samples
}

export function microgridSeries(readings: MicrogridReading[], keys: (keyof typeof powerStyles)[]) {
  return keys.map(id => ({ id, ...powerStyles[id], samples: energySamples(readings, id) }))
}
