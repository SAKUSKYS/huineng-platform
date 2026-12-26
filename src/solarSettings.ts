import { computed, inject, type Ref } from 'vue'
import type { Telemetry } from './model'
import { currentStation, demoStation, isSolarProject, projectName, stationName } from './projectProfile'
import { session } from './session'
import { plantRating, solarDevices } from './solarFleet'
import { gatewayPlant, solarNumber } from './solarPlant'
import { baselineSolarScheme, solarSchemeLimits, validateSolarScheme } from './solarPerformance'

export type SolarSource = 'simulation' | 'ingest' | 'legacy'
export type SolarOptions = {
  installed: number | ''; hours: number | ''; pr: number | ''; price: number | ''
  scheme: typeof baselineSolarScheme; selfUsed: number; exported: number
}

export function defaultSolarOptions(source?: SolarSource, dc: number | '' = gatewayPlant.dc): SolarOptions {
  return {
    installed: source === 'simulation' ? dc : '', hours: '', pr: '', price: '',
    scheme: { ...baselineSolarScheme }, selfUsed: 0.8, exported: 0.38,
  }
}

export function solarOptionsError(value: SolarOptions, source?: SolarSource, fixedDc: number | '' = gatewayPlant.dc) {
  if (!value || typeof value !== 'object') return '参数格式无效'
  if (source === 'legacy') {
    if (!value.scheme || Object.values(value.scheme).some(n => !Number.isFinite(n)) || !validateSolarScheme(value.scheme)) {
      return '请核对装机容量、交流额定、损耗和角度范围'
    }
    if (![value.selfUsed, value.exported].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) return '电价须在 0 至 100 元/kWh 之间'
  } else {
    const dc = solarSchemeLimits.installedKwp
    if (source === 'simulation' && fixedDc && value.installed !== fixedDc) return '装机容量由网关模型确定'
    if (value.installed !== '' && (!Number.isFinite(value.installed) || value.installed < dc.min || value.installed > dc.max)) {
      return '直流装机须在 0.1 至 100,000 kWp 之间'
    }
    for (const [key, label, limit] of [['hours', '峰值日照', 24], ['pr', '性能比', 100], ['price', '综合电价', 100]] as const) {
      const v = value[key]
      if (v !== '' && (!Number.isFinite(v) || solarNumber(v, limit) == null)) return label + '须在 0 至 ' + limit + ' 之间'
    }
  }
  return ''
}

export function projectedGeneration(capacity: number | undefined, hours: number | string, pr: number | string, actualPr?: number | null) {
  const radiation = solarNumber(hours, 24)
  const performance = pr === '' ? actualPr : solarNumber(pr, 100)
  return radiation == null || !capacity || performance == null || performance < 0 || performance > 100
    ? null : capacity * radiation * performance / 100
}

export function useSolarOptions() {
  const received = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
  const devices = computed(() => solarDevices(received?.value))
  const rating = computed(() => plantRating(devices.value))
  const source = computed<SolarSource | undefined>(() => {
    const frame = received?.value
    if (!frame) return
    if (frame.delivery) return frame.delivery.mode
    if (!isSolarProject && session.value?.mode === 'demo' && !('source' in frame)) return 'legacy'
  })
  const site = computed(() => session.value?.mode === 'demo' ? demoStation : currentStation)
  const label = computed(() => received?.value?.site?.name || stationName)
  const key = computed(() => {
    const frame = received?.value
    const user = session.value?.mode === 'demo' ? 'demo' : session.value?.user?.id && 'user:' + session.value.user.id
    if (!source.value || !user) return
    return 'huineng.solar-estimate.v1.' + JSON.stringify([projectName, frame?.site?.instanceId, frame?.site?.projectId,
      site.value, frame?.site?.id, user, source.value, frame?.delivery?.gatewayId])
  })
  function read() {
    const fallback = defaultSolarOptions(source.value, rating.value.dc ?? '')
    let raw: string | null = null
    try {
      raw = key.value ? localStorage.getItem(key.value) : null
      if (raw === null) return { value: fallback, raw, error: '' }
      const value = JSON.parse(raw) as SolarOptions
      if (solarOptionsError(value, source.value, rating.value.dc ?? '')) return { value: fallback, raw, error: '本机配置无效，已使用默认值。' }
      return { value, raw, error: '' }
    } catch {
      return { value: fallback, raw, error: raw === null ? '读取本机配置失败，请检查浏览器存储。' : '本机配置损坏，可重新保存默认值。' }
    }
  }
  return { key, source, site, label, devices, rating, read, ready: computed(() => Boolean(received?.value)) }
}
