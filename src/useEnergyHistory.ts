import { onBeforeUnmount, shallowRef, unref, watch, type MaybeRef, type Ref } from 'vue'
import { HOUR, type EnergyHours, type PowerCircuit, type Span } from './energy'
import type { HistoryFeed } from './useMonitoringFeed'
import { apiFetch } from './session'

export type EnergySnapshot = { reads: Map<string, HistoryFeed>; window: Span; updatedAt: number }

export function useEnergyHistory(circuits: Ref<PowerCircuit[]>, hours: Ref<EnergyHours>, resolution?: MaybeRef<'5m'|undefined>) {
  const snapshot = shallowRef<EnergySnapshot>()
  const pending = shallowRef(false)
  const failures = shallowRef<string[]>([])
  const stale = shallowRef(false)
  let request: AbortController | undefined

  async function refresh() {
    if (!circuits.value.length || request) return
    const controller = new AbortController()
    const period = hours.value
    const step = unref(resolution)
    const requested = circuits.value
    request = controller
    pending.value = true
    try {
      const results = await Promise.allSettled(requested.map(async ({ id }) => {
        const params = new URLSearchParams({ point: id, hours: String(period) })
        if (step) params.set('resolution', step)
        const response = await apiFetch('/api/history?' + params, { signal: controller.signal })
        if (!response.ok) throw new Error(String(response.status))
        const feed = await response.json() as HistoryFeed
        if (feed.point !== id || feed.unit !== 'kW' || !Array.isArray(feed.samples) || (step === '5m' && feed.stepMs !== 300_000)) {
          throw new Error('Invalid power history')
        }
        return feed
      }))
      if (controller.signal.aborted) return
      const reads = new Map<string, HistoryFeed>()
      failures.value = requested.filter((_, index) => results[index]?.status === 'rejected').map(circuit => circuit.id)
      for (const result of results) if (result.status === 'fulfilled') reads.set(result.value.point, result.value)
      if (reads.size) {
        const now = Date.now()
        const ends = [...reads.values()].map(feed => feed.samples.at(-1)?.time).filter((time): time is number => Number.isFinite(time))
        const end = ends.length ? Math.min(...ends) : now
        snapshot.value = { reads, window: { start: end - period * HOUR, end }, updatedAt: now }
        stale.value = false
      } else {
        stale.value = Boolean(snapshot.value)
      }
    } finally {
      if (request === controller) {
        request = undefined
        pending.value = false
      }
    }
  }

  watch([() => circuits.value.map(circuit => circuit.id).join(','), hours, () => unref(resolution)], () => {
    request?.abort()
    request = undefined
    pending.value = false
    snapshot.value = undefined
    failures.value = []
    stale.value = false
    void refresh()
  }, { immediate: true })

  onBeforeUnmount(() => request?.abort())
  return { snapshot, pending, failures, stale, refresh }
}
