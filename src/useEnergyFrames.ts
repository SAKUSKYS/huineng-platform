import { computed, inject, shallowRef, watch, type Ref } from 'vue'
import { customerRequest } from './customerAccess'
import type { DemoLocation } from './demoWeather'
import type { Telemetry } from './model'
import { renewablesDemoHistory, renewablesDemoSampleTime, renewablesDemoStep } from './renewablesDemo'

type Frame = NonNullable<Telemetry['energy']>

export function useEnergyFrames(enabled: Ref<boolean>, location: Ref<DemoLocation>, hours: Ref<number> = computed(() => 24)) {
  const telemetry = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
  const delivery = computed(() => telemetry?.value?.delivery)
  // Only a successful standalone demo response enables the old local example.
  // A missing response, an empty push frame or a disconnected gateway never does.
  const standalone = computed(() => {
    const data = telemetry?.value
    return !!(enabled.value && data && !data.delivery && !('source' in data)
      && data.scenario !== 'offline' && data.energy !== null)
  })
  const pushed = computed(() => {
    const data = telemetry?.value
    if (enabled.value && data?.delivery?.connected && data.delivery.mode === 'simulation'
        && data.scenario !== 'offline' && data.energy?.timestamp === data.delivery.sentAt) return data.energy
  })
  const end = computed(() => {
    if (standalone.value && telemetry?.value) return renewablesDemoSampleTime()
    return pushed.value?.timestamp ?? 0
  })
  const window = computed(() => ({ start: end.value - hours.value * 3_600_000, end: end.value }))
  const history = shallowRef<Frame[]>([])
  const historyError = shallowRef(false)
  // Refresh the archive at minute boundaries. Live values come from the existing
  // telemetry poll, including the last partial 15-minute interval.
  const minute = computed(() => pushed.value && Math.floor(pushed.value.timestamp / 60_000))
  watch([minute, hours, () => delivery.value?.gatewayId], async ([bucket, range, id], last, cleanup) => {
    if (bucket === undefined || range !== last[1] || id !== last[2]) history.value = []
    historyError.value = false
    if (bucket === undefined) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    try {
      const result = await customerRequest<{ samples: Frame[] }>('/api/energy-history?hours=' + range, { signal: controller.signal })
      if (!controller.signal.aborted) history.value = result.samples
    } catch {
      if (!controller.signal.aborted) {
        history.value = []
        historyError.value = true
      }
    }
  }, { immediate: true })
  const readings = computed(() => {
    if (standalone.value) return renewablesDemoHistory(window.value, renewablesDemoStep, location.value)
    if (!pushed.value) return []
    const { start, end } = window.value
    // If the latest reading also appears in the archive, keep its outage marker.
    const frames = history.value.filter(item => item.timestamp >= start && item.timestamp <= end)
    if (frames.at(-1)?.timestamp !== end) frames.push(pushed.value)
    return frames
  })
  const current = computed(() => readings.value.at(-1))
  const source = computed(() => {
    if (standalone.value) return '本地测算'
    if (!delivery.value) return telemetry?.value ? '光储遥测未接入' : '等待网关上报'
    if (!delivery.value.connected) return delivery.value.sentAt === null ? '等待网关首次上报' : '网关上报中断'
    if (delivery.value.mode === 'ingest') return '光储遥测未接入'
    if (telemetry?.value?.scenario === 'offline') return '网关在线 · 离线场景'
    if (!pushed.value) return '等待光储数据'
    return historyError.value ? '网关生成 · 历史读取失败' : '网关生成'
  })
  return { standalone, source, current, readings, window }
}
