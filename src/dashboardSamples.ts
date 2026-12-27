import { shallowRef, watch, type Ref } from 'vue'
import type { Telemetry } from './model'
import { isLivePoint, pointDelivery, readingReason } from './readingEvidence'

export type DashboardSample = { time: number; value: number | null; gateway?: string }

type History = ReadonlyMap<string, readonly DashboardSample[]>

export function dashboardSnapshot(previous: History, snapshot: Telemetry, failed: boolean): History {
  const next = new Map<string, readonly DashboardSample[]>()
  for (const point of snapshot.points) {
    const channel = pointDelivery(point, snapshot.delivery)
    const gateway = point.gatewayId ?? channel?.gatewayId
    let samples = previous.get(point.id) ?? []
    const last = samples.at(-1)
    if (last && last.gateway !== gateway) samples = []
    const tail = samples.at(-1)
    const live = !readingReason(point, snapshot.delivery, failed) && isLivePoint(point)
    if (!live || !Number.isSafeInteger(point.time) || point.time <= 0 || point.time > 8.64e15) {
      // A gap breaks the path but never advances the device's sampling clock.
      if (tail && tail.value !== null) samples = [...samples.slice(-19), { time: tail.time, value: null, gateway }]
    } else if (!tail || point.time > tail.time) {
      const gap = tail && tail.value !== null && point.time - tail.time > Math.max(4500, (channel?.intervalMs ?? 0) * 3)
      if (gap) samples = [...samples, { time: tail.time, value: null, gateway }]
      samples = [...samples.slice(-19), { time: point.time, value: point.value, gateway }]
    }
    next.set(point.id, samples)
  }
  return next
}

export function useDashboardSamples(telemetry: Ref<Telemetry | undefined>, connectionError: Ref<boolean>) {
  const history = shallowRef<History>(new Map())
  watch([telemetry, connectionError], ([snapshot, failed]) => {
    history.value = snapshot ? dashboardSnapshot(history.value, snapshot, failed) : new Map()
  }, { immediate: true })
  return history
}

export function dashboardTrend(samples: readonly DashboardSample[] | undefined) {
  const observations = samples ?? []
  const values = observations.flatMap(sample => sample.value === null ? [] : [sample.value])
  if (!values.length) return { path: '', last: null, count: 0 }
  const high = Math.max(...values)
  const low = Math.min(...values)
  const start = observations[0]!.time
  const duration = observations.at(-1)!.time - start
  let path = ''
  let last: { x: number; y: number } | null = null
  for (const sample of observations) {
    if (sample.value === null) {
      last = null
      continue
    }
    const x = duration ? 2 + (sample.time - start) / duration * 156 : 2
    const y = high === low ? 14 : 24 - (sample.value - low) / (high - low) * 20
    path += `${last ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
    last = { x, y }
  }
  return { path, last, count: values.length }
}
