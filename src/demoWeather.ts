import { DAY, SITE_OFFSET } from './energyCalendar'
import { HOUR } from './energy'

export type DemoLocation = { latitude: number; longitude: number }
type Coordinates = { latitude?: number | null; longitude?: number | null }
export type PanelOrientation = { tilt: number; azimuth: number }
export type DemoPlant = { installedKwp: number; ratedKw: number; efficiency: number }
export const demoWeatherStep = 15 * 60_000
export const parkWeatherLocation: DemoLocation = { latitude: 31.227, longitude: 121.511 }
const installations: Record<string, DemoLocation> = { 'LOCAL-PARK-01': parkWeatherLocation, 'LOCAL-PARK-02': { latitude: 31.218, longitude: 121.474 } }
const radians = Math.PI / 180
const clip = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))
const oneDecimal = (value: number) => Math.round(value * 10) / 10

export function demoWeatherLocation(siteId: string, coordinates?: Coordinates): DemoLocation {
  const { latitude, longitude } = coordinates ?? {}
  if (typeof latitude === 'number' && Math.abs(latitude) <= 90 && typeof longitude === 'number' && Math.abs(longitude) <= 180) return { latitude, longitude }
  if (Object.hasOwn(installations, siteId)) return installations[siteId]
  let hash = 0
  for (const char of siteId) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0
  return { latitude: parkWeatherLocation.latitude + ((hash % 33) - 16) / 100,
    longitude: parkWeatherLocation.longitude + (((hash >>> 8) % 33) - 16) / 100 }
}

function sky(timestamp: number, site: DemoLocation) {
  const local = new Date(timestamp + SITE_OFFSET)
  const hour = local.getUTCHours() + local.getUTCMinutes() / 60 + local.getUTCSeconds() / 3600
  const ordinal = (Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - Date.UTC(local.getUTCFullYear(), 0, 1)) / DAY + 1
  const phase = site.longitude * 11.3 + site.latitude * 8.9
  const d = timestamp / DAY
  const clouds = clip(.35 + .19 * Math.sin(d * 1.7 + phase) + .14 * Math.cos(d * 5.1 - phase) + .06 * Math.sin(d * 11 + phase), .04, .88)
  return { ordinal, hour, day: d, clouds, phase }
}

export function demoWeather(timestamp: number, site: DemoLocation) {
  const { ordinal, hour, day, clouds, phase } = sky(timestamp, site)
  const annual = 11 * Math.cos((ordinal - 203) * 2 * Math.PI / 365.25) * Math.min(1.6, Math.abs(site.latitude) / 31)
  const dayHeat = 4.1 * Math.cos((hour - 15) * Math.PI / 12)
  const ambient = 18 + annual * (site.latitude < 0 ? -1 : 1) + dayHeat - 2.8 * clouds
  const speed = oneDecimal(1 + 2.4 * clouds + Math.sin(day * 3.7 + phase) ** 2 * 2)
  return {
    condition: clouds < .23 ? '晴' : clouds < .58 ? '多云' : '阴', temperature: oneDecimal(ambient),
    humidity: oneDecimal(10 * clip(.42 + .48 * clouds - .017 * dayHeat, .2, .94)) / 10,
    wind: { speed, direction: Math.round((day * 144 + phase * 23) % 360 + 360) % 360, scale: speed < 1.6 ? 1 : speed < 3.4 ? 2 : speed < 5.5 ? 3 : 4 },
    validTime: new Date(timestamp).toISOString(), attributions: [] as string[],
  }
}

export function demoSolarIrradiance(timestamp: number, site: DemoLocation, panel?: PanelOrientation) {
  const { ordinal, hour, clouds } = sky(timestamp, site)
  const declination = .4093 * Math.sin((ordinal - 81) * 2 * Math.PI / 365.25)
  const hourAngle = (hour + site.longitude / 15 - 8 - 12) * 15 * radians
  const latitude = site.latitude * radians
  const southAngle = Math.cos(declination) * Math.cos(hourAngle)
  const up = Math.sin(latitude) * Math.sin(declination) + Math.cos(latitude) * southAngle
  if (up <= 0) return { ghi: 0, poa: panel ? 0 : null }

  const daylight = 1075 * up ** 1.18
  const ghi = daylight * (1 - .62 * clouds ** 1.28)
  if (!panel) return { ghi: Math.round(ghi), poa: null }
  const tilt = panel.tilt * radians
  const azimuth = panel.azimuth * radians
  const east = -Math.cos(declination) * Math.sin(hourAngle)
  const north = Math.cos(latitude) * Math.sin(declination) - Math.sin(latitude) * southAngle
  const incidence = east * Math.sin(tilt) * Math.sin(azimuth) + north * Math.sin(tilt) * Math.cos(azimuth) + up * Math.cos(tilt)
  const diffuse = ghi * (.18 + .64 * clouds)
  const direct = (ghi - diffuse) * Math.max(0, incidence) / up
  const skyDiffuse = diffuse * (1 + Math.cos(tilt)) / 2
  const reflected = .18 * ghi * (1 - Math.cos(tilt)) / 2
  return { ghi: Math.round(ghi), poa: Math.round(clip(direct + skyDiffuse + reflected, 0, 1400)) }
}

export function demoSolarForecast(timestamp: number, site: DemoLocation, hours: 24 | 72, panel?: PanelOrientation) {
  const start = Math.ceil(timestamp / demoWeatherStep) * demoWeatherStep
  return Array.from({ length: hours * HOUR / demoWeatherStep }, (_, index) => {
    const time = start + index * demoWeatherStep
    return { time, ...demoSolarIrradiance(time, site, panel) }
  })
}

export function estimatePvPower(irradiance: number, plant: DemoPlant) {
  return Math.min(plant.ratedKw, irradiance / 1000 * plant.installedKwp * plant.efficiency)
}
