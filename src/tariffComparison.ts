import { calculateEnergy, HOUR, powerIntervals, type EnergyHours, type Span } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart, validateTariffPlan, type TariffPlan } from './energyCalendar'
import type { HistorySample } from './useMonitoringFeed'

export const levels = ['尖峰', '峰', '平', '谷', '深谷'] as const
export type Level = typeof levels[number]
export type RateBand = { kind: Level; start: string; end: string }
export type RateRule = {
  name: string
  scope: 'base' | 'date' | 'range'
  from: string
  to: string
  flat: boolean
  rates: Record<Level, number>
  bands: RateBand[]
}
export type ComparisonBook = { current: RateRule[]; alternative: RateRule[] }
type Charge = { kind: Level | '单一'; price: number; rule: RateRule }
export type Segment = Span & {
  current: Charge; alternative: Charge
  coverage: number; energy: number | null; cost: number | null; other: number | null; delta: number | null
  valid: Span[]
}

export function fromStation(plan: TariffPlan, name: string, flat = false): RateRule {
  return {
    name, scope: 'base', from: '', to: '', flat,
    rates: { ...plan.rates, 尖峰: plan.rates.峰, 深谷: plan.rates.谷 },
    bands: plan.bands.map(b => ({ ...b })).sort((a, b) => a.start.localeCompare(b.start)),
  }
}

export const rulePeriod = (rule: RateRule) => rule.scope === 'base' ? '长期'
  : rule.scope === 'date' ? rule.from : (rule.from || '不限') + ' 至 ' + (rule.to || '不限')

export function ruleError(rule: RateRule): string {
  if (typeof rule?.name !== 'string' || !rule.name.trim() || rule.name.length > 24) return '请输入 1 至 24 字的规则名。'
  if (!['base','date','range'].includes(rule.scope) || typeof rule.flat !== 'boolean' ||
      typeof rule.from !== 'string' || typeof rule.to !== 'string') return '规则格式错误。'
  if (rule.scope !== 'base') {
    if (rule.scope === 'date' && !rule.from) return '请选择指定日期。'
    if (rule.scope === 'range' && !rule.from && !rule.to) return '请至少设置一个日期边界。'
    if ((rule.from && siteDayStart(rule.from) === null) || (rule.scope === 'range' && rule.to && siteDayStart(rule.to) === null))
      return '生效日期无效。'
    if (rule.scope === 'range' && rule.from && rule.to && rule.to < rule.from) return '结束日期早于开始日期。'
  }
  if (levels.some(k => !Number.isFinite(rule.rates?.[k]) || rule.rates[k] < 0))
    return '单价必须为非负数。'
  if (!Array.isArray(rule.bands) || rule.bands.some(b => !levels.includes(b?.kind))) return '时段类别无效。'
  // Reuse the station's interval checks. This projection never goes into station storage.
  return validateTariffPlan({ rates: rule.rates, bands: rule.bands.map(b => ({ ...b, kind: '平' })) }).error
}

export function bookError(book: ComparisonBook): string {
  // The current fallback is always read from the independent station plan.
  for (const [side, rules] of [['当前', book?.current], ['备选', book?.alternative]] as const) {
    if (!Array.isArray(rules) || (side === '备选' && !rules.length)) return side + '缺少规则。'
    const names = new Set<string>()
    const dates = new Set<string>()
    for (const [i, rule] of rules.entries()) {
      const prefix = side + '「' + (rule?.name || '未命名') + '」· '
      const error = ruleError(rule)
      if (error) return prefix + error
      if ((rule.scope === 'base') !== (side === '备选' && i === 0)) return prefix + '默认规则位置无效。'
      if (names.has(rule.name.trim())) return prefix + '规则名称重复。'
      if (dates.has(rulePeriod(rule))) return prefix + '已存在相同日期规则。'
      names.add(rule.name.trim())
      dates.add(rulePeriod(rule))
    }
  }
  return ''
}

// Each side starts with a fallback. Equal-length ranges follow the order shown in the editor.
export function chooseRule(rules: RateRule[], date: string) {
  let chosen = rules[0]
  let shortest = Infinity
  for (const rule of rules) {
    if (rule.scope === 'date' && rule.from === date) return rule
    if (rule.scope !== 'range' || (rule.from && rule.from > date) || (rule.to && rule.to < date)) continue
    const duration = rule.from && rule.to ? siteDayStart(rule.to)! - siteDayStart(rule.from)! : Number.MAX_SAFE_INTEGER
    if (duration < shortest) { chosen = rule; shortest = duration }
  }
  return chosen
}

function schedule(rule: RateRule, day: number) {
  if (rule.flat) return [{ start: day, kind: '单一' as const, price: rule.rates.平, rule }]
  return rule.bands.map(({ kind, start }) => ({
    start: day + Number(start.slice(0, 2)) * HOUR + Number(start.slice(3)) * 60_000, kind, price: rule.rates[kind], rule,
  })).sort((a, b) => a.start - b.start)
}

