import { computed, type Ref } from 'vue'
import { demoWeatherLocation } from './demoWeather'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { renewablesDemoHistory, renewablesDemoSampleTime, renewablesDemoSiteId } from './renewablesDemo'
import { useEnergyFrames } from './useEnergyFrames'
import { currentStation } from './siteScope'
import { useRenewableAssets } from './useRenewableAssets'
import { microgridTotals } from './microgridAnalysis'

export const microgridPeriods = [{ hours: 24, label: '近 24 小时' }, { hours: 168, label: '近 7 天' }] as const

export function useMicrogridWorkspace(example: Ref<boolean>) {
  const directory = useRenewableAssets()
  const query = useMonitorQuery()
  const hours = computed(() => query.value.get('hours') === '168' ? 168 : 24)
  const setHours = (value: number) => updateRouteQuery({ hours: value === 24 ? null : value })
  const siteId = computed(() => directory.demo.value ? renewablesDemoSiteId : currentStation)
  const siteAvailable = computed(() => !query.value.get('site') || query.value.get('site') === siteId.value)
  const siteName = computed(() => !siteAvailable.value ? '站点不可用' : directory.demo.value ? '园区示例站' : '当前采集站')
  const weatherLocation = computed(() => demoWeatherLocation(siteId.value, directory.positions.value.find(position => position.siteId === siteId.value)))
  const enabled = computed(() => directory.demo.value && siteAvailable.value)
  const frames = useEnergyFrames(enabled, weatherLocation, hours)
  const { standalone, current } = frames
  const source = computed(() => example.value ? '示例测算' : frames.source.value)
  const end = computed(() => example.value && current.value ? renewablesDemoSampleTime(current.value.timestamp) : undefined)
  const window = computed(() => end.value === undefined ? frames.window.value :
    { start: end.value - hours.value * 3_600_000, end: end.value })
  const readings = computed(() => end.value === undefined ? frames.readings.value :
    renewablesDemoHistory(window.value, undefined, weatherLocation.value))
  const totals = computed(() => {
    const result = microgridTotals(readings.value, true, window.value)
    return result.duration > 0 ? result : undefined
  })
  const siteAssets = computed(() => directory.assets.value.filter(asset => asset.siteId === siteId.value))
  return { ...directory, hours, setHours, siteId, siteAvailable, siteName, current, window, readings, totals,
    siteAssets, weatherLocation, standalone, source }
}
