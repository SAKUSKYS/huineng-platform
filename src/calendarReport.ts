import { historyLimit, normalizeQuerySamples, queryStatistics, samplesIn } from './dataQuery'
import { HOUR, type Span } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import type { HistorySample } from './useMonitoringFeed'

export const calendarStep = 300_000
export type CalendarPeriod = 'day' | 'month'
export const calendarValues = {
  last: '期末值', max: '最大值', min: '最小值', average: '平均值', difference: '差值',
} as const
export type CalendarValue = keyof typeof calendarValues
export const valueNotes: Record<CalendarValue, string> = {
  last: '期末值取末 5 分钟内最后一个有效样本。进行中时段截至查询时刻。',
  max: '最大值取时段内有效样本的最大读数。并列时列出首次出现时间。',
  min: '最小值取时段内有效样本的最小读数。并列时列出首次出现时间。',
  average: '平均值为时段内有效样本的算术平均值，按样本数量计算。',
  difference: '差值为末 5 分钟的末次有效读数减首 5 分钟的首次有效读数。两端须有不同样本，进行中时段截至查询时刻。',
}
export type CalendarFeed = { now: number; samples: HistorySample[]; source: string }

export function calendarFeed(data: unknown, point: string, unit: string, now: number): CalendarFeed {
  const feed = data as { point?: string; unit?: string; stepMs?: number; samples?: unknown; source?: string }
  if (!feed || feed.point !== point || feed.unit !== unit || feed.stepMs !== calendarStep || !Array.isArray(feed.samples)) {
    throw Error('历史返回内容与当前测点不匹配')
  }
  const rows = normalizeQuerySamples(feed.samples)
  // Both history providers include start/end timestamps, even without readings.
  const end = rows.at(-1)?.time
  if (end !== undefined && end - rows[0].time === historyLimit && end <= now) now = end
  return {
    now, samples: rows.filter(r => r.time >= now - historyLimit && r.time <= now),
    source: feed.source === 'ingest' ? '设备上报历史' : feed.source === 'simulation' ? '仿真历史' : '站点历史',
  }
}

function summarize(feed: CalendarFeed, period: Span, metric: CalendarValue) {
  const { samples, now } = feed
  const start = Math.max(period.start, now - historyLimit)
  const end = Math.min(period.end, now)
  const future = period.start >= now
  const ongoing = !future && period.end > now
  const clipped = start > period.start
  const range = start < end ? { start, end } : null
  const stats = range && queryStatistics(samples, range, calendarStep)
  const valid = range ? samplesIn(samples, range).filter((r): r is { time: number; value: number } => r.value !== null) : []
  const first = valid[0]
  const last = valid.at(-1)
  const opening = first && first.time < period.start + calendarStep ? first : undefined
  const closing = last && last.time >= end - calendarStep ? last : undefined
  const reading = metric === 'max' ? stats?.max : metric === 'min' ? stats?.min : metric === 'last' ? closing : undefined
  let value = reading?.value ?? null
  if (metric === 'average') value = stats?.average ?? null
  if (metric === 'difference' && !clipped && opening && closing && opening.time < closing.time) value = closing.value - opening.value
  if (!Number.isFinite(value)) value = null
  const coverage = stats?.coverage ?? null
  const status = !range ? (future ? '未来时段' : '超出 7 天') : [
    clipped && '部分超期', ongoing && '进行中',
    !valid.length ? '缺测' : value === null ? (metric === 'last' ? '期末缺测' : '端点不足')
      : coverage !== 1 ? '部分覆盖' : !clipped && !ongoing && '完整',
  ].filter(Boolean).join(' · ')
  return {
    ...period, range, value, status, coverage, count: range ? valid.length : null,
    first: first?.time, last: last?.time, at: reading?.time,
    min: stats?.min?.value ?? null, max: stats?.max?.value ?? null,
  }
}

export type CalendarRow = ReturnType<typeof summarize>

export function calendarReport(feed: CalendarFeed, mode: CalendarPeriod, date: string, metric: CalendarValue) {
  const start = siteDayStart(mode === 'month' ? date + '-01' : date)
  if (start === null) return
  const step = mode === 'month' ? DAY : HOUR
  // Months always end after day 28. Compare the local date, not the browser zone.
  const rows: (CalendarRow & { label: string })[] = []
  const hour = (index: number) => String(index).padStart(2, '0') + ':00'
  for (let i = 0; i < (mode === 'month' ? 31 : 24); i++) {
    const at = start + i * step
    if (mode === 'month' && siteDate(at).slice(0, 7) !== date) break
    const label = mode === 'month' ? siteDate(at) : hour(i) + ' – ' + hour(i + 1)
    rows.push({ ...summarize(feed, { start: at, end: at + step }, metric), label })
  }
  return { rows, total: summarize(feed, { start, end: start + rows.length * step }, metric) }
}
