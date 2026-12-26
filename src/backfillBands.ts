import type { BackfillRange, HistorySample } from './useMonitoringFeed'
import type { Span } from './energy'

// Draw the original intervals even when the query step skipped every recovered
// sample. Only extend the paint, never the timestamps or per-reading labels.
export function backfillBands(series: { samples: HistorySample[]; backfillRanges?: BackfillRange[] }[],
  window: Span, left: number, right: number) {
  const scale = (right - left) / Math.max(1, window.end - window.start)
  if (scale <= 0) return []
  const spans: Span[] = []
  for (const line of series) {
    if (line.backfillRanges?.length) spans.push(...line.backfillRanges)
    else for (const sample of line.samples) {
      if (sample.backfilled) spans.push({ start: sample.time, end: sample.time })
    }
  }
  const bands: { x: number; width: number }[] = []
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    if (span.start > window.end || span.end < window.start || span.end < span.start) continue
    const start = Math.max(span.start, window.start)
    const end = Math.min(span.end, window.end)
    const width = Math.min(right - left, Math.max(5, (end - start) * scale))
    const center = left + ((start + end) / 2 - window.start) * scale
    const x = Math.max(left, Math.min(right - width, center - width / 2))
    const last = bands.at(-1)
    if (last && last.x + last.width >= x) last.width = Math.max(last.width, x + width - last.x)
    else bands.push({ x, width })
  }
  return bands
}
