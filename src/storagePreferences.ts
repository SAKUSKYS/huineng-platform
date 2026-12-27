import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue'
import type { Telemetry } from './model'
import { currentStation, demoStation, projectName } from './projectProfile'
import { session, type Session } from './session'
import { defaultPlan, tariffKinds, type TariffPlan } from './energyCalendar'
import { reference, stationTariff } from './storageOperations'
import { decodeTariffRecord } from './tariffRecord'
import { useAnalysisSetting } from './useAnalysisSetting'
import { useGatewayDevice } from './GatewayEnergyStrip.vue'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'

export type StorageOptions = {
  capacity: number; efficiency: number; low: number; high: number
  customPrice: boolean; rates: TariffPlan['rates']
}
export function storageKey(frame?: Telemetry, user?: Session) {
  const delivery = frame?.delivery
  const account = user?.mode === 'demo' ? 'demo' : user?.mode === 'authenticated' && user.user?.id ? 'user:' + user.user.id : ''
  if (!delivery?.gatewayId || !account || !['ingest', 'simulation'].includes(delivery.mode)) return ''
  const site = frame?.site
  return 'huineng.storage.preferences.v1/' + JSON.stringify([site?.projectId || projectName, site?.instanceId,
    site?.id || (user?.mode === 'demo' ? demoStation : currentStation), delivery.gatewayId, delivery.mode, account])
}

export function optionsError(item: StorageOptions) {
  if (!Number.isFinite(item.capacity) || item.capacity <= 0 || item.capacity > 1e9) return '请填写有效的额定容量，单位 kWh，须大于 0 且不超过 10 亿。'
  if (!Number.isFinite(item.efficiency) || item.efficiency <= 0 || item.efficiency > 100) return '单向效率须大于 0%，且不超过 100%。'
  if (!Number.isFinite(item.low) || !Number.isFinite(item.high) || item.low < 0 || item.high > 100 || item.low >= item.high)
    return 'SOC 下限须小于上限，且均在 0% 到 100% 之间。'
  if (item.customPrice && tariffKinds.some(k => !Number.isFinite(item.rates?.[k]) || item.rates[k] < 0 || item.rates[k] > 1e4))
    return '各时段试算单价须在 0 到 10000 元/kWh 之间。'
  return ''
}

export function readOptions(raw: string | null): StorageOptions | undefined {
  if (raw == null) return
  const parsed = JSON.parse(raw) as StorageOptions
  if (!parsed || typeof parsed.customPrice !== 'boolean' || optionsError(parsed)) throw new Error('invalid')
  const { capacity, efficiency, low, high, customPrice } = parsed
  return { capacity, efficiency, low, high, customPrice, rates: customPrice
    ? { 峰: parsed.rates.峰, 平: parsed.rates.平, 谷: parsed.rates.谷 } : { ...stationTariff().plan.rates } }
}

export function socState(soc: number | undefined | null, item: StorageOptions) {
  if (soc == null || !Number.isFinite(soc) || soc < 0 || soc > 100) return { label: '无有效 SOC', outside: false }
  if (soc < item.low) return { label: '低于下限', outside: true }
  if (soc > item.high) return { label: '高于上限', outside: true }
  return { label: '区间内', outside: false }
}

export function scenarioFor(options?: StorageOptions) {
  const { capacity, efficiency, low, high } = options ?? { ...reference, low: reference.startSoc, high: 100 }
  return { ...reference, capacity, efficiency, low, high, startSoc: low, dischargeKw: Number(reference.dischargeKw.toFixed(3)) }
}

type StorageRecord = Omit<StorageOptions, 'rates'> & { rates:TariffPlan['rates'] | null }
function decodeStorage(value: unknown): StorageOptions {
  const p = value as StorageOptions
  if (!p || typeof p.customPrice !== 'boolean' || optionsError(p) ||
      (!p.customPrice && p.rates !== null)) throw new Error('储能参数无效')
  const { capacity, efficiency, low, high, customPrice } = p
  return { capacity, efficiency, low, high, customPrice,
    rates: { ...(customPrice ? p.rates : defaultPlan.rates) } }
}

