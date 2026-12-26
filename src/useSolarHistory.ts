import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { apiFetch } from './session'
import { pvStep } from './solarPlant'
import type { SolarDevice, SolarHistory, SolarKey } from './solarFleet'
import type { HistoryFeed } from './useMonitoringFeed'

const units = { p: 'kW', pdc: 'kW', irr: 'W/m²' }
const metrics: SolarKey[] = ['p','pdc','irr']

export async function readSolarHistory(devices: SolarDevice[], hours: number, signal: AbortSignal, keys = metrics) {
  const history: SolarHistory = new Map()
  const requests = devices.flatMap(device => keys.filter(key => device.keys.has(key)).map(key => ({ device, key })))
  const expected = requests.length
  async function worker() {
    while (requests.length && !signal.aborted) {
      const { device, key } = requests.shift()!
      const point = device.code + '.' + key
      try {
        const response = await apiFetch('/api/history?point=' + encodeURIComponent(point) + '&hours=' + hours + '&resolution=5m',
          { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) })
        if (!response.ok) continue
        const result = await response.json() as HistoryFeed
        if (result.point !== point || result.source !== device.link?.mode || result.transport !== 'push' ||
            (result.gatewayId && result.gatewayId !== device.gatewayId) || result.unit !== units[key] ||
            result.stepMs !== pvStep || !Array.isArray(result.samples)) continue
        history.set(point, result)
      } catch { /* Keep successfully loaded channels available for inspection. */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, expected) }, worker))
  return { history, error: history.size !== expected }
}

export function useSolarHistory(devices: Ref<SolarDevice[]>, hours: Ref<number>, allowed: Ref<boolean>) {
  const data = shallowRef<SolarHistory>(new Map())
  const pending = ref(false)
  const error = ref(false)
  const signature = computed(() => !allowed.value || !devices.value.length ? '' : JSON.stringify([hours.value,
    devices.value.map(d => [d.code, d.gatewayId, d.link?.mode, ...metrics.filter(k => d.keys.has(k))])]))
  let refresh = () => {}
  watch(signature, (id, _, cleanup) => {
    data.value = new Map()
    pending.value = error.value = false
    if (!id) return
    const controller = new AbortController()
    let running = false
    refresh = async () => {
      if (running || controller.signal.aborted) return
      running = true
      pending.value = !data.value.size
      const result = await readSolarHistory(devices.value, hours.value, controller.signal)
      if (controller.signal.aborted) return
      data.value = result.history
      error.value = result.error
      pending.value = running = false
    }
    const visible = () => { if (!document.hidden) refresh() }
    const timer = window.setInterval(visible, 30000)
    document.addEventListener('visibilitychange', visible)
    cleanup(() => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
    })
    refresh()
  }, { immediate: true })
  return { data, pending, error, retry: () => refresh() }
}
