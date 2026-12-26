import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { localProviderCustomer, localProviderDemoEnabled, providerOrigin } from './localProviderBridge'
import type { Route } from './navigation'
import { menuRouteModule, projectRouteEnabled } from './platformMenu'

const storageKey = 'huineng.demo.platform-authorization.v1'
export const authorizationBridgeUrl = `${providerOrigin}/authorization-bridge.html`
export const authorizationCustomer = localProviderCustomer
export const authorizationModules = [
  { id: 'monitoring', label: '基础监测', scope: '运行总览、实时测点和重要告警', behavior: 'base' },
  { id: 'analytics', label: '数据分析', scope: ['历史趋势、曲线对比、用能、负荷、日报、报表、电费',
    projectRouteEnabled('solar-analysis') && '光伏分析', projectRouteEnabled('storage-analysis') && '储能分析',
    projectRouteEnabled('microgrid-analysis') && '微网分析'].filter(Boolean).join('、'), behavior: 'linked' },
  { id: 'operations', label: '告警运维', scope: '告警处置、工单、巡检和联动规则', behavior: 'record' },
  { id: 'diagrams', label: '图形配置', scope: '组态工作台与图纸配置', behavior: 'record' },
  { id: 'power-quality', label: '电能质量', scope: '质量趋势、谐波、三相数据和事件记录', behavior: 'linked' },
] as const

type Module = typeof authorizationModules[number]
type Status = 'active' | 'expiring' | 'expired' | 'suspended' | 'pending'
type Source = 'checking' | 'connected' | 'unavailable' | 'independent'
type AuthorizationSnapshot = {
  type: 'huineng:authorization-snapshot'
  version: 1
  customerId: typeof authorizationCustomer
  revision: number
  authorization: { status: Status; startsAt: string | null; endsAt: string | null; modules: string[]; quotas: { sites: number | null; users: number | null }; usage?: { sites: number } }
}

