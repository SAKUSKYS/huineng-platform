import { computed, type Ref } from 'vue'
import type { Point } from './model'
import { useMonitoringFeed, type HistoryFeed } from './useMonitoringFeed'
import type { PqSiteReportChannel, PqSiteReports } from './powerQualityReports'

const pqChannels: { channel: PqSiteReportChannel; point: string; unit: string }[] = [
  { channel: 'A', point: 'in1.ia', unit: 'A' }, { channel: 'B', point: 'in1.ib', unit: 'A' }, { channel: 'C', point: 'in1.ic', unit: 'A' },
  { channel:'frequency',point:'in1.f',unit:'Hz' }, { channel:'powerFactor',point:'in1.pf',unit:'' },
  { channel:'voltageThd',point:'in1.thdu',unit:'%' }, { channel:'currentThd',point:'in1.thdi',unit:'%' },
  { channel:'voltageUnbalance',point:'in1.unbu',unit:'%' }, { channel:'currentUnbalance',point:'in1.unbi',unit:'%' },
  { channel: 'lineVoltage', point: 'in1.u', unit: 'V' }, { channel: 'activePower', point: 'in1.p', unit: 'kW' },
]

export function usePqReportStation(mode: Ref<'imbalance' | 'assessment' | 'harmonics' | ''>, points: Ref<readonly Point[]>, push: Ref<boolean>) {
  const feeds = pqChannels.map(definition => {
    const url = computed(() => mode.value &&
      (mode.value === 'assessment' || (mode.value === 'harmonics' ? ['voltageThd','currentThd'] :
        ['A','B','C','voltageUnbalance','currentUnbalance']).includes(definition.channel)) &&
      points.value.some(point => point.id === definition.point)
      ? '/api/history?' + new URLSearchParams({ point: definition.point, hours: '24', ...(push.value ? {resolution:'5m'} : {}) }) : '')
    return { definition, url, ...useMonitoringFeed<HistoryFeed>(url, 120_000) }
  })
  const valid = (feed: typeof feeds[number]) => {
    const data = feed.data.value
    return Boolean(data && (data.source === 'simulation' || data.source === 'ingest') && data.point === feed.definition.point &&
      data.unit === feed.definition.unit && Array.isArray(data.samples))
  }
  const reads = computed<PqSiteReports>(() => {
    const result: PqSiteReports = {}
    for (const feed of feeds) {
      if (!feed.url.value || !valid(feed) || feed.error.value) continue
      const isVoltage = feed.definition.unit === 'V'
      const values = new Map<number, number | null>()
      for (const sample of feed.data.value!.samples) {
        if (!Number.isFinite(sample.time)) continue
        const value = Number.isFinite(sample.value) && sample.value !== null ? sample.value / (isVoltage ? 1000 : 1) : null
        values.set(sample.time, value)
      }
      result[feed.definition.channel] = values
    }
    return result
  })
  const pending = computed(() => feeds.some(feed => Boolean(feed.url.value) && feed.pending.value))
  const error = computed(() => feeds.some(feed => Boolean(feed.url.value) && (feed.error.value || feed.data.value && !valid(feed))))
  return { reads, pending, error }
}
