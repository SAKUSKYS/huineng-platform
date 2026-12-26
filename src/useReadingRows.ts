import { computed } from 'vue'
import type { Delivery, Point, StaleReason } from './model'
import { isLivePoint, lastReading, readingReason, sourceLabel } from './readingEvidence'

// Apply link state before the views group, inspect, compare or export their readings.
export function useReadingRows(props: {
  points: Point[]; delivery?: Delivery; telemetryError: boolean; source?: string
}) {
  const origin = computed(() => sourceLabel(props.delivery, props.source))
  const rows = computed(() => props.points.map((p): Point => {
    const reason = readingReason(p, props.delivery, props.telemetryError)
    if (!reason && isLivePoint(p)) return p
    return { ...p, quality: 'stale', value: null, staleReason: reason ?? 'unknown', lastValid: lastReading(p) }
  }))
  return { origin, rows }
}

export function reasonCounts(points: readonly Point[]) {
  const counts = new Map<StaleReason, number>()
  for (const p of points) {
    if (p.quality !== 'stale' || !p.staleReason) continue
    counts.set(p.staleReason, (counts.get(p.staleReason) ?? 0) + 1)
  }
  return counts
}