export function compareTariffs(samples: HistorySample[], hours: EnergyHours, span: Span, book: ComparisonBook) {
  const intervals = powerIntervals(samples, hours)
  const rows: Segment[] = []
  const step = hours === 24 ? HOUR : DAY
  for (let day = siteDayStart(siteDate(span.start))!; day < span.end; day += DAY) {
    const current = schedule(chooseRule(book.current, siteDate(day)), day)
    const alternative = schedule(chooseRule(book.alternative, siteDate(day)), day)
    const edges = new Set([Math.max(day, span.start), Math.min(day + DAY, span.end)])
    for (const b of [...current, ...alternative]) if (b.start > span.start && b.start < span.end) edges.add(b.start)
    // Hour cuts keep a chart drill-down exact, even across midnight or a minute-level rate change.
    for (let t = day + step; t < day + DAY; t += step) if (t > span.start && t < span.end) edges.add(t)
    const sorted = [...edges].sort((a, b) => a - b)
    let a = 0, b = 0
    for (let i = 1; i < sorted.length; i++) {
      const start = sorted[i - 1], end = sorted[i]
      while (current[a + 1]?.start <= start) a++
      while (alternative[b + 1]?.start <= start) b++
      const { energy, coverage } = calculateEnergy(intervals, { start, end })
      const cost = energy === null ? null : energy * current[a].price
      const other = energy === null ? null : energy * alternative[b].price
      const valid: Span[] = []
      for (const interval of intervals) {
        if (interval.end <= start || interval.start >= end) continue
        const last = valid.at(-1)
        if (last && last.end === interval.start) last.end = Math.min(interval.end, end)
        else valid.push({ start: Math.max(interval.start, start), end: Math.min(interval.end, end) })
      }
      rows.push({ start, end, current: current[a], alternative: alternative[b], energy, coverage, cost, other, valid,
        delta: cost === null || other === null ? null : other - cost })
    }
  }
  return rows
}

export function summarize(rows: Segment[]) {
  let energy = 0, cost = 0, other = 0, duration = 0, covered = 0
  for (const row of rows) {
    duration += row.end - row.start
    covered += row.coverage * (row.end - row.start)
    energy += row.energy ?? 0
    cost += row.cost ?? 0
    other += row.other ?? 0
  }
  return {
    energy: covered ? energy : null, cost: covered ? cost : null, other: covered ? other : null,
    delta: covered ? other - cost : null, coverage: duration ? covered / duration : 0, covered, duration,
  }
}

export function timeGroups(rows: Segment[], hours: EnergyHours) {
  const groups = new Map<number, Segment[]>()
  for (const row of rows) {
    const floor = hours === 24 ? Math.floor(row.start / HOUR) * HOUR : siteDayStart(siteDate(row.start))!
    if (!groups.has(floor)) groups.set(floor, [])
    groups.get(floor)!.push(row)
  }
  return Array.from(groups, ([floor, group]) => ({
    start: group[0].start, end: group.at(-1)!.end, ...summarize(group),
    label: hours === 24 ? siteDateTime(floor).slice(11, 13) : siteDate(floor).slice(5).replace('-', '/'),
  }))
}

export function comparisonCsv(rows: Segment[], book: ComparisonBook, samples: HistorySample[], source: string, hours: EnergyHours) {
  const total = summarize(rows)
  const stamp = (t: number) => siteDateTime(t, true) + '.' + String(t % 1000).padStart(3, '0')
  return [
    ['分时电费试算 · UTC+8', source, '有功功率梯形积分，保留正负号，跨距大于 ' + (hours === 24 ? 4 : 24) + ' 分钟不计费'],
    ['净电量 kWh', '当前元', '备选元', '备选减当前元', '覆盖率', '有效秒'],
    [total.energy, total.cost, total.other, total.delta, total.coverage, total.covered / 1000],
    [],
    ['起始', '截止', '当前规则', '当前档', '当前元/kWh', '备选规则', '备选档', '备选元/kWh', '净电量 kWh', '当前元', '备选元', '差额元', '覆盖率', '有效区间'],
    ...rows.map(r => [stamp(r.start), stamp(r.end), ...[r.current,r.alternative].flatMap(c => [c.rule.name,c.kind,c.price]),
      r.energy, r.cost, r.other, r.delta, r.coverage, r.valid.map(v => stamp(v.start) + ' ~ ' + stamp(v.end)).join(' / ')]),
    [],
    ['方案', '规则名', '日期类型', '执行日期', '开始', '结束', '档位', '元/kWh', '指定日期优先，再取最短区间，同长按顺序'],
    ...[book.current, book.alternative].flatMap((rules, i) => rules.flatMap(rule => {
      const prefix = [i ? '备选' : '当前', rule.name, { base:'默认', date:'指定', range:'区间' }[rule.scope], rulePeriod(rule)]
      return rule.flat ? [[...prefix, '00:00','24:00','单一',rule.rates.平]]
        : rule.bands.map(b => [...prefix, b.start,b.end,b.kind,rule.rates[b.kind]])
    })),
    [],
    ['历史样本 UTC+8', '功率 kW', '时间戳 ms'],
    ...samples.map(s => [stamp(s.time), s.value, s.time]),
  ]
}
