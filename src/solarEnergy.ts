import { HOUR, type Span } from './energy'
import { DAY, SITE_OFFSET, siteDate, siteDayStart } from './energyCalendar'
import { beijingDayStart, demoInverterPower, maxEnergyInterval, renewablesDemoHistory, renewablesDemoStep, type RenewablesDemoFrame } from './renewablesDemo'
import type { DemoLocation } from './demoWeather'

export const solarTimezone = 'Asia/Shanghai'
export type SolarPeriod = 'day' | 'month' | 'year'
export type SolarBucket = Span & { label: string; generated: number; selfUsed: number; exported: number; peak: number }
type SolarTotals = Omit<SolarBucket, keyof Span | 'label'>
const time = new Intl.DateTimeFormat('zh-CN', { timeZone: solarTimezone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const numeric = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })

export function solarTime(timestamp: number) { return time.format(timestamp) }
export function solarValue(value: number | null | undefined, unit?: string) {
  if (value == null || !Number.isFinite(value)) return '—'
  return numeric.format(value) + (unit ? ' ' + unit : '')
}

export function solarPeriodStart(period: SolarPeriod, date: string) {
  if (period === 'year' && /^\d{4}$/.test(date)) return siteDayStart(date + '-01-01')
  if (period === 'month' && /^\d{4}-\d{2}$/.test(date)) return siteDayStart(date + '-01')
  return period === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? siteDayStart(date) : null
}

export function solarWindow(period: SolarPeriod, date: string, historyEnd: number): Span | undefined {
  const start = solarPeriodStart(period, date)
  if (start === null || start >= historyEnd) return
  let end = start + DAY
  if (period === 'month') end = nextMonthStart(start)
  if (period === 'year') end = siteDayStart(String(Number(date) + 1) + '-01-01') ?? end
  return { start, end: Math.min(end, historyEnd) }
}

function nextMonthStart(time: number) {
  const local = new Date(time + SITE_OFFSET)
  return local.setUTCMonth(local.getUTCMonth() + 1, 1) - SITE_OFFSET
}

function solarShare(frame: RenewablesDemoFrame, device?: string) {
  const generated = device ? demoInverterPower(frame, device) ?? 0 : frame.solarKw
  const excessPv = Math.max(0, frame.solarKw - frame.loadKw + Math.min(0, frame.batteryKw))
  const exported = frame.solarKw ? generated * excessPv / frame.solarKw : 0
  return { generated, exported }
}

export function demoSolarTotals(samples: RenewablesDemoFrame[], device?: string): SolarTotals {
  let generated = 0
  let exported = 0
  let peak = 0
  for (let index = 0; index < samples.length; index++) {
    const current = solarShare(samples[index], device)
    peak = Math.max(peak, current.generated)
    const next = samples[index + 1]
    if (!next) continue
    if (next.gapBefore || next.timestamp <= samples[index].timestamp || next.timestamp - samples[index].timestamp > maxEnergyInterval) continue
    const duration = (next.timestamp - samples[index].timestamp) / HOUR
    const after = solarShare(next, device)
    generated += (current.generated + after.generated) / 2 * duration
    exported += (current.exported + after.exported) / 2 * duration
  }
  return { generated, exported, selfUsed: Math.max(0, generated - exported), peak }
}

export function demoSolarToday(timestamp: number, device?: string, location?: DemoLocation) {
  return demoSolarTotals(renewablesDemoHistory({ start: beijingDayStart(timestamp), end: timestamp }, renewablesDemoStep, location), device)
}

export function demoSolarBuckets(period: SolarPeriod, window: Span, device?: string, location?: DemoLocation): SolarBucket[] {
  const buckets: SolarBucket[] = []
  for (let start = window.start; start < window.end;) {
    const localDate = siteDate(start)
    let label = localDate.slice(5)
    let end = start + DAY
    if (period === 'year') {
      label = Number(localDate.slice(5, 7)) + ' 月'
      end = nextMonthStart(start)
    } else if (period === 'day') {
      label = time.format(start).slice(-5)
      end = start + HOUR
    }
    end = Math.min(end, window.end)
    buckets.push({ start, end, label, ...demoSolarTotals(renewablesDemoHistory({ start, end }, renewablesDemoStep, location), device) })
    start = end
  }
  return buckets
}
