import type { Route } from './navigation'
import { session, type Session } from './session'
import { currentStation } from './projectProfile'
export { currentStation }

const stationRoutes = new Set<Route>([
  'overview', 'screen', 'live', 'points', 'twin', 'model-library', 'my-dashboard', 'history', 'compare', 'energy', 'load-analysis', 'reports', 'daily', 'tariffs',
  'solar-monitoring', 'solar-analysis', 'storage', 'storage-analysis', 'microgrid', 'microgrid-analysis',
  'data-query', 'carbon-analysis',
  'alarms', 'automation', 'workorders', 'inspections', 'inspection-records', 'devices', 'device', 'device-groups', 'asset-management', 'editor', 'example',
  'defects', 'shift-handover', 'workload',
  'device-topology', 'spare-parts',
  'station-monitoring', 'fire-monitoring', 'equipment-monitoring', 'vision-monitoring', 'metering',
])

export function hasCurrentStationAccess(current: Session | undefined = session.value) {
  if (current?.mode === 'demo') return true
  const user = current?.mode === 'authenticated' ? current.user : null
  if (!user) return false
  return user.administrator || user.siteScope === 'all' || user.siteScope === undefined ||
    (Array.isArray(user.siteScope) && user.siteScope.includes(currentStation))
}

export function routeNeedsCurrentStation(route: Route, query?: URLSearchParams) {
  return stationRoutes.has(route) || (route === 'power-quality' && query?.get('mode') === 'site')
}
