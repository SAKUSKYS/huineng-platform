import { parkSite } from './siteInventory'
import { DAY, SITE_OFFSET } from './energyCalendar'
import { HOUR } from './energy'
import { demoSolarIrradiance, estimatePvPower, parkWeatherLocation } from './demoWeather'

export const renewablesDemoSiteId = parkSite
export const renewablesDemoStep = 15 * 60_000
// Each archive bucket contains the first received frame. Allow up to one
// gateway timeout for arrival jitter, and leave larger gaps blank.
export const maxEnergyInterval = renewablesDemoStep + 8_000
export const renewablesDemoBatteryKwh = 480
export const renewablesDemoBatteryEfficiency = 0.94
const chargeStart = 10
const chargeEnd = 14
const dischargeStart = 17.5
const dischargeEnd = 21
const chargeKw = 77.5
const energyStored = (chargeEnd - chargeStart) * chargeKw * renewablesDemoBatteryEfficiency
const dischargeKw = energyStored * renewablesDemoBatteryEfficiency / (dischargeEnd - dischargeStart)

export const renewablesDemoInverters = [
  { id: 'pv-inv-01', code: 'PV-INV-01', name: '1 号光伏逆变器', area: 'A 栋屋顶', ratedKw: 150, dcKwp: 174 },
  { id: 'pv-inv-02', code: 'PV-INV-02', name: '2 号光伏逆变器', area: 'B 栋屋顶', ratedKw: 120, dcKwp: 141 },
  { id: 'pv-inv-03', code: 'PV-INV-03', name: '3 号光伏逆变器', area: '停车棚', ratedKw: 80, dcKwp: 95 },
] as const
export const renewablesDemoRatedKw = renewablesDemoInverters.reduce((total, inverter) => total + inverter.ratedKw, 0)
export const renewablesDemoPlant = { installedKwp: renewablesDemoInverters.reduce((total, inverter) => total + inverter.dcKwp, 0),
  ratedKw: renewablesDemoRatedKw, efficiency: .86 }
export const renewablesDemoPlane = { tilt: 25, azimuth: 180 }

export type RenewablesDemoFrame = import('./model').EnergyFrame

export function renewablesDemoSampleTime(time = Date.now()) {
  return Math.floor(time / renewablesDemoStep) * renewablesDemoStep
}

export function beijingDayStart(time: number) {
  return Math.floor((time + SITE_OFFSET) / DAY) * DAY - SITE_OFFSET
}

/** Values are synthetic. Positive grid power is import and positive battery power is discharge. */
export function renewablesDemoFrame(timestamp = renewablesDemoSampleTime(), location = parkWeatherLocation): RenewablesDemoFrame {
  const midnight = beijingDayStart(timestamp)
  const hour = (timestamp - midnight) / HOUR
  const dayIndex = (midnight + SITE_OFFSET) / DAY
  const solarKw = round(estimatePvPower(demoSolarIrradiance(timestamp, location, renewablesDemoPlane).poa ?? 0, renewablesDemoPlant))
  const loadKw = round(107 + 59 * bump(hour, 11.5, 3.4) + 66 * bump(hour, 19, 2.2) + 7 * Math.sin(dayIndex * .82))
  const charged = Math.max(0, Math.min(hour, chargeEnd) - chargeStart) * chargeKw * renewablesDemoBatteryEfficiency
  const discharged = Math.max(0, Math.min(hour, dischargeEnd) - dischargeStart) * dischargeKw / renewablesDemoBatteryEfficiency
  const batteryKw = hour >= chargeStart && hour < chargeEnd ? -chargeKw : hour >= dischargeStart && hour < dischargeEnd ? round(dischargeKw) : 0
  const gridKw = round(loadKw - solarKw - batteryKw)
  const soc = round(28 + (charged - discharged) / renewablesDemoBatteryKwh * 100)
  return { timestamp, solarKw, loadKw, batteryKw, gridKw, soc }
}

export function renewablesDemoHistory(window: { start: number; end: number }, step = renewablesDemoStep, location = parkWeatherLocation) {
  const samples: RenewablesDemoFrame[] = []
  if (![window.start, window.end, step].every(Number.isFinite) || step <= 0 || window.end < window.start) return samples
  samples.push(renewablesDemoFrame(window.start, location))
  for (let time = (Math.floor(window.start / step) + 1) * step; time < window.end; time += step) samples.push(renewablesDemoFrame(time, location))
  if (window.end > window.start) samples.push(renewablesDemoFrame(window.end, location))
  return samples
}

export function demoInverterPower(frame: RenewablesDemoFrame, inverterId: string) {
  const inverter = renewablesDemoInverters.find(item => item.id === inverterId)
  return inverter ? round(frame.solarKw * inverter.ratedKw / renewablesDemoRatedKw) : null
}

function round(value: number) { return Math.round(value * 1000) / 1000 }
function bump(hour: number, center: number, width: number) { return Math.exp(-((hour - center) ** 2) / (width ** 2)) }
