import { computed, onBeforeUnmount, ref, type Ref } from 'vue'
import { followLink, returnToRoute, routeHref, updateRouteQuery, type PageRoute } from './navigation'
import { useMonitorQuery, type AlarmEvent, type AlarmLevel } from './useMonitoringFeed'
import { apiFetch } from './session'
import type { DerivedInput, StationCondition, StationReadings } from './stationRules'

export const priorities = { low: '低', normal: '普通', high: '高', urgent: '紧急' } as const
export const workStates = { pending: '待处理', in_progress: '处理中', completed: '已完工' } as const
export const recordLabels = { acknowledge: '确认告警', note: '备注', create: '新建工单', assignment: '指派与优先级', status: '处理状态' } as const
export type Priority = keyof typeof priorities
export type WorkState = keyof typeof workStates
export type OpsRecord = { kind: keyof typeof recordLabels; time: number; actor: string; message: string }
export type AlarmDetails = AlarmEvent & {
  acknowledgedAt: number | null; workOrderId: string | null; records: OpsRecord[]
  stationRule?: {
    id: string; name: string; version: number; operator: 'gt' | 'lt'; threshold: number
    recovery: number; holdSeconds: number; triggerValue: number; endValue: number | null
    closedBy: string | null; reason: string | null
    logic?: 'all' | 'any'; conditions?: StationCondition[]
    triggerReadings?: StationReadings; endReadings?: StationReadings | null
    derived?: DerivedInput[]
  }
}
export type WorkOrder = {
  id: string; alarmId: string | null; inspectionRecordId: string | null; device: string; title: string; description: string; assignee: string
  alarmLevel?: AlarmLevel | null
  priority: Priority; status: WorkState; createdAt: number; updatedAt: number; completedAt: number | null
  completion: string | null; revision: number
}
export type WorkDetails = WorkOrder & { records: OpsRecord[] }
export type WorkFeed = { orders: WorkOrder[]; devices: string[] }

export function workOrderHref(id: string, device?: string) {
  return routeHref('workorders', { order: id, device })
}

export function alarmDetailHref(id: string, device?: string, point?: string) {
  return routeHref('alarms', { alarm: id, device, point })
}

export function inspectionRecordHref(id: string, plan?: string) {
  return routeHref('inspection-records', { record: id, plan })
}

export function opsFilter(query: Ref<URLSearchParams>, key: string, choices?: readonly string[]) {
  return computed({
    get() {
      const value = query.value.get(key) ?? ''
      return !choices || choices.includes(value) ? value : ''
    },
    set(value: string) {
      updateRouteQuery({ [key]: value || null })
    },
  })
}

export function useOpsDetailRoute(route: PageRoute, ...detailKeys: string[]) {
  const query = useMonitorQuery()
  const listQuery = computed(() => {
    const params = new URLSearchParams(query.value)
    for (const key of detailKeys) params.delete(key)
    return params
  })
  const listHref = computed(() => routeHref(route, listQuery.value))

  function detailHref(values: Record<string, string>) {
    const params = new URLSearchParams(listQuery.value)
    for (const [key, value] of Object.entries(values)) params.set(key, value)
    return routeHref(route, params)
  }

  function openDetail(event: MouseEvent, values: Record<string, string>) {
    followLink(event, detailHref(values), { returnTo: listHref.value })
  }

  function closeDetail() {
    returnToRoute(listHref.value)
  }

  return { query, detailHref, openDetail, closeDetail }
}

export function useOpsMutation() {
  const busy = ref(false)
  const error = ref('')
  const conflict = ref(false)
  let active = true
  onBeforeUnmount(() => { active = false })

  async function submit<T>(path: string, body: object) {
    if (busy.value) return undefined
    busy.value = true
    error.value = ''
    conflict.value = false
    try {
      const response = await apiFetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Role': 'operator' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        conflict.value = response.status === 409
        let message = '无法保存，请重试。'
        try {
          const body = await response.json()
          if (typeof body.error === 'string') message = body.error
        } catch { /* The response may have no JSON body if the service is offline. */ }
        error.value = message
        return undefined
      }
      const result = await response.json() as T
      return active ? result : undefined
    } catch {
      error.value = '运维服务连接中断，请重试。'
      return undefined
    } finally {
      busy.value = false
    }
  }
  return { busy, error, conflict, submit }
}
