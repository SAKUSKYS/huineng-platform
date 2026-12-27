import { HOUR, calculateEnergy, compareBranches, powerIntervals, type Span } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import { normalizeQuerySamples } from './dataQuery'
import type { HistorySample } from './useMonitoringFeed'

export const energyViews = [
  ['circuits', '回路用能'], ['flow', '能流分析'], ['night', '夜间排查'], ['shifts', '班组能耗'],
  ['deviation', '偏差分析'], ['diagnosis', '用能诊断'], ['benchmark', '能效对标'], ['efficiency', '节能管理'],
] as const
export function energyView(query: URLSearchParams) {
  const id = query.get('view') ?? query.get('tab')
  return energyViews.find(item => item[0] === id)?.[0] ?? 'circuits'
}

export type Schedule = { begin: string; team: string }[]
export type ShiftPolicy = { shifts: Schedule; basis: 'previous' | 'hour' | 'target'; target: number; threshold: number }
export const defaultPolicy = (): ShiftPolicy => ({
  shifts: [{ begin: '06:00', team: '甲班' }, { begin: '14:00', team: '乙班' }, { begin: '22:00', team: '丙班' }],
  basis: 'previous', target: 0, threshold: 5,
})

export function policyError(policy: ShiftPolicy) {
  if (!Array.isArray(policy?.shifts) || ![2, 3, 4].includes(policy.shifts.length)) return '每天可排 2 至 4 班。'
  let previous = ''
  for (const shift of policy.shifts) {
    if (typeof shift?.team !== 'string' || !shift.team.trim() || shift.team.length > 16) return '请填写 1 至 16 字的班组名称。'
    if (typeof shift.begin !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(shift.begin) || shift.begin <= previous) return '请按时间先后填写不同的开班时间。'
    previous = shift.begin
  }
  if (!['previous', 'hour', 'target'].includes(policy.basis) || (policy.basis === 'target' && (!Number.isFinite(policy.target) || policy.target <= 0 || policy.target > 1e7))) return '目标平均负荷须大于 0 且不超过 1000 万 kW。'
  if (!Number.isFinite(policy.threshold) || policy.threshold < 0 || policy.threshold > 1000) return '超耗阈值应在 0% 至 1000% 之间。'
  return ''
}

export function shiftDay(time: number, shifts: Schedule) {
  return siteDate(siteDateTime(time).slice(11) < shifts[0].begin ? time - DAY : time)
}

export function shiftWindows(day: string, shifts: Schedule) {
  const midnight = siteDayStart(day)
  if (midnight == null) return []
  const starts = shifts.map(item => midnight + Number(item.begin.slice(0, 2)) * HOUR + Number(item.begin.slice(3)) * 60_000)
  return starts.map((start, index) => ({ start, end: starts[index + 1] ?? starts[0] + DAY, team: shifts[index].team, index }))
}

function split(span: Span, step: number) {
  const result: Span[] = []
  for (let start = span.start; start < span.end; start += step) result.push({ start, end: Math.min(start + step, span.end) })
  return result
}

export const minimumCoverage = 0.8
export const cadence = 300_000
export function shiftAnalysis(samples: HistorySample[], day: string, policy: ShiftPolicy, asOf: number) {
  const readings = normalizeQuerySamples(samples).filter(item => item.time <= asOf)
  const intervals = powerIntervals(readings, 168, cadence)
  // Align the earlier trace with the current one. compareBranches clips both to
  // their exact intersection, including interruptions inside an hour.
  const offset = policy.basis === 'hour' ? HOUR : DAY
  const reference = policy.basis !== 'target' ? intervals.map(item => ({ ...item, start: item.start + offset, end: item.end + offset }))
    : intervals.map(item => ({ ...item, startPower: policy.target, endPower: policy.target }))
  function measure(span: Span) {
    const actual = calculateEnergy(intervals, span, readings, false)
    const current = intervals.filter(item => item.end > span.start && item.start < span.end)
    const base = reference.filter(item => item.end > span.start && item.start < span.end)
    const { coverage: common, energy: [observed, baseline] } = compareBranches([current, base], span)
    const duration = common * (span.end - span.start) / HOUR
    const difference = observed != null && baseline != null ? observed - baseline : null
    const rate = difference != null && baseline != null && baseline > 0 ? difference / baseline * 100 : null
    const state = span.start >= asOf ? '未开始' : span.end > asOf ? '进行中' : !actual.coverage ? '缺测'
      : !common ? '缺基准' : common < minimumCoverage ? '覆盖不足' : rate == null ? '基准非正'
        : rate > policy.threshold + 1e-8 ? '超耗' : '未超阈值'
    return { ...span, ...actual, common, observed, baseline, difference, rate, state,
      referencePower: baseline != null && duration ? baseline / duration : null,
      commonPower: observed != null && duration ? observed / duration : null }
  }
  const shifts = shiftWindows(day, policy.shifts).map(row => {
    const hours = split(row, HOUR).map(span => ({ ...measure(span), team: row.team, index: row.index }))
    const valid = hours.filter(item => item.state === '超耗' || item.state === '未超阈值').length
    const excess = hours.filter(item => item.state === '超耗').length
    return { ...row, ...measure(row), hours, valid, excess }
  })
  return { shifts, quarters: (span: Span) => split(span, HOUR / 4).map(measure) }
}
export type ShiftHour = ReturnType<typeof shiftAnalysis>['shifts'][number]['hours'][number]

export function prioritizeHours(rows: ShiftHour[]) {
  const score = (row: ShiftHour) => row.state === '超耗' ? 3 : row.state === '未超阈值' ? 2 : row.energy != null ? 1 : 0
  return [...rows].sort((a, b) => score(b) - score(a) || (b.difference ?? -Infinity) - (a.difference ?? -Infinity) || b.start - a.start)
}

export function shiftAdvice(row: ShiftHour) {
  switch (row.state) {
    case '未开始': return '时段尚未开始，可选择之前的生产日。'
    case '进行中': return '当前时段尚未结束，已采部分仅供跟踪。'
    case '缺测': return '本时段没有连续有效采样，请核对回路采集状态和历史留存范围。'
    case '缺基准': return '基准时段没有重叠采样，可核对历史或指定目标平均负荷。'
    case '覆盖不足': return '共同覆盖不足 80%，不作超耗判断。请核对采集间断及基准时段数据。'
    case '基准非正': return '同期基准不大于零，请核对反送电或停产记录后再选择基准。'
    case '超耗': return '可比时段电耗高于阈值。请核对分段负荷、开停机记录和当班产量，确认是否有额外用电。'
    default: return '本时段偏差未超过阈值，可结合当班产量进一步核对单耗。'
  }
}
