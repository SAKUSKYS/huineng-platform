import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { siteDateTime } from './energyCalendar'
import { apiFetch, session } from './session'

export const statusLabels = { ok: '正常', warning: '告警', error: '异常', unknown: '未知', disabled: '未启用' }
export type Status = keyof typeof statusLabels
type Fact = { label: string; value: string }
export type Inspection = {
  route: string[]; protocol: string; direction: string; facts: Fact[]
  tables: { title: string; columns: string[]; rows: string[][] }[]
}
export type Observation = {
  time: number; status: Status; latencyMs: number | null; lastSeenAt: number | null; summary: string
}
export type Check = {
  id: string; group: 'service' | 'database' | 'connection'; name: string; status: Status
  summary: string; detail: string; latencyMs: number | null; lastSeenAt: number | null
  since: number; metrics: Fact[]; inspection?: Inspection; observations?: Observation[]
}
export type Sample = { time: number; states: Record<string, Status>; dbMs: number | null; apiMs: number | null }
export type Change = {
  id: number; time: number; component: string; name: string; previous: Status | null
  status: Status; summary: string; durationMs: number | null
}
export type Snapshot = {
  project: { id: string; name: string; instanceId: string; version: string; profile: string }
  startedAt: number; checkedAt: number | null; serverTime: number; intervalMs: number; storageOk: boolean
  components: Check[]; timeline: Sample[]; events: Change[]
}

export const bucket = 300_000
export const stamp = (at?: number | null) => at && Number.isFinite(at) && Math.abs(at) < 8e15 ? siteDateTime(at, true) : '—'
export const clock = (at: number) => stamp(at).slice(11, 16)
export const latency = (ms?: number | null) => ms == null ? '—' : `${ms} ms`
export const fault = (state: Status) => state === 'warning' || state === 'error'
export function duration(ms: number | null) {
  if (ms == null || ms < 0) return '—'
  if (ms < 1000) return '不足 1 秒'
  const sec = Math.floor(ms / 1000), min = Math.floor(sec / 60), hour = Math.floor(min / 60)
  if (hour >= 24) return `${Math.floor(hour / 24)} 天 ${hour % 24} 小时`
  if (hour) return `${hour} 小时 ${min % 60} 分`
  if (min) return `${min} 分 ${sec % 60} 秒`
  return `${sec} 秒`
}

function validDetails(item: Check) {
  const info = item.inspection
  return (!info || (Array.isArray(info.route) && Array.isArray(info.facts) && info.facts.every(f => f?.label) &&
    Array.isArray(info.tables) && info.tables.every(t => Array.isArray(t?.columns) && Array.isArray(t.rows) &&
      t.rows.every(row => Array.isArray(row) && row.length === t.columns.length)))) &&
    (!item.observations || (Array.isArray(item.observations) && item.observations.every(o =>
      Number.isFinite(o?.time) && Object.hasOwn(statusLabels, o.status))))
}

function valid(data: Snapshot) {
  return data?.project?.id && data.project.instanceId && Number.isFinite(data.startedAt) && Number.isFinite(data.serverTime) &&
    (data.checkedAt === null || Number.isFinite(data.checkedAt)) && Number.isFinite(data.intervalMs) && data.intervalMs > 0 &&
    typeof data.storageOk === 'boolean' && Array.isArray(data.components) && data.components.every(item =>
      item?.id && Object.hasOwn(statusLabels, item.status) && Array.isArray(item.metrics) && item.metrics.every(m => m?.label) && validDetails(item)) &&
    Array.isArray(data.events) && data.events.every(item => item && Object.hasOwn(statusLabels, item.status)) &&
    Array.isArray(data.timeline) && data.timeline.every(item => item?.states && Number.isFinite(item.time))
}

export function useRuntime() {
  const snapshot = shallowRef<Snapshot>()
  const loading = ref(false)
  const error = ref('')
  let timer: number | undefined
  let current: AbortController | undefined
  let denied = false

  function stop() {
    window.clearTimeout(timer)
    current?.abort()
    current = undefined
    loading.value = false
  }

  async function refresh() {
    if (document.hidden || current) return
    window.clearTimeout(timer)
    const request = current = new AbortController()
    const deadline = window.setTimeout(() => request.abort(), 8000)
    loading.value = true
    try {
      const response = await apiFetch('/api/project-runtime', {
        headers: session.value?.mode === 'demo' ? { 'X-Role': 'operator' } : {},
        signal: request.signal, cache: 'no-store',
      })
      if (request !== current) return
      if (response.status === 401 || response.status === 403) {
        snapshot.value = undefined
        denied = true
        error.value = '登录已失效或没有查看权限'
        return
      }
      if (!response.ok) {
        error.value = `运行状态暂不可用（HTTP ${response.status}）`
        return
      }
      const result: Snapshot = await response.json()
      if (request !== current) return
      if (!valid(result)) {
        error.value = '运行状态数据不完整'
        return
      }
      snapshot.value = result
      denied = false
      error.value = ''
    } catch (cause) {
      if (current === request) error.value = request.signal.aborted ? '读取运行状态超时' :
        cause instanceof SyntaxError ? '无法解析运行状态' : '无法连接项目服务'
    } finally {
      window.clearTimeout(deadline)
      if (current === request) {
        current = undefined
        loading.value = false
        if (!denied) timer = window.setTimeout(refresh, snapshot.value?.intervalMs ?? 10_000)
      }
    }
  }
  function resume() {
    if (document.hidden || !navigator.onLine) {
      stop()
      if (!navigator.onLine && !denied) error.value = '网络已断开'
    } else if (!denied) void refresh()
  }
  onMounted(() => {
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    window.addEventListener('offline', resume)
    resume()
  })
  onBeforeUnmount(() => {
    stop()
    document.removeEventListener('visibilitychange', resume)
    window.removeEventListener('online', resume)
    window.removeEventListener('offline', resume)
  })
  return { snapshot, loading, error, refresh }
}
