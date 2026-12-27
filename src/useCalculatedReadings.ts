import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue'
import { asCatalog, CalcError, request, type Calculated, type Catalog } from './calculatedPoints'
import { siteDateTime } from './energyCalendar'
import type { Point, Telemetry } from './model'
import { routeHref } from './navigation'
import { allows, canOpen } from './permissions'
import { isSpecialist, projectName } from './projectProfile'
import { session } from './session'

// The standalone driver and pre-profile inventory releases lack the receiver-backed API.
// A stopped gateway still has a delivery descriptor and must keep its last readings visible.
export function useCalculatedAccess() {
  const received = inject<Ref<Telemetry | undefined>>('receivedTelemetry')
  return computed(() => {
    const frame = received?.value
    return !!frame?.delivery && (isSpecialist || !frame.site?.id) && canOpen('points') && allows('devices.view')
  })
}
export const canTrendCalculated = () => canOpen('history') && allows('analysis.view')
export const calculatedHref = (id?: string) => routeHref('points', { tab:'calculated', calc:id })
export const trendHref = (id: string) => routeHref('history', { view:'calculated', calc:id })
export const sourceName = (p: Calculated) => (p.source === 'ingest' ? '设备上报' : '网关采集') + ' · ' + p.gatewayId
export const date = (time?: number | null) => time ? siteDateTime(time, true) : '—'
export const clock = (time?: number | null) => time ? date(time).slice(11) : '—'
const formatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits:5 })
export function fmt(value: number | null) {
  if (value === null) return '—'
  return value !== 0 && (Math.abs(value) < .00001 || Math.abs(value) >= 1e12)
    ? value.toExponential(4) : formatter.format(value)
}

// Values stay in memory and come only from this station's calculated-point endpoint.
export function useCalculatedReadings(props: { points: Point[]; telemetryError: boolean },
  enabled: () => boolean = () => true, poll = true) {
  const received = inject<Ref<Telemetry | undefined>>('receivedTelemetry')
  const station = ref('')
  watch(() => received?.value?.site, site => {
    if (site) station.value = JSON.stringify([site.instanceId, site.projectId, site.id])
  }, { immediate:true, flush:'sync' })
  const owner = computed(() => JSON.stringify([projectName, station.value, session.value?.mode, session.value?.user?.id]))
  const access = useCalculatedAccess()
  const active = computed(() => access.value && enabled())
  const catalog = shallowRef<Catalog>()
  const pending = ref(false)
  const failure = ref('')
  const query = ref('')
  const onlyInvalid = ref(false)
  const items = computed(() => catalog.value?.items ?? [])
  const history = computed(() => !!catalog.value?.canHistory && canTrendCalculated())
  const sources = computed(() => new Map(props.points.map(p => [p.id, p])))
  const lost = computed(() => !!failure.value || props.telemetryError)
  function reason(p: Calculated) {
    if (lost.value) return '连接中断'
    if (p.stale || p.value === null || p.inputs.some(i => i.stale || sources.value.get(i.pointId)?.quality === 'stale')) {
      return p.reason || '来源失效'
    }
    return ''
  }
  const visible = computed(() => {
    const words = query.value.trim().toLowerCase().split(/\s+/)
    return items.value.filter(p => {
      if (onlyInvalid.value && !reason(p)) return false
      const key = [p.name, p.formula, p.unit, p.gatewayId, ...p.inputs.map(i => sources.value.get(i.pointId)?.device)].join(' ').toLowerCase()
      return words.every(word => key.includes(word))
    })
  })
  let controller: AbortController | undefined
  let timer: number | undefined
  async function refresh() {
    if (!active.value || pending.value) return
    const read = controller = new AbortController()
    pending.value = true
    try {
      const data = asCatalog(await request<Catalog>(read.signal))
      if (read.signal.aborted) return
      failure.value = ''
      catalog.value = data
    } catch (e) {
      if (read.signal.aborted) return
      if (e instanceof CalcError && [401,403,404].includes(e.status)) {
        catalog.value = undefined
        failure.value = e.status === 403 ? '无虚拟测点查看权限' : '虚拟测点不可用'
      } else {
        failure.value = catalog.value ? '刷新失败 · 上次记录已失效' : '虚拟测点读取失败'
      }
    } finally {
      if (!read.signal.aborted) pending.value = false
    }
  }
  function stop() {
    window.clearInterval(timer)
    controller?.abort()
    pending.value = false
    catalog.value = undefined
    failure.value = query.value = ''
    onlyInvalid.value = false
  }
  function tick() { if (!document.hidden) void refresh() }
  watch([owner, active], () => {
    stop()
    if (!active.value) return
    void refresh()
    if (poll) timer = window.setInterval(tick, 5000)
  }, { immediate:true, flush:'sync' })
  onMounted(() => { if (poll) document.addEventListener('visibilitychange', tick) })
  onBeforeUnmount(() => { stop(); document.removeEventListener('visibilitychange', tick) })
  return { catalog, owner, pending, failure, query, onlyInvalid, items, visible, history, lost, sources, reason, refresh }
}
