import { DAY, siteDate, siteDayStart } from './energyCalendar'

export type QualityPoint = {
  point: string; count: number; backfillCount: number; minutes: string; stale: boolean
}
export type QualityChannel = {
  intervals?: SamplingIntervals | null
  gatewayId: string; source: 'simulation' | 'ingest'; observedFrom: number | null
  lastReceivedAt: number | null; connected: boolean; points: QualityPoint[]
}
export type QualityReport = { start: number; end: number; generatedAt: number; channels: QualityChannel[] }
export type MinuteSummary = { total: number; missing: number; replayed: number; longest: number }
export const MINUTE = 60_000
export const hours = Array.from({ length: 24 }, (_, i) => i)
export const pad = (n: number) => String(n).padStart(2, '0')
export const clock = (minute: number) => pad(Math.floor(minute / 60)) + ':' + pad(minute % 60)

export type SamplingPair = [number,number]
export type SamplingInfo = { count:number; latest:SamplingPair[]; longest:SamplingPair }
export type SamplingIntervals = {
  thresholdMs:number; byPoint:Record<string,SamplingInfo>; incomplete:string[]
}

function validateIntervals(intervals: SamplingIntervals | null | undefined, points:QualityPoint[],
  start:number, end:number, now:number) {
  if (intervals == null) return true
  const {thresholdMs, byPoint, incomplete}=intervals
  if (!Number.isSafeInteger(thresholdMs) || thresholdMs<=0 || !byPoint || typeof byPoint!=='object' ||
      Array.isArray(byPoint) || !Array.isArray(incomplete)) return false
  const ids=new Map(points.map(p=>[p.point,p]))
  for (const id of incomplete) if (!ids.delete(id)) return false
  return Object.entries(byPoint).every(([id,item])=>{
    const p=ids.get(id)
    if (!p || !item || !Number.isSafeInteger(item.count) || item.count<1 || item.count>p.count ||
        !Array.isArray(item.latest) || item.latest.length!==Math.min(8,item.count)) return false
    const valid=(pair:SamplingPair)=>Array.isArray(pair) && pair.length===2 && pair.every(Number.isSafeInteger) &&
      pair[0]>=now-7*86400000 && pair[1]>=start && pair[1]<end && pair[1]-pair[0]>=thresholdMs
    const peak=item.longest
    if (!valid(peak)) return false
    return item.latest.every((pair,i)=>valid(pair) && pair[1]-pair[0]<=peak[1]-peak[0] &&
      (!i || pair[1]<=item.latest[i-1][0])) &&
      (item.latest.some(pair=>pair[0]===peak[0] && pair[1]===peak[1]) ||
        (item.count>8 && peak[1]<=item.latest[item.latest.length-1][0]))
  })
}

export function intervalLength(pair:SamplingPair) {
  const ms = pair[1] - pair[0]
  if (ms < MINUTE) return ms / 1000 + ' 秒'
  const s = Math.floor(ms/1000)
  if (s >= 86400) return Math.floor(s/86400) + ' 天 ' + Math.floor(s/3600) % 24 + ' 小时'
  if (s >= 3600) return Math.floor(s/3600) + ' 小时 ' + Math.floor(s/60) % 60 + ' 分'
  return Math.floor(s/60) + ' 分 ' + s % 60 + ' 秒'
}

export function shownIntervals(info?: SamplingInfo) {
  if (!info) return []
  return [info.longest,...info.latest.filter(pair => pair[1] !== info.longest[1])]
}

