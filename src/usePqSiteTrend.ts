import { computed, type Ref } from 'vue'
import type { Point } from './model'
import type { PqMetric, PqTrendSample } from './powerQuality'
import { useMonitoringFeed, type HistoryFeed } from './useMonitoringFeed'

const channels = ['A', 'B', 'C', 'total'] as const
export const pqTargets: Partial<Record<PqMetric, Partial<Record<typeof channels[number], string>>>> = {
  voltage: { total: 'in1.u' },
  current: { A: 'in1.ia', B: 'in1.ib', C: 'in1.ic', total: 'in1.i' },
  activePower: { total: 'in1.p' },
  reactivePower: { total: 'in1.q' }, apparentPower: { total: 'in1.kva' }, powerFactor: { total: 'in1.pf' },
  frequency: { total: 'in1.f' }, voltageThd: { total: 'in1.thdu' }, currentThd: { total: 'in1.thdi' },
  voltageUnbalance: { total: 'in1.unbu' }, currentUnbalance: { total: 'in1.unbi' },
}

export function usePqSiteTrend(enabled: Ref<boolean>, metric: Ref<PqMetric>, points: Ref<readonly Point[]>) {
  const available = computed(() => new Map(points.value.map(point => [point.id,point.unit])))
  const feeds = channels.map(channel => {
    const point = computed(() => enabled.value ? pqTargets[metric.value]?.[channel] : undefined)
    const url = computed(() => point.value && available.value.has(point.value) ? `/api/history?point=${encodeURIComponent(point.value)}&hours=24` : '')
    return { channel, point, url, ...useMonitoringFeed<HistoryFeed>(url, 120_000) }
  })
  const samples = computed(() => {
    const intervals = new Map<number, PqTrendSample>()
    for (const feed of feeds) {
      const data = feed.data.value
      if (!feed.url.value || !data || data.point !== feed.point.value || data.unit !== available.value.get(data.point) || feed.error.value) continue
      for (const sample of data.samples) {
        let interval = intervals.get(sample.time)
        if (!interval) { interval = { time: sample.time, values: {} }; intervals.set(sample.time, interval) }
        const invalid = sample.value === null || !Number.isFinite(sample.value)
        interval.values[feed.channel] = invalid ? null : metric.value === 'voltage' && data.unit === 'V' ? sample.value! / 1000 : sample.value
      }
    }
    return [...intervals.values()].sort((left, right) => left.time - right.time)
  })
  const loading = computed(() => feeds.some(feed => feed.url.value && feed.pending.value))
  const error = computed(() => feeds.some(feed => feed.url.value && feed.error.value))
  return { samples, loading, error }
}
