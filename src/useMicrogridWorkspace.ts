import { computed, inject, type Ref } from 'vue'
import { demoWeatherLocation } from './demoWeather'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { renewablesDemoSiteId } from './renewablesDemo'
import { useEnergyFrames } from './useEnergyFrames'
import { currentStation, hasCurrentStationAccess } from './siteScope'
import { canReadHistory } from './permissions'
import type { Telemetry } from './model'
import { session } from './session'
import { usableFrame } from './microgridDispatchPlan'
import { useRenewableAssets } from './useRenewableAssets'
import { microgridTotals } from './microgridAnalysis'

export const microgridPeriods = [{ hours: 24, label: '近 24 小时' }, { hours: 168, label: '近 7 天' }] as const

export function useMicrogridWorkspace() {
  const directory = useRenewableAssets()
  const frame = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
  const query = useMonitorQuery()
  const hours = computed(() => query.value.get('hours') === '168' ? 168 : 24)
  const setHours = (value: number) => updateRouteQuery({ hours: value === 24 ? null : value })
  const siteId = computed(() => directory.demo.value ? renewablesDemoSiteId : currentStation)
  const siteAvailable = computed(() => !query.value.get('site') || query.value.get('site') === siteId.value)
  const siteName = computed(() => !siteAvailable.value ? '站点不可用' : directory.demo.value ? '园区配电站' : '当前采集站')
  const weatherLocation = computed(() => demoWeatherLocation(siteId.value, directory.positions.value.find(position => position.siteId === siteId.value)))
  const enabled = computed(() => {
    if (!siteAvailable.value || !hasCurrentStationAccess() || !canReadHistory()) return false
    const current = frame?.value
    if (!current?.delivery) return directory.demo.value
    return Boolean(current.delivery.mode === 'simulation' && current.delivery.gatewayId &&
      !current.delivery.channels?.length && current.energy && usableFrame(current.energy) &&
      current.energy.timestamp === current.timestamp)
  })
  const frames = useEnergyFrames(enabled, weatherLocation, hours)
  const { standalone, current, source, window, readings } = frames
  const account = computed(() => {
    const user = session.value
    const current = frame?.value
    if (!hasCurrentStationAccess() || !canReadHistory()) return ''
    if (standalone.value && directory.demo.value) return 'standalone'
    if (!current?.delivery?.gatewayId) return ''
    const owner = user?.mode === 'authenticated' ? user.user?.id : directory.demo.value ? 'demo' : undefined
    return owner ? JSON.stringify([current.site?.projectId,current.site?.instanceId,siteId.value,
      current.delivery.gatewayId,current.delivery.mode,owner]) : ''
  })
  const totals = computed(() => {
    const result = microgridTotals(readings.value, true, window.value)
    return result.duration > 0 ? result : undefined
  })
  const siteAssets = computed(() => directory.assets.value.filter(asset => asset.siteId === siteId.value))
  return { ...directory, hours, setHours, siteId, siteAvailable, siteName, current, window, readings, totals,
    siteAssets, weatherLocation, standalone, source, account }
}
