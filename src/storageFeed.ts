import { computed, inject, ref, shallowRef, watch, type Ref } from 'vue'
import { customerRequest } from './customerAccess'
import { HOUR } from './energy'
import { useGatewayDevice } from './GatewayEnergyStrip.vue'
import type { Telemetry } from './model'
import { canReadHistory } from './permissions'
import { segments } from './storageOperations'
import type { HistorySample } from './useMonitoringFeed'

type Energy = Pick<NonNullable<Telemetry['energy']>, 'timestamp' | 'batteryKw' | 'soc' | 'gapBefore'>
type Archive = { power: HistorySample[]; soc: HistorySample[] }
const empty = (): Archive => ({ power: [], soc: [] })

function fromEnergy(samples: Energy[]) {
  const archive = empty()
  for (const item of samples) {
    const previous = archive.power.at(-1)
    if (previous && item.gapBefore && item.timestamp > previous.time) {
      const gap = { time: (previous.time + item.timestamp) / 2, value: null }
      archive.power.push(gap)
      archive.soc.push(gap)
    }
    archive.power.push({ time: item.timestamp, value: item.batteryKw })
    archive.soc.push({ time: item.timestamp, value: item.soc })
  }
  return archive
}

export function storageFeed(site: Ref<string | undefined>, hours: Ref<number>) {
  const telemetry = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
  const gateway = useGatewayDevice(site, 'ess1')
  const link = computed(() => gateway.value && telemetry?.value?.delivery)
  const points = computed(() => gateway.value?.points ?? new Map())
  const simulation = computed(() => link.value?.mode === 'simulation')
  const now = computed(() => link.value?.connected && telemetry?.value?.scenario !== 'offline' && link.value.sentAt === telemetry?.value?.timestamp
    ? link.value.sentAt : undefined)
  const period = computed(() => ({ start: (now.value ?? 0) - hours.value * HOUR, end: now.value ?? 0 }))
  const error = ref(false)
  const pending = ref(false)
  const archive = shallowRef(empty())
  const revision = ref(0)
  const sourceId = computed(() => site.value && now.value != null && canReadHistory() ?
    [site.value, link.value?.gatewayId, link.value?.mode, hours.value].join('/') : undefined)
  watch([sourceId, () => Math.floor(period.value.end / 60_000), revision], async ([id], last, cleanup) => {
    if (!id || id !== last[0]) archive.value = empty()
    pending.value = Boolean(id)
    error.value = false
    if (!id) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    const options = { signal: controller.signal }
    try {
      let rows: Archive
      if (simulation.value) {
        const result = await customerRequest<{ samples: Energy[] }>('/api/energy-history?hours=' + hours.value, options)
        rows = fromEnergy(result.samples)
      } else {
        const [power, soc] = await Promise.all(['p', 'soc'].map(async key => {
          const point = 'ess1.' + key
          const result = await customerRequest<{ point: string; samples: HistorySample[] }>('/api/history?point=' + point + '&hours=' + hours.value, options)
          if (result.point !== point) throw new Error('测点不匹配')
          return result.samples
        }))
        rows = { power, soc }
      }
      if (!controller.signal.aborted) archive.value = rows
    } catch {
      if (!controller.signal.aborted) {
        error.value = true
        archive.value = empty()
      }
    } finally {
      if (!controller.signal.aborted) pending.value = false
    }
  }, { immediate: true })

  const limit = computed(() => ((simulation.value ? 15 : hours.value === 24 ? 4 : 24) * 60_000) + (link.value?.staleMs ?? 0))
  const traces = computed(() => {
    const output = empty()
    for (const key of ['power', 'soc'] as const) {
      const line = output[key]
      const point = points.value.get(key === 'power' ? 'p' : 'soc')
      const rows = archive.value[key].filter(row => row.time >= period.value.start && row.time <= period.value.end)
      if (sourceId.value && !error.value && point && point.time > (rows.at(-1)?.time ?? 0)) {
        rows.push({ time: point.time, value: point.value })
      }
      for (const row of rows) {
        const previous = line.at(-1)
        if (previous && row.time - previous.time > limit.value) line.push({ time: previous.time + 1, value: null })
        line.push(row)
      }
    }
    return output
  })
  const intervals = computed(() => segments(traces.value.power, limit.value))
  return { gateway, link, points, simulation, now, period, error, pending, traces, intervals, limit, refresh: () => revision.value++ }
}
