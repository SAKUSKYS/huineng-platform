import { DAY, siteDate, siteDayStart } from './energyCalendar'
import { forecastLoad, slotLabel, type Power } from './loadPlanning'
import type { HistorySample } from './useMonitoringFeed'

export type ResponseBasis = 'mean' | 'prior' | 'date'
export type ScenarioInput = {
  date: string; from: number; to: number
  basis: ResponseBasis; compare: string; target: number; price: number
}
type ResponseReading = {
  actual: Power; baseline: Power; coverage: number; samples: number; complete: boolean
}
export type ResponseCase = ScenarioInput & {
  name: string; savedAt: number; capturedAt: number; readings: ResponseReading[]
}
export const responsePeriod = (s: ScenarioInput) => slotLabel(s.from) + '–' + slotLabel(s.to)
export const priorDay = (date: string) => siteDate(siteDayStart(date)! - DAY)
export const basisText = (s: ScenarioInput) => s.basis === 'mean' ? '同期均值' : s.basis === 'prior' ? priorDay(s.date) : s.compare
export const responseStates = ['已达标', '未达标', '缺测', '基线无效', '待结束'] as const

export function responseError(s: ScenarioInput) {
  if (!s || siteDayStart(s.date) === null || !['date', 'prior', 'mean'].includes(s.basis)) return '请检查测算日期和基线类型'
  if (s.basis === 'date' && (!s.compare || siteDayStart(s.compare) === null || s.compare >= s.date)) return '基准日必须早于响应日'
  if (!Number.isInteger(s.from) || !Number.isInteger(s.to) || s.from < 0 || s.to > 48 || s.from >= s.to) return '结束时刻必须晚于起始时刻'
  if (!Number.isFinite(s.target) || s.target <= 0 || s.target > 1e9) return '请填写大于零的削减目标'
  if (!Number.isFinite(s.price) || s.price < 0 || s.price > 1e6) return '请填写非负补贴单价'
  return ''
}

export function responseReadings(samples: HistorySample[], end: number, date: string, basis: ResponseBasis, compare: string): ResponseReading[] {
  const actual = forecastLoad(samples, date, end)
  const reference = basis === 'prior' ? priorDay(date) : compare
  const rows = basis === 'mean' || siteDayStart(reference) === null || reference >= date ? undefined : forecastLoad(samples, reference, end)
  return actual.map(row => {
    const baseline = basis === 'mean' ? row.forecast : rows?.[row.index].actual ?? null
    return { actual: row.actual, baseline, samples: basis === 'mean' ? row.count : Number(baseline !== null),
      complete: row.complete, coverage: row.coverage }
  })
}

export function assessResponse(s: ScenarioInput, readings: ResponseReading[]) {
  const error = responseError(s)
  if (error || readings.length !== 48) throw new Error(error || '时段记录不完整')
  const slots = readings.map((r, index) => {
    const active = s.from <= index && index < s.to
    const valid = r.complete && r.actual !== null && Number.isFinite(r.actual) && r.coverage === 1 &&
      r.baseline !== null && Number.isFinite(r.baseline) && r.baseline > 0 && r.samples >= (s.basis === 'mean' ? 2 : 1)
    // A reverse flow cannot increase the avoided consumption beyond its baseline.
    const reduction = valid ? r.baseline! - Math.max(0, r.actual!) : null
    const goal = active && r.baseline !== null && r.baseline > 0 ? r.baseline - s.target : null
    return { ...r, index, active, reduction, target: goal, forecast: r.baseline, low: null, high: null,
      label: slotLabel(index) + '–' + slotLabel(index + 1), exceeded: active && reduction !== null && reduction + 1e-9 < s.target }
  })
  const period = slots.filter(row => row.active)
  const valid = period.filter(row => row.reduction !== null).length
  const qualified = valid === period.length
  const hours = period.length / 2
  const targetEnergy = s.target * hours
  const net = qualified ? period.reduce((sum, row) => sum + row.reduction! / 2, 0) : null
  const average = net === null ? null : net / hours
  const achievement = average === null ? null : average / s.target * 100
  const met = achievement !== null && achievement + 1e-9 >= 100
  const payout = net === null ? null : met ? Math.min(net, targetEnergy) * s.price : 0
  const status = qualified ? met ? '已达标' : '未达标'
    : period.some(row => !row.complete) ? '待结束'
    : period.some(row => row.actual === null || row.coverage !== 1) ? '缺测' : '基线无效'
  return { slots, period, valid, qualified, hours, targetEnergy, net, average, achievement, met, payout, status }
}

export function readCases(raw: string | null): ResponseCase[] {
  const cases = JSON.parse(raw ?? '[]')
  const finiteOrNull = (v: Power) => v === null || Number.isFinite(v)
  const timestamp = (v: number) => Number.isSafeInteger(v) && v > 0 && v < 8.64e15 - DAY
  if (!Array.isArray(cases) || cases.some((c: ResponseCase) => responseError(c) ||
    !timestamp(c.savedAt) || !timestamp(c.capturedAt) || typeof c.name !== 'string' || !c.name.trim() || c.name.length > 48 ||
    !Array.isArray(c.readings) || c.readings.length !== 48 || c.readings.some(r => !r ||
      !finiteOrNull(r.actual) || !finiteOrNull(r.baseline) || !Number.isFinite(r.coverage) || r.coverage < 0 || r.coverage > 1 ||
      typeof r.complete !== 'boolean' || !Number.isInteger(r.samples) || r.samples < 0 || r.samples > 5))) {
    throw new Error('无法读取本机响应记录')
  }
  return cases
}

// Keep a single version of overlapping intervals per circuit, newest first.
// Invalid or unfinished scenarios never count as delivered energy or subsidies.
export function responseStatistics(cases: ResponseCase[]) {
  const occupied = new Set<string>()
  const rows = [...cases].sort((a, b) => b.savedAt - a.savedAt).map(item => {
    const result = assessResponse(item, item.readings)
    const keys = result.period.map(row => item.date + '-' + row.index)
    const overlap = result.qualified && keys.some(key => occupied.has(key))
    const included = result.qualified && !overlap
    if (included) keys.forEach(key => occupied.add(key))
    return { item, result, included, overlap }
  })
  const counted = rows.filter(row => row.included)
  const net = counted.reduce((sum, row) => sum + row.result.net!, 0)
  const target = counted.reduce((sum, row) => sum + row.result.targetEnergy, 0)
  const payout = counted.reduce((sum, row) => sum + row.result.payout!, 0)
  const met = counted.filter(row => row.result.met).length
  return { rows, counted, met, net, target, payout, achievement: target > 0 ? net / target * 100 : null }
}
