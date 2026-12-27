import { HOUR, calculateEnergy, compareBranches, type Span } from './energy'
import { DAY, siteDate, siteDayStart, siteHourLabels } from './energyCalendar'
import { includesReplay, splitDirections, type PowerTrace } from './energyFlow'

export type EnergyProject = { id: string; name: string; before: string; after: string; price: number | null }
export type EfficiencyBook = { daily: number | null; weekly: number | null; projects: EnergyProject[] }
export const emptyEfficiency = (): EfficiencyBook => ({ daily: null, weekly: null, projects: [] })

function validBudget(n: number | null) {
  return n === null || (Number.isFinite(n) && n > 0 && n <= 1e10)
}

export function decodeEfficiency(raw: unknown): EfficiencyBook {
  const book = raw as EfficiencyBook
  if (!book || !validBudget(book.daily) || !validBudget(book.weekly) || !Array.isArray(book.projects) ||
      book.projects.length > 40 || !book.projects.every(p => p && typeof p.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(p.id) &&
        typeof p.name === 'string' && p.name.trim() && p.name.length <= 40 &&
        typeof p.before === 'string' && siteDayStart(p.before) !== null &&
        typeof p.after === 'string' && siteDayStart(p.after) !== null && p.before < p.after &&
        (p.price === null || (Number.isFinite(p.price) && p.price >= 0 && p.price <= 10000))) ||
      new Set(book.projects.map(p => p.id)).size !== book.projects.length) {
    throw new Error('节能项目或预算数据无效')
  }
  return book
}

// Work in forward kWh. A period containing generation must never net against
// consumption, and a gap must never result in an apparent saving.
export function consumption(trace: PowerTrace) {
  const [forward] = splitDirections(trace.intervals)
  return { ...trace, intervals: forward }
}

export function budgetUsage(trace: PowerTrace, end: number, hours: 24 | 168, target: number | null) {
  const span = { start: end - hours * HOUR, end }
  const { energy, coverage } = calculateEnergy(trace.intervals, span)
  const complete = coverage === 1
  const remaining = complete && target !== null && energy !== null ? target - energy : null
  const ratio = target !== null && energy !== null ? energy / target : null
  const state = energy === null ? '缺测' : target === null ? '未设预算'
    : energy > target + 1e-8 ? (complete ? '超预算' : '观测已超预算') : !complete ? '覆盖不全' : '预算内'
  return { ...span, target, hours, energy, coverage, remaining, ratio, state, replay: includesReplay(trace, span) }
}

export function completeDays(end: number) {
  const midnight = siteDayStart(siteDate(end))!
  return Array.from({ length: 6 }, (_, i) => siteDate(midnight - (6 - i) * DAY))
}

export function observedDays(trace: PowerTrace, end: number) {
  return completeDays(end).map(date => {
    const start = siteDayStart(date)!
    const span = { start, end: start + DAY }
    return { date, ...span, ...calculateEnergy(trace.intervals, span), replay: includesReplay(trace, span) }
  })
}

// Compare the same metered minutes on both days. No extrapolation across
// missing telemetry or between different days of plant operation.
export function compareProject(trace: PowerTrace, end: number, project: EnergyProject) {
  const start = siteDayStart(project.after)!
  const before = siteDayStart(project.before)!
  const shift = start - before
  const window = { start, end: start + DAY }
  const outside = before < end - 7 * DAY || start + DAY > end
  const reference = trace.intervals.filter(s => s.end > before && s.start < before + DAY)
    .map(s => ({ ...s, start: s.start + shift, end: s.end + shift }))
  const measured = trace.intervals.filter(s => s.end > start && s.start < start + DAY)
  function compare(span: Span) {
    const { coverage, energy: [base, actual] } = compareBranches([reference, measured], span)
    const delta = base !== null && actual !== null && !outside ? base - actual : null
    return { ...span, base, actual, coverage, delta }
  }
  const periods = siteHourLabels(project.after).map(row => ({ hour: row.hour, ...compare(row) }))
  const daily = compare(window)
  const qualified = !outside && daily.coverage >= .8
  const saving = qualified ? daily.delta : null
  const rate = saving !== null && daily.base ? saving / daily.base : null
  const amount = saving !== null && project.price !== null ? saving * project.price : null
  const replay = includesReplay(trace, window) || includesReplay(trace, { start: before, end: before + DAY })
  const state = outside ? '超出近 7 天历史范围' : !daily.coverage ? '无共同有效时段' : !qualified ? '共同覆盖不足 80%'
    : daily.coverage < 1 ? '仅比较共同观测时段' : '两日完整覆盖'
  return { ...daily, project, shift, periods, state, saving, rate, amount, replay, outside }
}