export const authorizationStatusLabels: Record<Status, string> = {
  active: '已生效', expiring: '即将到期', expired: '已到期', suspended: '已暂停', pending: '待生效',
}
export const authorizationBridgeEnabled = localProviderDemoEnabled
const snapshot = shallowRef<AuthorizationSnapshot>()
const source = ref<Source>('checking')
const lastSync = ref<number>()
const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
const currentDate = ref(dateFormat.format(new Date()))

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function validDay(value: unknown): value is string | null {
  if (value === null) return true
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

function validQuota(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
}

function readSnapshot(value: unknown): AuthorizationSnapshot | undefined {
  if (!record(value) || value.type !== 'huineng:authorization-snapshot' || value.version !== 1 ||
    value.customerId !== authorizationCustomer || typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 0) return
  const grant = value.authorization
  if (!record(grant) || typeof grant.status !== 'string' || !Object.hasOwn(authorizationStatusLabels, grant.status) ||
    !validDay(grant.startsAt) || !validDay(grant.endsAt) || (grant.startsAt && grant.endsAt && grant.startsAt > grant.endsAt) ||
    !Array.isArray(grant.modules) || !grant.modules.every(module => typeof module === 'string') ||
    !record(grant.quotas) || !validQuota(grant.quotas.sites) || !validQuota(grant.quotas.users)) return
  const sites = record(grant.usage) && typeof grant.usage.sites === 'number' && validQuota(grant.usage.sites) ? grant.usage.sites : undefined
  return { type: value.type, version: value.version, customerId: authorizationCustomer, revision: value.revision,
    authorization: { status: grant.status as Status, startsAt: grant.startsAt, endsAt: grant.endsAt, modules: [...new Set(grant.modules)],
      quotas: { sites: grant.quotas.sites, users: grant.quotas.users }, ...(sites === undefined ? {} : { usage: { sites } }) } }
}

function restoreSnapshot() {
  try {
    const entry = JSON.parse(window.localStorage.getItem(storageKey) || 'null')
    const previous = readSnapshot(entry?.snapshot)
    if (previous && typeof entry.syncedAt === 'number' && Number.isFinite(entry.syncedAt)) {
      snapshot.value = previous
      lastSync.value = entry.syncedAt
    }
  } catch { /* The current session can still receive a grant. */ }
}

const authorization = computed(() => authorizationBridgeEnabled.value ? snapshot.value?.authorization : undefined)
const authorizationStatus = computed(() => {
  const grant = authorization.value
  if (!grant || grant.status === 'suspended') return grant?.status
  if (grant.endsAt && currentDate.value > grant.endsAt) return 'expired'
  if (grant.startsAt && currentDate.value < grant.startsAt) return 'pending'
  return grant.status
})

export const platformAuthorization = {
  authorization,
  status: authorizationStatus,
  source: computed(() => authorizationBridgeEnabled.value ? source.value : 'independent'),
  lastSync: computed(() => authorizationBridgeEnabled.value ? lastSync.value : undefined),
}

function moduleAvailable(id: Module['id']) {
  const grant = authorization.value
  if (!grant) return true
  return (authorizationStatus.value === 'active' || authorizationStatus.value === 'expiring') && grant.modules.includes(id)
}

export function platformPermissionAvailable(permission: string) {
  return permission !== 'analysis.view' || moduleAvailable('analytics')
}

export function platformRouteRestriction(route: Route) {
  const module = authorizationModules.find(entry => entry.id === menuRouteModule(route))
  if (!module || !authorizationBridgeEnabled.value) return undefined
  if (!authorization.value && source.value === 'checking') return { module, checking: true, reason: '' }
  if (moduleAvailable(module.id)) return undefined
  const status = authorizationStatus.value
  const reason = status === 'active' || status === 'expiring' || !status
    ? `本站的平台授权未开通${module.label}。`
    : `本站的平台授权${authorizationStatusLabels[status]}，${module.label}暂不可用。`
  return { module, checking: false, reason }
}

export function usePlatformAuthorizationBridge() {
  const frame = ref<HTMLIFrameElement>()
  const bridgeKey = ref(0)
  let deadline: number | undefined
  let poller: number | undefined
  let heartbeatAt = 0

  if (authorizationBridgeEnabled.value) {
    source.value = 'checking'
    snapshot.value = undefined
    lastSync.value = undefined
    restoreSnapshot()
  }

  function request() {
    if (!authorizationBridgeEnabled.value) return
    frame.value?.contentWindow?.postMessage({ type: 'huineng:authorization-request', version: 1, customerId: authorizationCustomer }, providerOrigin)
  }

  function waitForBridge() {
    window.clearTimeout(deadline)
    deadline = window.setTimeout(() => {
      if (source.value === 'checking') source.value = 'unavailable'
    }, 3200)
  }

  function retry() {
    source.value = 'checking'
    heartbeatAt = 0
    bridgeKey.value++
    waitForBridge()
  }

  function poll() {
    currentDate.value = dateFormat.format(new Date())
    if (document.hidden) return
    if (source.value === 'connected' && Date.now() - heartbeatAt > 15_000) source.value = 'unavailable'
    request()
  }

  function receive(event: MessageEvent) {
    const peer = frame.value?.contentWindow
    if (!authorizationBridgeEnabled.value || !peer || event.origin !== providerOrigin || event.source !== peer) return
    const incoming = readSnapshot(event.data)
    const previous = snapshot.value
    if (!incoming || (previous && incoming.revision < previous.revision)) return
    const reconnecting = source.value !== 'connected'
    heartbeatAt = Date.now()
    source.value = 'connected'
    window.clearTimeout(deadline)
    if (!reconnecting && previous && JSON.stringify(previous) === JSON.stringify(incoming)) return
    snapshot.value = incoming
    lastSync.value = heartbeatAt
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({ snapshot: incoming, syncedAt: heartbeatAt }))
    } catch { /* The current grant remains available in memory. */ }
  }

  onMounted(() => {
    if (!authorizationBridgeEnabled.value) return
    window.addEventListener('message', receive)
    document.addEventListener('visibilitychange', poll)
    waitForBridge()
    poller = window.setInterval(poll, 5000)
    request()
  })
  onBeforeUnmount(() => {
    window.removeEventListener('message', receive)
    document.removeEventListener('visibilitychange', poll)
    window.clearInterval(poller)
    window.clearTimeout(deadline)
  })
  return { frame, bridgeKey, request, retry }
}
