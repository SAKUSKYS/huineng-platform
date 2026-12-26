import { calculateEnergy, HOUR, powerIntervals } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import { offsetClock } from './loadAnalysis'
import type { HistorySample } from './useMonitoringFeed'

export const HALF_HOUR = HOUR / 2
export const slotLabel = (i: number) => offsetClock(i * HALF_HOUR)
export type Power = number | null
export type LoadPlan = {
  createdAt: number
  updatedAt: number
  threshold: number
  baseline: Power[]
  values: Power[]
}

export function forecastLoad(samples: HistorySample[], date: string, latest: number) {
  const start = siteDayStart(date)
  if (start === null) throw new Error('日期无效')
  // Use the same day-ahead cutoff when replaying past dates. Never interpolate
  // training data using a sample that arrived after this cutoff.
  const cutoff = start - DAY
  const history = powerIntervals(samples.filter(s => s.time <= latest), 168, 300_000)
  const prior = history.filter(interval => interval.end <= cutoff)
  return Array.from({ length: 48 }, (_, index) => {
    const at = start + index * HALF_HOUR
    const end = at + HALF_HOUR
    const basis = Array.from({ length: 5 }, (_, n) => {
      const offset = (n + 2) * DAY
      const reading = calculateEnergy(prior, { start: at - offset, end: end - offset })
      return { date: siteDate(at - offset), value: reading.coverage === 1 ? reading.average : null, coverage: reading.coverage }
    })
    const included = basis.flatMap(day => day.value ?? [])
    const forecast = included.length < 2 ? null : included.reduce((sum, value) => sum + value, 0) / included.length
    const actual = calculateEnergy(history, { start: at, end })
    const complete = end <= latest
    return {
      index, label: slotLabel(index) + '–' + slotLabel(index + 1), at, end, basis, count: included.length, forecast,
      low: forecast === null ? null : Math.min(...included), high: forecast === null ? null : Math.max(...included),
      actual: complete && actual.coverage === 1 ? actual.average : null, coverage: actual.coverage, complete,
    }
  })
}

export function reviewLoad(rows: ReturnType<typeof forecastLoad>, plan?: LoadPlan) {
  const slots = rows.map(row => {
    const target = plan ? plan.values[row.index] : row.forecast
    const difference = target === null || row.actual === null ? null : row.actual - target
    const rate = difference === null || !target ? null : difference / Math.abs(target) * 100
    const exceeded = Boolean(plan && difference !== null && (rate === null ? difference !== 0 : Math.abs(rate) > plan.threshold + 1e-9))
    const status = target === null ? (plan ? '未编制' : '样本不足')
      : !row.complete ? '待结算' : row.actual === null ? '缺测'
      : !plan ? '已回测' : exceeded ? (difference! > 0 ? '超计划' : '低于计划') : '达标'
    return { ...row, target, difference, rate, exceeded, status }
  })
  const available = slots.filter(slot => slot.target !== null)
  const peak = available.reduce<typeof slots[number] | undefined>((best, slot) =>
    !best || slot.target! > best.target! ? slot : best, undefined)
  const matched = slots.filter(slot => slot.difference !== null)
  const totalError = matched.reduce((sum, row) => sum + Math.abs(row.difference!), 0)
  const totalActual = matched.reduce((sum, row) => sum + Math.abs(row.actual!), 0)
  return {
    slots, peak, count: available.length,
    energy: available.length ? available.reduce((sum, row) => sum + row.target! / 2, 0) : null,
    matched: matched.length, exceeded: matched.filter(slot => slot.exceeded).length,
    matchedEnergy: matched.length ? matched.reduce((sum, row) => sum + row.target! / 2, 0) : null,
    actualEnergy: matched.length ? matched.reduce((sum, row) => sum + row.actual! / 2, 0) : null,
    delta: matched.length ? matched.reduce((sum, row) => sum + row.difference! / 2, 0) : null,
    mae: matched.length ? totalError / matched.length : null,
    wape: totalActual ? totalError / totalActual * 100 : null,
  }
}

export function planStorageKey(user: string, site: string, source: string, circuit: string, date: string) {
  return 'huineng.load-plan.v1.' + JSON.stringify([user, site, source, circuit, date])
}

const validPower = (value: number) => Number.isFinite(value) && Math.abs(value) <= 1e9
const validSeries = (values: unknown) => Array.isArray(values) && values.length === 48 &&
  values.every(value => value === null || validPower(value)) && values.some(value => value !== null)

export function parsePlan(raw: string | null): LoadPlan | undefined {
  if (raw === null) return
  const plan = JSON.parse(raw) as LoadPlan
  if (!plan || !validSeries(plan.values) || !validSeries(plan.baseline) ||
    !Number.isFinite(plan.threshold) || plan.threshold < 0 || plan.threshold > 100 ||
    !Number.isSafeInteger(plan.createdAt) || !Number.isSafeInteger(plan.updatedAt) ||
    plan.createdAt < 0 || plan.updatedAt < plan.createdAt || plan.updatedAt > 8.64e15 - DAY) {
    throw new Error('计划数据无效')
  }
  return plan
}

export type Adjustment = { from: number; to: number; mode: 'scale' | 'set' | 'restore'; amount: number; threshold: number }

export function adjustPlan(baseline: Power[], edit: Adjustment, now: number, current?: LoadPlan): LoadPlan {
  const { from, to, mode, amount, threshold } = edit
  if (!validSeries(baseline)) throw new Error('无有效预测，暂不能建立计划')
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 48 || from >= to) throw new Error('请选择有效时段')
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) throw new Error('偏差阈值须在 0% 至 100% 之间')
  if (mode !== 'restore' && !validPower(amount)) throw new Error('请输入有效调整值')
  if (mode === 'scale' && (amount < -100 || amount > 1000)) throw new Error('调整比例须在 -100% 至 1000% 之间')
  const values = (current?.values ?? baseline).map((value, i) => {
    if (i < from || i >= to) return value
    if (mode === 'restore') return baseline[i]
    if (mode === 'set') return amount
    return value === null ? null : value * (1 + amount / 100)
  })
  if (!validSeries(values)) throw new Error('调整结果超出范围')
  return { baseline, values, threshold, createdAt: current?.createdAt ?? now, updatedAt: now }
}
