import { calculateEnergy, coverageText, HOUR, powerIntervals, type PowerCircuit, type Span } from './energy'
import { DAY } from './energyCalendar'
import { historyLimit, queryLocalTime, parseQueryTime, queryStatistics, queryStep, queryTime, type QueryHours } from './dataQuery'
import type { HistorySample } from './useMonitoringFeed'

export const reportFields = [
  { id: 'energy', name: '估算用电量（kWh）' }, { id: 'peak', name: '采样峰值（kW）' }, { id: 'peakTime', name: '峰值时刻' },
  { id: 'minimum', name: '采样最低值（kW）' }, { id: 'minimumTime', name: '最低值时刻' }, { id: 'average', name: '有效时段平均负荷（kW）' },
  { id: 'coverage', name: '有效覆盖' }, { id: 'count', name: '有效样本数' }, { id: 'missing', name: '缺测样本数' },
] as const
export const reportGranularities = [{ id: 'window', name: '整段汇总' }, { id: 'hour', name: '逐小时' }, { id: 'day', name: '逐日' },
  { id: 'shift', name: '每 8 小时班次' }] as const
export const maxReportCircuits = 12
export type CustomField = typeof reportFields[number]['id']
export type ReportGranularity = typeof reportGranularities[number]['id']
export type CustomReportConfig = { circuits: string[]; fields: CustomField[]; granularity: ReportGranularity; from: string; to: string }
export type ReportTemplate = { id: string; name: string; enabled: boolean; config: CustomReportConfig }
export type CustomFeed = { samples: HistorySample[]; hours: QueryHours; step: number; source: string }
export type CustomRow = Span & { circuit: PowerCircuit; source: string; state: '可用' | '部分覆盖' | '缺测' | '读取失败'; cells: Record<CustomField, string | number | null> }

const ranges: QueryHours[] = [1, 6, 24, 168]
const minute = 60_000
const fromSite = (time: number) => queryLocalTime(time)

export function defaultCustomConfig(point: string, now: number, hours = 6): CustomReportConfig {
  const rounded = Math.floor(now / minute) * minute
  return { circuits: point ? [point] : [], fields: ['energy', 'peak', 'peakTime', 'average', 'coverage'], granularity: 'window',
    from: fromSite(rounded - hours * HOUR), to: fromSite(rounded) }
}

export function customReportSpan(config: CustomReportConfig): Span | undefined {
  const start = parseQueryTime(config.from)
  const end = parseQueryTime(config.to)
  return start !== null && end !== null && end > start ? { start, end } : undefined
}

export function historicRequest(window: Span, now: number) {
  const duration = window.end - window.start
  if (duration <= 0 || duration > historyLimit || window.start < now - historyLimit - minute || window.end > now) return
  const hours = ranges.find(range => duration <= range * HOUR) ?? 168
  if (hours === 168 || window.end > now - 1000) return { hours, end: undefined }
  const end = Math.min(now - 1000, Math.max(window.end, now - historyLimit + hours * HOUR + minute))
  return { hours, end }
}

export function reportIntervals(window: Span, granularity: ReportGranularity): Span[] {
  if (granularity === 'window') return [window]
  const siteOffset = 8 * HOUR
  const duration = granularity === 'day' ? DAY : granularity === 'shift' ? 8 * HOUR : HOUR
  const intervals: Span[] = []
  for (let start = window.start; start < window.end;) {
    const next = (Math.floor((start + siteOffset) / duration) + 1) * duration - siteOffset
    const end = Math.min(next, window.end)
    intervals.push({ start, end })
    start = end
  }
  return intervals
}

function withBreaks(samples: HistorySample[], step: number) {
  const result: HistorySample[] = []
  for (const sample of samples) {
    const previous = result.at(-1)
    if (previous?.value != null && sample.value != null && sample.time - previous.time > step) {
      result.push({ time: previous.time + step, value: null })
    }
    result.push(sample)
  }
  return result
}

const emptyFields = (): CustomRow['cells'] => ({ energy: null, peak: null, peakTime: null, minimum: null, minimumTime: null, average: null, coverage: null, count: null, missing: null })
export function buildCustomRows(circuits: PowerCircuit[], feeds: ReadonlyMap<string, CustomFeed>, window: Span, granularity: ReportGranularity): CustomRow[] {
  const buckets = reportIntervals(window, granularity)
  return circuits.flatMap(circuit => {
    const feed = feeds.get(circuit.id)
    if (!feed) return buckets.map(span => ({ ...span, circuit, source: '', state: '读取失败' as const, cells: emptyFields() }))
    const step = feed.step || queryStep(feed.hours)
    const intervals = powerIntervals(withBreaks(feed.samples, step), feed.hours === 168 ? 168 : 24)
    const source = feed.source === 'simulation' ? '网关历史' : feed.source ? '站点历史' : '来源未标注'
    return buckets.map((span): CustomRow => {
      const stats = queryStatistics(feed.samples, span, step)
      const usage = calculateEnergy(intervals, span, feed.samples, false)
      const state = usage.coverage >= .999 ? '可用' : stats.valid || usage.coverage ? '部分覆盖' : '缺测'
      return { ...span, circuit, source, state, cells: { energy: usage.energy, average: usage.average, peak: stats.max?.value ?? null,
        peakTime: stats.max ? queryTime(stats.max.time) : null, minimum: stats.min?.value ?? null, minimumTime: stats.min ? queryTime(stats.min.time) : null,
        coverage: stats.valid || stats.missing || usage.coverage ? coverageText(usage.coverage) : null, count: stats.valid, missing: stats.missing } }
    })
  })
}

export function decodeReportTemplates(value: unknown): ReportTemplate[] {
  if (!Array.isArray(value)) return []
  const rows: ReportTemplate[] = []
  const ids = new Set<string>()
  for (const row of value) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || ids.has(row.id) || typeof row.name !== 'string' ||
      !row.name.trim() || row.name.length > 40 || typeof row.enabled !== 'boolean') continue
    const config = row.config as Partial<CustomReportConfig> | undefined
    if (!config || !Array.isArray(config.circuits) || !Array.isArray(config.fields) || typeof config.from !== 'string' || typeof config.to !== 'string' ||
      !reportGranularities.some(item => item.id === config.granularity)) continue
    const fields = reportFields.filter(item => config.fields?.includes(item.id)).map(item => item.id)
    const circuits = [...new Set(config.circuits.filter(id => typeof id === 'string' && /^\w[\w.-]{0,64}$/.test(id)))].slice(0, maxReportCircuits)
    const clean = { circuits, fields, granularity: config.granularity!, from: config.from, to: config.to }
    const span = customReportSpan(clean)
    if (!span || span.end - span.start > historyLimit) continue
    ids.add(row.id)
    rows.push({ id: row.id, name: row.name.trim(), enabled: row.enabled, config: clean })
  }
  return rows.slice(0, 30)
}

export function restoreReportConfig(template: ReportTemplate, pointIds: readonly string[], now: number) {
  const original = { ...template.config, circuits: template.config.circuits.filter(id => pointIds.includes(id)), fields: [...template.config.fields] }
  const window = customReportSpan(original)
  if (window && historicRequest(window, now)) return { config: original, moved: false }
  const length = window ? (window.end - window.start) / HOUR : 6
  const latest = defaultCustomConfig('', now, length)
  return { config: { ...original, from: latest.from, to: latest.to }, moved: true }
}
