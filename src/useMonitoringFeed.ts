import { computed, inject, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch, type InjectionKey, type Ref } from 'vue'
import { allows } from './permissions'
import { apiFetch } from './session'
export { useMonitorQuery } from './navigation'

export type BackfillRange = { start: number; end: number; count: number; receivedAt: number }
export type HistorySample = { time: number; value: number | null; backfilled?: boolean; receivedAt?: number; breakBefore?: boolean }
export type DayGeneration = { energyKwh: number | null; coverage: number }
export type HistoryFeed = { gatewayId?: string; today?: DayGeneration; yesterday?: DayGeneration; point: string; unit: string; source: 'simulation' | 'ingest'; samples: HistorySample[]; stepMs?: number; recent?: HistorySample[]; transport?: 'push'; backfillRanges?: BackfillRange[] }
export type AlarmLevel = 1 | 2 | 3
export type AlarmEvent = {
  id: string
  device: string
  pointId: string | null
  message: string
  level: AlarmLevel
  start: number
  end: number | null
  closedManually?: boolean
  acknowledgedAt?: number | null
  workOrderId?: string | null
}
export type AlarmFeed = { source: 'simulation' | 'ingest'; transport?: 'push'; events: AlarmEvent[] }

const dateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
export const stamp = (time: number) => dateTime.format(time)
export const clockTime = (time: number) => clock.format(time)

export function useMonitoringFeed<T>(url: Ref<string>, interval = 12_000) {
  const data = shallowRef<T>()
  const pending = ref(false)
  const error = ref(false)
  const updatedAt = ref<number>()
  const requestedAt = ref<number>()
  let request: AbortController | undefined
  let timer: number | undefined
  let refreshQueued = false

  async function refresh() {
    if (!url.value || request) return
    const controller = new AbortController()
    const start = Date.now()
    request = controller
    pending.value = true
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
      const result = await apiFetch(url.value, { signal })
      if (result.status === 401 || result.status === 403) {
        data.value = undefined
        return
      }
      if (!result.ok) throw new Error(String(result.status))
      const json = await result.json() as T
      if (controller.signal.aborted) return
      requestedAt.value = start
      data.value = json
      error.value = false
      updatedAt.value = Date.now()
    } catch {
      if (!controller.signal.aborted) error.value = true
    } finally {
      if (request === controller) {
        request = undefined
        pending.value = false
        if (refreshQueued) {
          refreshQueued = false
          void refresh()
        }
      }
    }
  }

  function refreshVisible() {
    if (!document.hidden) void refresh()
  }

  function invalidate() {
    if (request) refreshQueued = true
    else void refresh()
  }

  watch(url, () => {
    request?.abort()
    request = undefined
    refreshQueued = false
    pending.value = false
    data.value = undefined
    updatedAt.value = undefined
    requestedAt.value = undefined
    error.value = false
    void refresh()
  }, { immediate: true })
  onMounted(() => {
    timer = window.setInterval(refreshVisible, interval)
    document.addEventListener('visibilitychange', refreshVisible)
  })
  onBeforeUnmount(() => {
    request?.abort()
    refreshQueued = false
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', refreshVisible)
  })

  return { data, pending, error, updatedAt, requestedAt, refresh, invalidate }
}

export type SharedAlarmFeed = ReturnType<typeof useMonitoringFeed<AlarmFeed>>
const alarmFeedKey: InjectionKey<SharedAlarmFeed> = Symbol('alarmFeed')

export function provideAlarmFeed() {
  const feed = useMonitoringFeed<AlarmFeed>(computed(() => allows('alarms.view') ? '/api/alarms' : ''), 10_000)
  provide(alarmFeedKey, feed)
  return feed
}

export function useAlarmFeed() {
  const feed = inject(alarmFeedKey)
  if (!feed) throw new Error('告警数据源尚未初始化。')
  return feed
}
