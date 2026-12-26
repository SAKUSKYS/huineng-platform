import { step, type Site, type Snapshot } from './enterpriseOperations'
import { DAY, defaultPlan, siteDate, siteDayStart, tariffKinds, validateTariffPlan, type TariffKind, type TariffPlan } from './energyCalendar'

export const channels = {
  distribution: { label: '配电负荷', amount: '用电量', money: '用电成本' },
  solar: { label: '光伏发电', amount: '发电量', money: '发电价值' },
  charge: { label: '储能充电', amount: '充电量', money: '充电成本' },
  discharge: { label: '储能放电', amount: '放电量', money: '放电价值' },
}
export type Channel = keyof typeof channels
export type Rates = Record<Channel, TariffPlan['rates']>
export type Pricing = { rates: Rates; bands: TariffPlan['bands'] }
export const modes = { energy: { name: '电量', unit: 'kWh' }, peak: { name: '峰值功率', unit: 'kW' }, cost: { name: '费用试算', unit: '元' } }
export type Mode = keyof typeof modes
export function examplePricing(): Pricing {
  return {
    rates: { distribution: { ...defaultPlan.rates }, solar: { ...defaultPlan.rates }, charge: { ...defaultPlan.rates }, discharge: { ...defaultPlan.rates } },
    bands: defaultPlan.bands.map(band => ({ ...band })),
  }
}
export function checkPricing(plan: Pricing) {
  for (const rates of Object.values(plan.rates)) {
    const checked = validateTariffPlan({ bands: plan.bands, rates })
    if (checked.error) return checked.error
    if (checked.bands.some(band => band.start % 15 || band.end % 15)) return '电价时段边界须对齐至整刻钟。'
  }
  return ''
}
type Slot = { time: number; kind: TariffKind; rate: number; power: number | null; energy: number | null; cost: number | null }
export function summarize(slots: Slot[]) {
  const present = slots.filter(slot => slot.power != null)
  const peak = present.reduce<Slot | undefined>((high, slot) => !high || slot.power! > high.power! ? slot : high, undefined)
  const energy = present.length ? present.reduce((value, slot) => value + slot.energy!, 0) : null
  return { slots, energy, peak: peak?.power ?? null, peakAt: peak?.time, mean: energy == null ? null : energy * 4 / present.length,
    cost: present.length ? present.reduce((value, slot) => value + slot.cost!, 0) : null,
    valid: present.length, complete: present.length > 0 && present.length === slots.length }
}
export type Summary = ReturnType<typeof summarize>
export function analysisDays(snapshot: Snapshot) {
  const day = siteDayStart(siteDate(snapshot.timestamp))!
  return Array.from({ length: 7 }, (_, index) => day - DAY * (6 - index))
}
export function analyseSites(snapshot: Snapshot, days: number[], beginHour: number, endHour: number, plan: Pricing) {
  const bounds = analysisDays(snapshot)
  const end = Math.floor(snapshot.timestamp / step) * step
  const { bands } = validateTariffPlan({ bands: plan.bands, rates: plan.rates.distribution })
  if (!days.length || checkPricing(plan) || !Number.isInteger(beginHour) || !Number.isInteger(endHour) ||
    beginHour < 0 || endHour > 24 || beginHour >= endHour || days.some(day => !bounds.includes(day))) return []
  return snapshot.sites.flatMap(site => {
    const readings = new Map<number, number | null>()
    if (site.status === 'online') {
      for (const entry of site.trend) readings.set(entry.time, Number.isFinite(entry.powerKw) ? entry.powerKw : null)
    }
    const directions: Channel[] = site.profile === 'storage' ? ['charge', 'discharge'] : [site.profile]
    return directions.map(channel => {
      const daily = days.map(day => {
        const slots: Slot[] = []
        for (let i = beginHour * 4; i < endHour * 4 && day + i * step < end; i++) {
          const time = day + i * step
          const raw = readings.get(time)
          const power = raw == null ? null : channel === 'charge' ? Math.max(0, -raw) : channel === 'discharge' ? Math.max(0, raw) : raw
          const kind = bands.find(item => item.start <= i * 15 && i * 15 < item.end)!.kind
          const rate = plan.rates[channel][kind]
          const energy = power == null ? null : power / 4
          slots.push({ time, kind, rate, power, energy, cost: energy == null ? null : energy * rate })
        }
        return { day, ...summarize(slots) }
      })
      return { site, channel, key: site.id + ':' + channel, daily, ...summarize(daily.flatMap(entry => entry.slots)) }
    })
  })
}
export type AnalysisRow = ReturnType<typeof analyseSites>[number]

// Ranking needs identical time coverage. Never add the values of unrelated channels.
export function rankRows<T extends Summary>(rows: T[], mode: Mode, descending: boolean) {
  const valid = rows.filter(row => row.complete)
  return [...rows].sort((a, b) => {
    if (a.complete !== b.complete) return a.complete ? -1 : 1
    if (!a.complete) return 0
    return (a[mode]! - b[mode]!) * (descending ? -1 : 1)
  }).map(row => ({ row, rank: row.complete ? 1 + valid.filter(other => other[mode]! > row[mode]!).length : null }))
}
export function splitBands(summary: Summary) {
  return tariffKinds.map(kind => ({ kind, ...summarize(summary.slots.filter(slot => slot.kind === kind)) }))
}
export function channelLabel(site: Site, channel: Channel) {
  return [site.name || site.id, channels[channel].label].join(' · ')
}
