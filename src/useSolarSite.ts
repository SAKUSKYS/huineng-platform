import { computed, inject, type Ref } from 'vue'
import type { Telemetry } from './model'
import { solarDevices } from './solarFleet'
import { isSolarProject } from './projectProfile'
import { assetScenario } from './assetManagement'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { currentInventory, currentStation, parkSite } from './siteInventory'
import { hasCurrentStationAccess } from './siteScope'
import { useRenewableAssets } from './useRenewableAssets'
import { renewablesDemoSiteId } from './renewablesDemo'
import { useInventoryBridge } from './useInventoryBridge'

export type SolarPlantView = {
  pvDevice?: string
  pvArea?: 'inverter' | 'grid'
  pvChart?: 'benchmark' | 'acdc' | 'irradiance'
  pvDays?: 1 | 7 | 'rolling'
}

export function useSolarSite(loadDirectory = true) {
  const query = useMonitorQuery()
  const directory = useRenewableAssets(loadDirectory && !isSolarProject)
  const telemetry = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
  const bridge = useInventoryBridge()
  const inventory = computed(() => currentInventory(directory.demo.value, bridge.snapshot.value, []))
  const projects = computed(() => directory.demo.value || hasCurrentStationAccess() ? inventory.value.projects : [])
  const requestedSite = computed(() => query.value.get('site'))
  const project = computed(() => projects.value.find(item => item.id === query.value.get('project')) ??
    projects.value.find(item => inventory.value.sites.some(site => site.id === requestedSite.value && site.projectId === item.id)) ?? projects.value[0])
  const sites = computed(() => inventory.value.sites.filter(site => site.projectId === project.value?.id))
  const site = computed(() => sites.value.find(item => item.id === (requestedSite.value ?? sites.value[0]?.id)))
  const local = computed(() => site.value?.id === (directory.demo.value ? parkSite : currentStation))
  const delivery = computed(() => local.value ? telemetry?.value?.delivery : undefined)
  const usePlant = computed(() => local.value && (isSolarProject || !!delivery.value))
  const inverters = computed(() => {
    if (!usePlant.value) return []
    const frame = telemetry?.value
    // A signed-in enterprise user also sees the gateway's declared PV fleet.
    // Do not infer an inverter from an empty, unrelated point directory.
    const declared = frame?.site?.bindings?.some(b => b.model === 'solar-inverter') ||
      frame?.points.some(p => /^pv\d+\.p$/.test(p.id))
    return directory.demo.value || isSolarProject || delivery.value?.mode === 'ingest' || declared
      ? solarDevices(frame) : []
  })
  const plantView = computed<SolarPlantView>(() => {
    if (!usePlant.value) return {}
    const area = query.value.get('pvArea')
    const chart = query.value.get('pvChart')
    return {
      pvDevice: inverters.value.find(d => d.code === query.value.get('pvDevice'))?.code,
      pvArea: area === 'inverter' || area === 'grid' ? area : undefined,
      pvChart: chart === 'benchmark' || chart === 'acdc' || chart === 'irradiance' ? chart : undefined,
      pvDays: query.value.get('pvDays') === '7' ? 7 : query.value.get('pvDays') === '1' ? 1 :
        query.value.get('pvDays') === 'rolling' ? 'rolling' : undefined,
    }
  })
  // Only the legacy, disconnected example has a synthetic inverter directory.
  const synthetic = computed(() => !usePlant.value && directory.demo.value && site.value?.id === renewablesDemoSiteId &&
    !!telemetry?.value && !('source' in telemetry.value))
  const localAssets = computed(() => directory.assets.value.filter(asset => asset.siteId === site.value?.id &&
    asset.status !== 'retired' && assetScenario(asset.category) === 'solar'))
  const position = computed(() => directory.positions.value.find(row => row.siteId === site.value?.id))
  const resetPlant = { inverter: null, pvDevice: null, pvArea: null, pvChart: null, pvDays: null }
  const changeSite = (id: string) => updateRouteQuery({ site: id, ...resetPlant }, { replace: false })
  function changeProject(id: string) {
    const firstSite = inventory.value.sites.find(site => site.projectId === id)
    updateRouteQuery({ project: id, site: firstSite?.id ?? null, ...resetPlant }, { replace: false })
  }
  return { ...directory, query, projects, project, sites, site, synthetic, localAssets, position, changeSite, changeProject, bridge, usePlant, delivery, plantView, inverters }
}