export function isQualityReport(report: QualityReport, requested: string) {
  if (!report || !Number.isSafeInteger(report.generatedAt) || report.generatedAt < 0 ||
      report.generatedAt > 8.64e15 - DAY || !Array.isArray(report.channels)) return false
  const today = siteDate(report.generatedAt)
  const start = siteDayStart(requested || today)
  if (start === null || report.start !== start || start > report.generatedAt ||
      siteDayStart(today)! - start > 30 * DAY ||
      report.end !== Math.min(start + DAY, report.generatedAt - report.generatedAt % MINUTE)) return false
  const gateways = new Set<string>()
  const points = new Set<string>()
  return report.channels.every(c => {
    if (!c || !c.gatewayId || typeof c.gatewayId !== 'string' || gateways.has(c.gatewayId) ||
        !['simulation', 'ingest'].includes(c.source) || typeof c.connected !== 'boolean' ||
        (c.lastReceivedAt !== null && (!Number.isSafeInteger(c.lastReceivedAt) || c.lastReceivedAt < 0 || c.lastReceivedAt > 8.64e15 - DAY)) ||
        !Array.isArray(c.points)) return false
    gateways.add(c.gatewayId)
    const from = c.observedFrom ?? report.end
    if (!Number.isSafeInteger(from) || from % MINUTE || from < start || from > report.end ||
        c.observedFrom === undefined) return false
    return c.points.every(p => {
      if (!p || typeof p.point !== 'string' || !p.point || points.has(p.point) ||
          typeof p.minutes !== 'string' || p.minutes.length !== (report.end - from) / MINUTE ||
          /[^012]/.test(p.minutes) || typeof p.stale !== 'boolean' ||
          !Number.isSafeInteger(p.count) || !Number.isSafeInteger(p.backfillCount) ||
          p.backfillCount < 0 || p.count < p.backfillCount) return false
      points.add(p.point)
      const observed = summarize(p.minutes)
      return (observed.total !== observed.missing ? p.count >= observed.total - observed.missing : p.count === 0)
        && (observed.replayed ? p.backfillCount >= observed.replayed : p.backfillCount === 0)
        && p.count - p.backfillCount >= observed.total - observed.missing - observed.replayed
    }) && validateIntervals(c.intervals,c.points,start,report.end,report.generatedAt)
  })
}

// Gaps can cross hourly boundaries. Count only closed minutes within the
// observation window. Dashes are outside the window, never zero samples.
export function summarize(minutes: string): MinuteSummary {
  let total = 0, missing = 0, replayed = 0, longest = 0, run = 0
  for (const m of minutes) {
    if (m !== '-') total++
    if (m === '2') replayed++
    if (m === '0') {
      missing++
      longest = Math.max(longest, ++run)
    } else run = 0
  }
  return { total, missing, replayed, longest }
}

export function percentage(s: Pick<MinuteSummary, 'total' | 'missing'>) {
  if (!s.total) return '—'
  if (!s.missing) return '100%'
  if (s.total === s.missing) return '0%'
  const ratio = 100 * (s.total - s.missing) / s.total
  if (ratio >= 99.95) return '>99.9%'
  if (ratio < 0.05) return '<0.1%'
  return ratio.toFixed(1) + '%'
}

export function minuteMap(start: number, channel: QualityChannel, point: QualityPoint) {
  const offset = channel.observedFrom == null ? 0 : (channel.observedFrom - start) / MINUTE
  return ('-'.repeat(offset) + point.minutes).padEnd(1440, '-')
}

export function hourState(s: MinuteSummary) {
  if (!s.total) return 'outside'
  if (s.missing === s.total) return 'missing'
  if (s.missing) return 'partial'
  return 'covered'
}

export function hourDescription(hour: number, s: MinuteSummary) {
  return clock(hour * 60) + '–' + clock((hour+1) * 60) + (s.total
    ? ' · 有样本 ' + (s.total - s.missing) + '/' + s.total + ' 分钟' +
      (s.missing ? ' · 无样本 ' + s.missing + ' 分钟' : '') +
      (s.replayed ? ' · 含补传 ' + s.replayed + ' 分钟' : '')
    : ' · 未统计')
}

export function channelMissing(channel: QualityChannel) {
  if (!channel.points.length) return ''
  const all = new Uint8Array(channel.points[0].minutes.length).fill(1)
  for (const p of channel.points) {
    for (let i = 0; i < p.minutes.length; i++) if (p.minutes[i] !== '0') all[i] = 0
  }
  return all.join('')
}

export type ExceptionRun = { start: number; end: number; kind: '网关下全部测点无样本' | '部分测点无样本' | '含补传' }
export function exceptionRuns(point: QualityPoint, offset: number, channelGaps: string) {
  const runs: ExceptionRun[] = []
  for (let i = 0; i < point.minutes.length; i++) {
    const state = point.minutes[i]
    if (state === '1') continue
    const kind = state === '2' ? '含补传' : channelGaps[i] === '1' ? '网关下全部测点无样本' : '部分测点无样本'
    const last = runs.at(-1)
    if (last?.kind === kind && last.end === offset + i) last.end++
    else runs.push({ start: offset + i, end: offset + i + 1, kind })
  }
  return runs
}
