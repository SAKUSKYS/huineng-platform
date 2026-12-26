import { HOUR, type Span } from './energy'
import { DAY, SITE_OFFSET } from './energyCalendar'
import { historyContinuityStep, historyLimit, normalizeQuerySamples, queryStep } from './dataQuery'
import type { AlarmEvent, HistorySample } from './useMonitoringFeed'
import type { AlarmDetails, OpsRecord, WorkDetails } from './useOperations'

const minute = 60_000
const linkWindow = 15 * minute
const alarmDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const alarmDay = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit' })
const alarmHour = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const alarmTime = (time: number) => alarmDate.format(time)
export const alarmTypeNames = { threshold: '越限', communication: '通信', state: '状态变位', other: '其他' } as const
export type AlarmType = keyof typeof alarmTypeNames
export type AlarmRange = { key: string; label: string; count: number }
export type AlarmBin = AlarmRange & Span
export type ReplaySize = 1 | 6

export function alarmType(event: AlarmEvent): AlarmType {
  const message = event.message
  if (/通信|断线|断流|离线|连接中断/.test(message)) return 'communication'
  if (/越限|高于|低于|上限|下限|超(?:过|出|限)/.test(message)) return 'threshold'
  if (/变位|分闸|合闸|跳闸/.test(message)) return 'state'
  return 'other'
}

export function alarmDuration(milliseconds: number | null) {
  if (milliseconds === null) return '—'
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor(seconds / 3600) % 24
  const minutes = Math.floor(seconds / 60) % 60
  if (days) return `${days} 天 ${hours} 小时`
  if (hours) return `${hours} 小时 ${minutes} 分`
  return `${minutes} 分 ${seconds % 60} 秒`
}

export function breakdown(events: readonly AlarmEvent[], identify: (event: AlarmEvent) => string, labels?: Record<string, string>): AlarmRange[] {
  const groups = new Map<string, number>()
  for (const event of events) {
    const key = identify(event)
    groups.set(key, (groups.get(key) ?? 0) + 1)
  }
  if (labels) return Object.entries(labels).map(([key, label]) => ({ key, label, count: groups.get(key) ?? 0 }))
  return [...groups].map(([key, count]) => ({ key, count, label: key }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'zh-CN'))
}

export function medianRestoration(events: readonly AlarmEvent[]) {
  const elapsed = events.flatMap(event => !event.closedManually && event.end !== null && event.end >= event.start ? [event.end - event.start] : []).sort((a, b) => a - b)
  if (!elapsed.length) return null
  const middle = Math.floor(elapsed.length / 2)
  return elapsed.length % 2 ? elapsed[middle] : (elapsed[middle - 1] + elapsed[middle]) / 2
}

export function alarmBins(events: readonly AlarmEvent[], lower: number | undefined, upper: number) {
  const from = lower ?? events.reduce((earliest, event) => Math.min(earliest, event.start), upper)
  if (from > upper || !events.length) return []
  const span = upper - from
  const step = [HOUR, 3 * HOUR, 6 * HOUR, DAY, 2 * DAY, 7 * DAY, 30 * DAY].find(size => size * 12 >= span) ?? Math.ceil(span / (DAY * 12)) * DAY
  const left = Math.floor((from + SITE_OFFSET) / step) * step - SITE_OFFSET
  const bins: AlarmBin[] = Array.from({ length: 1 + Math.floor((upper - left) / step) }, (_, index) => {
    const start = left + index * step
    return { start: Math.max(start, from), end: Math.min(start + step, upper + 1), count: 0,
      key: String(start), label: (step < DAY ? alarmHour : alarmDay).format(start) }
  })
  for (const event of events) {
    const bucket = bins[Math.floor((event.start - left) / step)]
    if (bucket && event.start >= bucket.start && event.start < bucket.end) bucket.count++
  }
  return bins
}

