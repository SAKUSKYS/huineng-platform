import { shallowRef, watch, type Ref } from 'vue'
import type { Telemetry } from './model'

export type DashboardSample = { time: number; value: number | null }

export function useDashboardSamples(telemetry: Ref<Telemetry | undefined>, connectionError: Ref<boolean>) {
  const history = shallowRef<ReadonlyMap<string, readonly DashboardSample[]>>(new Map())
  watch(telemetry, snapshot => {
    if (!snapshot) return
    const time = connectionError.value ? Date.now() : snapshot.timestamp
    const points = new Map(snapshot.points.map(point => [point.id, point]))
    const next = new Map(history.value)
    for (const id of new Set([...next.keys(), ...points.keys()])) {
      const samples = next.get(id) ?? []
      if ((samples.at(-1)?.time ?? 0) >= time) continue
      const point = points.get(id)
      const value = !connectionError.value && point?.quality !== 'stale' && typeof point?.value === 'number' && Number.isFinite(point.value)
        ? point.value : null
      next.set(id, [...samples.slice(-19), { time, value }])
    }
    history.value = next
  })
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
  let previousTime = start
  for (const sample of observations) {
    if (sample.time - previousTime > 4500) last = null
    previousTime = sample.time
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
