import { HOUR, type Span } from './energy'
import { DAY, SITE_OFFSET, siteDayStart } from './energyCalendar'
import type { HistorySample } from './useMonitoringFeed'

const ranges = [1, 6, 24, 168] as const
export type QueryHours = (typeof ranges)[number]
const interval: Record<QueryHours, number> = { 1: 10_000, 6: 60_000, 24: 240_000, 168: 1_440_000 }
export const historyLimit = 7 * DAY
export const queryStep = (hours: QueryHours) => interval[hours]

// A push response retains source timestamps from both ends of each bucket. Two
// consecutive nonempty buckets can therefore be almost two intervals apart.
// The service explicitly emits a null for each empty bucket and outage edge.
export function historyContinuityStep(hours: QueryHours, feed?: { stepMs?: number; transport?: string }) {
  const step = feed?.stepMs && feed.stepMs > 0 ? feed.stepMs : queryStep(hours)
  return feed?.transport === 'push' ? step*2 : step
}
export type QueryStats = { valid: number; missing: number; average: number | null; min: HistorySample | undefined; max: HistorySample | undefined; coverage: number }

const beijingLabel = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
export const queryTime = (time: number) => beijingLabel.format(time)

export function queryLocalTime(time: number) {
  return new Date(time + SITE_OFFSET).toISOString().slice(0, 16)
}

export function parseQueryTime(text: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return null
  const time = Date.parse(text + ':00+08:00')
  return Number.isFinite(time) && queryLocalTime(time) === text ? time : null
}

export function referenceWindow(window: Span, year = false): Span {
  const duration = window.end - window.start
  if (!year) return { start: window.start - duration, end: window.start }
  const local = new Date(window.start + SITE_OFFSET)
  const month = local.getUTCMonth()
  const day = local.getUTCDate()
  local.setUTCDate(1)
  local.setUTCFullYear(local.getUTCFullYear() - 1)
  const daysInMonth = new Date(Date.UTC(local.getUTCFullYear(), month + 1, 0)).getUTCDate()
  local.setUTCDate(Math.min(day, daysInMonth))
  const start = local.getTime() - SITE_OFFSET
  return { start, end: start + duration }
}

export function queryHours(window: Span, now: number, comparison = false): QueryHours {
  const previous = referenceWindow(window)
  const oldest = comparison && now - previous.start <= historyLimit ? previous.start : window.start
  return ranges.find(range => now - oldest <= range * HOUR + 60_000) ?? 168
}

export function normalizeQuerySamples(rows: unknown): HistorySample[] {
  if (!Array.isArray(rows)) return []
  const sorted = new Map<number, HistorySample>()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !Number.isSafeInteger(row.time) || Math.abs(row.time) >= 8.64e15) continue
    const sample: HistorySample = { time: row.time, value: typeof row.value === 'number' && Number.isFinite(row.value) ? row.value : null }
    if (row.backfilled === true) {
      sample.backfilled = true
      if (Number.isSafeInteger(row.receivedAt) && Math.abs(row.receivedAt) < 8.64e15) sample.receivedAt = row.receivedAt
    }
    sorted.set(row.time, sample)
  }
  return [...sorted.values()].sort((a, b) => a.time - b.time)
}

export function samplesIn(samples: HistorySample[], window: Span) {
  return samples.filter(row => row.time >= window.start && row.time < window.end)
}

export function queryStatistics(samples: HistorySample[], window: Span, step: number): QueryStats {
  const rows = samplesIn(samples, window)
  let total = 0
  let valid = 0
  let duration = 0
  let min: HistorySample | undefined
  let max: HistorySample | undefined
  for (const row of rows) {
    if (row.value == null) continue
    if (min?.value == null || row.value < min.value) min = row
    if (max?.value == null || row.value > max.value) max = row
    total += row.value
    valid++
  }
  for (let index = 1; index < samples.length; index++) {
    const before = samples[index - 1]!
    const after = samples[index]!
    if (after.time <= window.start) continue
    if (before.time >= window.end) break
    if (before.value === null || after.value === null || after.time - before.time > step) continue
    duration += Math.min(window.end, after.time) - Math.max(window.start, before.time)
  }
  return { valid, missing: rows.length - valid, average: valid ? total / valid : null, min, max,
    coverage: duration / Math.max(window.end - window.start, 1) }
}

export function queryBuckets(samples: HistorySample[], window: Span, step: number, byDay: boolean) {
  const bucketSize = byDay ? DAY : HOUR
  const result: (Span & QueryStats)[] = []
  for (let start = window.start; start < window.end;) {
    const hourBoundary = Math.floor(start / HOUR) * HOUR
    const dayBoundary = siteDayStart(queryLocalTime(start).slice(0, 10))
    const end = Math.min((byDay ? dayBoundary ?? hourBoundary : hourBoundary) + bucketSize, window.end)
    result.push({ start, end, ...queryStatistics(samples, { start, end }, step) })
    start = end
  }
  return result
}

