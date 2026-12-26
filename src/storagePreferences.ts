import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue'
import type { Telemetry } from './model'
import { currentStation, demoStation, projectName } from './projectProfile'
import { session, type Session } from './session'
import { tariffKinds, type TariffPlan } from './energyCalendar'
import { reference, stationTariff } from './storageOperations'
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

export function useStoragePreferences() {
  const frame = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
  const station = computed(() => session.value?.mode === 'demo' ? demoStation : currentStation)
  const device = useGatewayDevice(station, 'ess1')
  const allowed = computed(() => canOpen('storage') && !platformRouteRestriction('storage') ||
    canOpen('storage-analysis') && !platformRouteRestriction('storage-analysis'))
  const key = computed(() => allowed.value && device.value ? storageKey(frame?.value, session.value) : '')
  const options = shallowRef<StorageOptions>()
  const problem = ref('')
  const raw = ref<string | null>(null)
  const unavailable = ref(false)
  const simulation = computed(() => frame?.value?.delivery?.mode === 'simulation')
  const source = computed(() => frame?.value?.delivery)
  const name = computed(() => frame?.value?.site?.name || projectName)
  const stationPrice = shallowRef(stationTariff())
  const selectedPrice = computed(() => options.value?.customPrice
    ? { plan: { bands: stationPrice.value.plan.bands, rates: options.value.rates }, label: '储能专用试算电价' }
    : stationPrice.value)
  function load() {
    problem.value = ''
    raw.value = null
    options.value = undefined
    unavailable.value = false
    if (!key.value) return
    try {
      raw.value = localStorage.getItem(key.value)
      options.value = readOptions(raw.value)
    } catch {
      unavailable.value = raw.value === null
      problem.value = unavailable.value ? '无法读取本机设置，暂用默认参数。' : '已存参数格式无效，暂用默认参数。'
    }
  }
  watch(key, load, { immediate: true, flush: 'sync' })
  function sync(event: StorageEvent) {
    if (!event.key || event.key === 'huineng.tariffs.v1') stationPrice.value = stationTariff()
    if (!event.key || event.key === key.value) load()
  }
  onMounted(() => window.addEventListener('storage', sync))
  onBeforeUnmount(() => window.removeEventListener('storage', sync))
  function save(candidate: StorageOptions | null, previous: string | null) {
    if (!key.value) return '当前储能数据源不可用。'
    if (candidate && optionsError(candidate)) return optionsError(candidate)
    try {
      if (localStorage.getItem(key.value) !== previous) return '其他页面已修改设置，请重新读取后再操作。'
      if (candidate) {
        const clean = readOptions(JSON.stringify(candidate))
        localStorage.setItem(key.value, JSON.stringify(clean))
      } else localStorage.removeItem(key.value)
    } catch { return '本机保存失败，请检查浏览器存储权限与可用空间。' }
    load()
    return problem.value
  }
  return { key, name, device, simulation, source, options, problem, unavailable, raw, stationPrice, selectedPrice, save, load }
}
