import { HOUR, powerIntervals, type EnergyHours, type Span } from './energy'
import { siteDate, siteDateTime } from './energyCalendar'
import { compareTariffs, type ComparisonBook, type Segment } from './tariffComparison'
import type { HistorySample } from './useMonitoringFeed'

export type Direction = 1 | -1
export const sides = ['current', 'alternative'] as const
export type Side = typeof sides[number]
export type ExchangeRow = Pick<Segment, 'start' | 'end' | Side> & {
  covered: number
  purchased: number | null
  sent: number | null
}

export function parseSalePrice(raw: string) {
  const value = raw.trim()
  if (!value) return null
  return /^-?(?:\d{1,5}(?:\.\d{0,8})?|\.\d{1,8})$/.test(value) ? Number(value) : NaN
}

// Positive area of the clipped linear power ramp, measured in kWh.
// If it crosses zero, the positive part is a triangle, not a trapezoid.
function positiveArea(a: number, b: number, hours: number) {
  if (a <= 0 && b <= 0) return 0
  if (a >= 0 && b >= 0) return (a + b) * hours / 2
  const high = Math.max(a, b)
  return high * (high / Math.abs(a - b)) * hours / 2
}

export function exchangeRows(samples: HistorySample[], hours: EnergyHours, span: Span, book: ComparisonBook, direction: Direction): ExchangeRow[] {
  // Both calendars must use precisely the same boundaries as the net-cost comparison.
  const cuts = compareTariffs([], hours, span, book)
  const ordered = samples.every((s, i) => Number.isFinite(s.time) && (!i || s.time > samples[i - 1].time))
  const intervals = ordered ? powerIntervals(samples, hours) : []
  let cursor = 0
  return cuts.map(({ start, end, current, alternative }) => {
    let covered = 0, purchased = 0, sent = 0
    while (cursor < intervals.length && intervals[cursor].end <= start) cursor++
    for (let k = cursor; k < intervals.length && intervals[k].start < end; k++) {
      const i = intervals[k]
      const left = Math.max(i.start, start), right = Math.min(i.end, end)
      const at = (time: number) => direction * (
        i.startPower * (i.end - time) + i.endPower * (time - i.start)
      ) / (i.end - i.start)
      const a = at(left), b = at(right)
      covered += right - left
      purchased += positiveArea(a, b, (right - left) / HOUR)
      sent += positiveArea(-a, -b, (right - left) / HOUR)
    }
    return { start, end, current, alternative, covered,
      purchased: covered ? purchased : null, sent: covered ? sent : null }
  })
}

export function sumExchange(rows: ExchangeRow[], sale: number | null) {
  let duration = 0, covered = 0, purchased = 0, sent = 0
  for (const r of rows) {
    duration += r.end - r.start
    covered += r.covered
    purchased += r.purchased ?? 0
    sent += r.sent ?? 0
  }
  // No reverse flow means zero revenue at any price. Missing energy is never zero.
  const revenue = !covered ? null : !sent ? 0 : sale !== null && Number.isFinite(sale) ? sent * sale : null
  function quote(side: Side) {
    let expense = 0, credited = 0
    for (const r of rows) {
      expense += (r.purchased ?? 0) * r[side].price
      credited += (r.sent ?? 0) * r[side].price
    }
    return {
      expense: covered ? expense : null,
      average: purchased ? expense / purchased : null,
      net: revenue === null ? null : expense - revenue,
      samePrice: covered ? expense - credited : null,
      difference: revenue === null ? null : credited - revenue,
      breakEven: sent ? expense / sent : null,
      equivalent: sent ? credited / sent : null,
    }
  }
  return {
    purchased: covered ? purchased : null, sent: covered ? sent : null, energy: covered ? purchased - sent : null,
    revenue, covered, coverage: duration ? covered / duration : 0,
    current: quote('current'), alternative: quote('alternative'),
  }
}

export function exchangeDays(rows: ExchangeRow[]) {
  const days = new Map<string, ExchangeRow[]>()
  for (const row of rows) {
    const date = siteDate(row.start)
    if (!days.has(date)) days.set(date, [])
    days.get(date)!.push(row)
  }
  return [...days].map(([date, items]) => ({ date, rows: items }))
}

export function exchangeCsv(rows: ExchangeRow[], sale: number | null, direction: Direction, source: string) {
  const stamp = (t: number) => siteDateTime(t, true) + '.' + String(t % 1000).padStart(3, '0')
  function amounts(items: ExchangeRow[]) {
    const s = sumExchange(items, sale)
    return [s.covered / 1000, s.coverage, s.purchased, s.sent, s.energy, s.revenue,
      ...sides.flatMap(side => {
        const q = s[side]
        return [q.expense, q.average, q.net, q.samePrice, q.difference, q.breakEven, q.equivalent]
      })]
  }
  const columns = ['有效秒', '覆盖比例', '购电 kWh', '送出 kWh', '净购电 kWh', '按送出量测算收益 元',
    ...['当前', '备选'].flatMap(name => ['购电费 元', '购电均价 元/kWh', '净费用 元', '同价净计 元', '净费用减同价净计 元',
      '抵平购电费的售电价 元/kWh', '等效同价售电价 元/kWh'].map(field => name + field))]
  return [
    ['购售电测算 · UTC+8', source, direction === 1 ? '正向购电' : '负向购电', '售电价 元/kWh', sale ?? '未填'],
    ['送出量仅按所选方向积分，未核实并网结算。缺测不外推，空白表示未计或不适用。'],
    ['日期', ...columns],
    ['全时段', ...amounts(rows)],
    ...exchangeDays(rows).map(day => [day.date, ...amounts(day.rows)]),
    [],
    ['开始', '截止', '当前规则', '当前档', '当前购电价 元/kWh', '备选规则', '备选档', '备选购电价 元/kWh', ...columns],
    ...rows.map(r => [stamp(r.start), stamp(r.end), ...sides.flatMap(side => [r[side].rule.name, r[side].kind, r[side].price]), ...amounts([r])]),
  ]
}