export function switchChanges(samples: HistorySample[], window: Span, step: number) {
  const events: { time: number; before: number; after: number }[] = []
  let previous = samples[0]
  for (const row of samples.slice(1)) {
    if (row.time >= window.end) break
    if (previous && row.time >= window.start && row.time - previous.time <= step && binary(previous.value) && binary(row.value) && row.value !== previous.value) {
      events.push({ time: row.time, before: previous.value, after: row.value })
    }
    previous = row
  }
  return events
}

function binary(value: number | null): value is 0 | 1 { return value === 0 || value === 1 }

export type ValueBand = { name: string; low: number | ''; high: number | '' }
export type RangePreset = { id: string; name: string; bands: ValueBand[] }

export function rangeIssue(preset: RangePreset, others: RangePreset[] = []) {
  if (typeof preset.name !== 'string' || !preset.name.trim() || preset.name.length > 40) return '请填写区间方案名称，最多 40 字。'
  if (others.some(item => item.id !== preset.id && item.name.trim() === preset.name.trim())) return '已有同名方案，请换一个名称。'
  if (!Array.isArray(preset.bands) || !preset.bands.length || preset.bands.length > 24) return '每套方案可设置 1 至 24 个区间。'
  const names = new Set(['区间外', '缺测'])
  for (const [index, band] of preset.bands.entries()) {
    const prefix = '第 ' + (index + 1) + ' 行'
    if (!band || typeof band.name !== 'string' || !band.name.trim() || band.name.length > 24) return prefix + '请填写区间名称，最多 24 字。'
    if (names.has(band.name.trim())) return prefix + '名称重复或与“区间外”“缺测”重名。'
    names.add(band.name.trim())
    if ((band.low === '' ? index > 0 : !Number.isFinite(band.low)) ||
        (band.high === '' ? index < preset.bands.length - 1 : !Number.isFinite(band.high))) return prefix + '仅首行下界和末行上界可留空。'
    if (band.low !== '' && band.high !== '' && band.low >= band.high) return prefix + '上界必须大于下界。'
    if (index && Number(band.low) < Number(preset.bands[index - 1].high)) return prefix + '区间重叠或顺序不正确，请按下界递增排列。'
  }
  return ''
}

export function defaultRanges(unit: string, stats: QueryStats): RangePreset {
  const low = stats.min?.value, high = stats.max?.value
  const temperature = unit === '℃'
  const cuts = temperature ? [0, 20, 30, 40] : low != null && high != null && high > low
    ? [...new Set([.25,.5,.75].map(f => Number((low * (1 - f) + high * f).toPrecision(6)))
      .filter(n => n > low && n < high))] : []
  return { id: 'default', name: temperature ? '温度分段' : cuts.length ? '按样本范围分段' : '全范围',
    bands: Array.from({ length: cuts.length + 1 }, (_, i) => ({
      name: cuts.length ? '区间 ' + (i + 1) : '全部有效值', low: cuts[i - 1] ?? '', high: cuts[i] ?? '',
    })) }
}

export function rangeLabel(band: ValueBand) {
  if (band.low === '') return band.high === '' ? '全部' : '低于 ' + band.high
  return band.high === '' ? '不低于 ' + band.low : '[' + band.low + ', ' + band.high + ')'
}

// Input is the same ordered, de-duplicated history used by queryStatistics.
// An interval belongs to its starting value only when both samples are valid and adjacent.
export function rangeDistribution(samples: HistorySample[], window: Span, step: number, bands: ValueBand[]) {
  const output = [...bands.map(b => ({ name: b.name, range: rangeLabel(b) })),
    { name: '区间外', range: '未落入任一区间' }, { name: '缺测', range: '无效样本或未覆盖' }]
    .map(row => ({ ...row, count: 0, duration: 0, total: 0, min: null as number | null, max: null as number | null }))
  const missing = output.at(-1)!
  const elapsed = window.end - window.start
  let valid = 0, covered = 0
  for (const [index, sample] of samples.entries()) {
    const { time, value } = sample
    if (time >= window.end) break
    if (value === null || !Number.isFinite(value)) {
      if (time >= window.start) missing.count++
      continue
    }
    const position = bands.findIndex(b => (b.low === '' || value >= b.low) && (b.high === '' || value < b.high))
    const row = output[position < 0 ? bands.length : position]
    if (time >= window.start) {
      row.count++
      valid++
      row.total += value
      row.min = Math.min(row.min ?? value, value)
      row.max = Math.max(row.max ?? value, value)
    }
    const next = samples[index + 1]
    if (!next || next.value == null || !Number.isFinite(next.value) || next.time - time > step || !(step > 0)) continue
    const duration = Math.max(0, Math.min(window.end, next.time) - Math.max(window.start, time))
    covered += duration
    row.duration += duration
  }
  missing.duration = Math.max(0, elapsed - covered)
  return output.map(row => ({ ...row, average: row.count && row !== missing ? row.total / row.count : null,
    sampleShare: valid && row !== missing ? row.count / valid : null,
    timeShare: elapsed > 0 ? row.duration / elapsed : null }))
}