export function useStoragePreferences() {
  const frame = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
  const station = computed(() => session.value?.mode === 'demo' ? demoStation : currentStation)
  const device = useGatewayDevice(station, 'ess1')
  const allowed = computed(() => canOpen('storage') && !platformRouteRestriction('storage') ||
    canOpen('storage-analysis') && !platformRouteRestriction('storage-analysis'))
  const key = computed(() => allowed.value && device.value ? storageKey(frame?.value, session.value) : '')
  // Depend only on the station and the source, never on individual incoming frames.
  const simulation = computed(() => frame?.value?.delivery?.mode === 'simulation')
  const source = computed(() => frame?.value?.delivery)
  const name = computed(() => frame?.value?.site?.name || projectName)
  const scope = computed(() => key.value && canOpen('storage-analysis') && !platformRouteRestriction('storage-analysis')
    ? { source: simulation.value ? 'simulation' : 'ingest' } : undefined)
  const priceScope = computed(() => scope.value && canOpen('tariffs') && !platformRouteRestriction('tariffs') ? {} : undefined)
  const record = useAnalysisSetting<StorageOptions, StorageRecord>('storage-options', scope, decodeStorage)
  const prices = useAnalysisSetting('tariffs', priceScope, decodeTariffRecord)
  const { remote, revision, readOnly } = record
  const local = shallowRef<StorageOptions>()
  const localRaw = ref<string | null>(null)
  const localIssue = ref('')
  const localPrice = shallowRef({ plan:defaultPlan, label:'默认分时电价' })
  const options = computed(() => remote.value ? record.value.value ?? undefined : local.value)
  const raw = computed(() => remote.value ? String(revision.value) : localRaw.value)
  const stationPrice = computed(() => {
    if (!remote.value) return localPrice.value
    const plan = prices.value.value?.plan
    return plan ? { plan, label:'个人分时规则' } : { plan:defaultPlan, label:'默认分时电价' }
  })
  const selectedPrice = computed(() => options.value?.customPrice
    ? { plan: { bands: stationPrice.value.plan.bands, rates: options.value.rates }, label: '储能专用试算电价' }
    : stationPrice.value)
  const problem = computed(() => !remote.value ? localIssue.value : !scope.value ? '' :
    record.warning.value || (prices.warning.value && priceScope.value ? '分时电价 · ' + prices.warning.value : ''))
  const busy = computed(() => record.state.value === 'reading' || record.state.value === 'saving' ||
    prices.state.value === 'reading')
  const unavailable = computed(() => remote.value ? !record.writable.value ||
    (!!priceScope.value && prices.state.value !== 'ready') : !!localIssue.value && localRaw.value === null)
  const legacy = computed(() => remote.value && !unavailable.value && !revision.value ? local.value : undefined)

  function readLocal() {
    localIssue.value = ''
    localRaw.value = null
    local.value = undefined
    if (!key.value || (remote.value && readOnly.value)) return
    try {
      if (!remote.value) localPrice.value = stationTariff()
      localRaw.value = localStorage.getItem(key.value)
      local.value = readOptions(localRaw.value)
    } catch {
      localIssue.value = localRaw.value === null ? '无法读取本机设置，暂用默认参数。' : '已存参数格式无效，暂用默认参数。'
    }
  }
  watch([key, remote, readOnly], readLocal, { immediate:true, flush:'sync' })
  function sync(event: StorageEvent) {
    if (!event.key || event.key === key.value || (!remote.value && event.key === 'huineng.tariffs.v1')) readLocal()
  }
  onMounted(() => window.addEventListener('storage', sync))
  onBeforeUnmount(() => window.removeEventListener('storage', sync))
  async function load() {
    if (busy.value) return false
    readLocal()
    if (!remote.value) return true
    const results = await Promise.all([record.reload(), priceScope.value ? prices.reload() : true])
    return results.every(Boolean)
  }
  async function save(candidate: StorageOptions | null, previous: string | null) {
    if (!key.value || unavailable.value) return '当前储能设置不可写。'
    if (candidate && optionsError(candidate)) return optionsError(candidate)
    if (remote.value) {
      const next = candidate && { ...candidate, rates:candidate.customPrice ? { ...candidate.rates } : null }
      // Non-custom prices follow the current tariff workbook, including later revisions.
      const ok = await record.save(next, Number(previous))
      return ok ? '' : record.warning.value || '请重新读取参数'
    }
    try {
      if (localStorage.getItem(key.value) !== previous) return '其他页面已修改设置，请重新读取后再操作。'
      if (candidate) {
        const clean = readOptions(JSON.stringify(candidate))
        localStorage.setItem(key.value, JSON.stringify(clean))
      } else localStorage.removeItem(key.value)
    } catch { return '本机保存失败，请检查浏览器存储权限与可用空间。' }
    readLocal()
    return problem.value
  }
  return { key, name, device, simulation, source, options, problem, unavailable, raw, stationPrice, selectedPrice,
    save, load, remote, revision, readOnly, busy, legacy, state:record.state }
}