export function analyseAlarm(selected: AlarmEvent, events: readonly AlarmEvent[], latest: number) {
  const type = alarmType(selected)
  const repeated: AlarmEvent[] = []
  const nearby: AlarmEvent[] = []
  for (const event of events) {
    if (event.id === selected.id) continue
    if (Math.abs(event.start - selected.start) <= linkWindow) nearby.push(event)
    if (event.device === selected.device && event.pointId === selected.pointId && alarmType(event) === type &&
      (type !== 'other' || event.message === selected.message)) repeated.push(event)
  }
  nearby.sort((a, b) => a.start - b.start)
  repeated.sort((a, b) => b.start - a.start)
  const associatedDevices = breakdown(nearby.filter(event => event.device !== selected.device), event => event.device)
  const overlap = nearby.filter(event => event.start <= (selected.end ?? latest) && (event.end ?? latest) >= selected.start).length
  return { repeated, nearby, associatedDevices, overlap, duration: Math.max(0, (selected.end ?? latest) - selected.start) }
}

export function replayWindow(eventTime: number, hours: ReplaySize): Span {
  const half = hours * HOUR / 2
  return { start: eventTime - half, end: eventTime + half }
}

export function replayRequestEnd(window: Span, hours: ReplaySize, now: number) {
  const earliest = now - historyLimit + minute
  if (window.end <= earliest || window.start >= now) return undefined
  return Math.min(now, Math.max(window.end, earliest + hours * HOUR))
}

export function replaySamples(raw: unknown, range: Span, hours: ReplaySize, feed?: { stepMs?: number; transport?: string }) {
  const samples = normalizeQuerySamples(raw).filter(sample => sample.time >= range.start && sample.time <= range.end)
  const display: HistorySample[] = []
  // Push history preserves actual source times inside each time bucket. A
  // null from the station always splits the curve, including very short gaps.
  const step = historyContinuityStep(hours, feed)
  let previous: HistorySample | undefined
  for (const sample of samples) {
    if (previous?.value != null && sample.value != null && sample.time - previous.time > step) {
      display.push({ time: previous.time + step, value: null })
    }
    display.push(sample)
    previous = sample
  }
  return { samples, display, valid: samples.filter(sample => sample.value !== null).length,
    gaps: display.filter((sample, index) => sample.value === null && display[index - 1]?.value !== null).length }
}

export function readingsAround(samples: HistorySample[], eventTime: number, hours: ReplaySize) {
  const firstAfter = samples.findIndex(sample => sample.time >= eventTime)
  const before = firstAfter < 0 ? samples.at(-1) : samples[firstAfter - 1]
  const after = samples[firstAfter]
  const step = queryStep(hours)
  return [before, after].map(sample => sample && Math.abs(sample.time - eventTime) <= step ? sample : undefined)
}

export type TimelineItem = { time: number; type: string; label: string; text?: string; actor?: string }
const activityLabels: Record<OpsRecord['kind'], string> = { acknowledge: '已确认', note: '处置备注', create: '创建工单', assignment: '工单指派', status: '工单状态' }

export function alarmTimeline(event: AlarmEvent, details?: AlarmDetails, workOrder?: WorkDetails) {
  const timeline: TimelineItem[] = [{ time: event.start, type: 'start', label: '告警发生', text: event.message }]
  if (event.end !== null) {
    if (event.closedManually) timeline.push({ time: event.end, type: 'manual', label: '人工结束',
      text: details?.stationRule?.reason ?? undefined, actor: details?.stationRule?.closedBy ?? undefined })
    else timeline.push({ time: event.end, type: 'recovery', label: '告警恢复' })
  }
  for (const record of details?.records ?? []) timeline.push({ time: record.time, type: record.kind, label: activityLabels[record.kind] ?? '处置记录',
    actor: record.actor, text: record.kind === 'acknowledge' ? undefined : record.message })
  if (event.acknowledgedAt != null && !timeline.some(item => item.type === 'acknowledge')) {
    timeline.push({ time: event.acknowledgedAt, type: 'acknowledge', label: '已确认' })
  }
  if (workOrder) {
    const records = workOrder.records ?? []
    if (!records.some(record => record.kind === 'create')) timeline.push({ time: workOrder.createdAt, type: 'order-create', label: '创建工单', text: workOrder.title })
    for (const record of records) timeline.push({ time: record.time, type: `order-${record.kind}`,
      label: record.kind === 'note' ? '工单记录' : activityLabels[record.kind] ?? '工单记录', actor: record.actor, text: record.message })
  }
  return timeline.sort((a, b) => a.time - b.time)
}
