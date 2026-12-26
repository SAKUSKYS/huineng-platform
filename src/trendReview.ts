import type { BackfillRange, HistorySample } from './useMonitoringFeed'
import { HOUR, type Span, type Peak } from './energy'

export type TrendSeries = {
  id: string
  name: string
  color: string
  dash: string
  samples: HistorySample[]
  backfillRanges?: BackfillRange[]
  source?: string
}

export const trendRanges = [{ hours: 1, label: '1 小时' }, { hours: 6, label: '6 小时' },
  { hours: 24, label: '24 小时' }, { hours: 168, label: '7 天' }]

export function trendUrl(point: string, hours: number, end: number, dense = false) {
  return `/api/history?point=${encodeURIComponent(point)}&hours=${hours}` +
    (Number.isSafeInteger(end) && end > 0 && hours === 1 ? '&end=' + end : '') + (dense && hours === 168 ? '&resolution=5m' : '')
}

export function trendTime(t: number, full = false) {
  const iso = new Date(t + 8 * HOUR).toISOString()
  return full ? iso.slice(0, 23).replace('T', ' ') : iso.slice(5, 19).replace('T', ' ')
}

export function trendStats(samples: HistorySample[], reference?: Map<number, number | null>) {
  let peak: Peak | undefined, low: Peak | undefined, first: Peak | undefined, last: Peak | undefined
  let largestGap: Peak | undefined
  let sum = 0, count = 0, paired = 0
  for (const { time, value } of samples) {
    if (value == null || !Number.isFinite(value)) continue
    const sample = { time, value }
    if (!peak || value > peak.value) peak = sample
    if (!low || value < low.value) low = sample
    first ??= sample
    last = sample
    count++
    sum += value
    const base = reference?.get(time)
    if (base == null || !Number.isFinite(base)) continue
    paired++
    const difference = Math.abs(value - base)
    if (!largestGap || difference > largestGap.value) largestGap = { time, value: difference }
  }
  return {
    peak, low, count, total: samples.length, largestGap, paired,
    mean: count ? sum / count : null,
    change: first && last && count > 1 ? last.value - first.value : null,
    spread: peak && low && count > 1 ? peak.value - low.value : null,
  }
}

// Calendar boundaries use UTC+8. The right endpoint belongs to the following
// bucket except for the final visible sample, which is included exactly once.
export function trendBuckets(span: Span, step: number, samples: HistorySample[]) {
  const offset = 8 * HOUR
  const origin = Math.floor((span.start + offset) / step) * step - offset
  const buckets = []
  let index = 0
  for (let t = origin; t < span.end; t += step) {
    const start = Math.max(t, span.start)
    const end = Math.min(t + step, span.end)
    const i = index
    while (index < samples.length && (samples[index].time < end || (end === span.end && samples[index].time === end))) index++
    buckets.push({ start, end, ...trendStats(samples.slice(i, index)) })
  }
  return buckets
}

export function nearestIndex(times: number[], time: number) {
  let low = 0, high = times.length - 1
  while (low < high) {
    const mid = Math.floor((high + low) / 2)
    if (times[mid] < time) low = mid + 1
    else high = mid
  }
  return low && Math.abs(times[low - 1] - time) < Math.abs(times[low] - time) ? low - 1 : low
}
