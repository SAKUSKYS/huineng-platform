import type { PageRoute, Route } from './navigation'
import { platformPermissionAvailable } from './platformAuthorization'
import { session } from './session'
import { isSpecialist } from './projectProfile'
import { projectRouteEnabled } from './platformMenu'
import { hasCurrentStationAccess, routeNeedsCurrentStation } from './siteScope'

type Permission = 'monitor.view' | 'devices.view' | 'analysis.view' | 'alarms.view' | 'alarms.manage' | 'alarms.configure' | 'devices.control'
  | 'workorders.view' | 'workorders.manage' | 'inspections.view' | 'inspections.manage'
  | 'drawings.view' | 'drawings.edit' | 'drawings.publish' | 'notifications.manage'

const pagePermissions: Partial<Record<PageRoute, readonly Permission[]>> = {
  overview: ['monitor.view'], screen: ['monitor.view'], twin: ['monitor.view'], 'model-library': ['monitor.view', 'devices.view'], 'my-dashboard': ['monitor.view'],
  'solar-monitoring': ['monitor.view'], storage: ['monitor.view'], microgrid: ['monitor.view'],
  'station-monitoring': ['monitor.view'], metering: ['analysis.view'],
  'fire-monitoring': ['monitor.view'], 'equipment-monitoring': ['monitor.view'], 'vision-monitoring': ['monitor.view'],
  'solar-analysis': ['analysis.view'], 'storage-analysis': ['analysis.view'], 'microgrid-analysis': ['analysis.view'],
  'data-query': ['analysis.view'], 'carbon-analysis': ['analysis.view'],
  sites: ['devices.view'], devices: ['devices.view'], device: ['devices.view'], points: ['devices.view'], 'device-groups': ['devices.view'], 'asset-management': ['devices.view'], 'product-models': ['devices.view'],
  'device-topology': ['devices.view'], 'spare-parts': ['devices.view'],
  history: ['analysis.view'], compare: ['analysis.view'], energy: ['analysis.view'], 'load-analysis': ['analysis.view'], reports: ['analysis.view'], daily: ['analysis.view'], tariffs: ['analysis.view'],
  alarms: ['alarms.view'], automation: ['alarms.view'], workorders: ['workorders.view'], inspections: ['inspections.view'], 'inspection-records': ['inspections.view'],
  defects: ['workorders.view'], 'shift-handover': ['workorders.view'], workload: ['workorders.view', 'inspections.view'],
  live: ['drawings.view'], example: ['drawings.view'], editor: ['drawings.edit', 'drawings.publish'],
}

function accountAllows(...permissions: Permission[]) {
  return session.value?.mode === 'demo' || permissions.some(permission => session.value?.user?.permissions.includes(permission))
}

export function allows(...permissions: Permission[]) {
  return permissions.some(permission => accountAllows(permission) && platformPermissionAvailable(permission) &&
    (permission === 'notifications.manage' || hasCurrentStationAccess()))
}

export function hasRoutePermission(route: Route) {
  if (!projectRouteEnabled(route)) return false
  if (import.meta.env.VITE_RADIATION_HOTFIX === '1' && (route === 'defects' || route === 'shift-handover' || route === 'workload')) return false
  if (route === 'power-quality') return accountAllows('devices.view') && accountAllows('monitor.view')
  if (route === 'account-setup') return session.value?.mode === 'demo' && Boolean(session.value.canSetup)
  if (route === 'settings' || route === 'notifications') return session.value?.mode === 'demo' || session.value?.mode === 'authenticated'
  if (route === 'account') return session.value?.mode === 'authenticated'
  if (route === 'project-hub' || route === 'accounts' || route === 'permission-groups' || route === 'organization' || route === 'audit-records' || route === 'platform-authorization') {
    return session.value?.mode === 'demo' || session.value?.user?.administrator === true
  }
  if (route === 'not-found') return true
  const required = pagePermissions[route]
  return Boolean(required && accountAllows(...required))
}

export function canOpen(route: Route) {
  return hasRoutePermission(route) && (!routeNeedsCurrentStation(route) || hasCurrentStationAccess())
}

export function canReadTelemetry() {
  return allows('monitor.view', 'devices.view', 'analysis.view', 'alarms.view', 'workorders.view', 'inspections.view', 'drawings.view')
}

// Embedded trends use the history API's permission contract, independently of menu visibility.
export function canReadHistory() {
  return isSpecialist ? allows('analysis.view') : allows('analysis.view', 'monitor.view', 'devices.view')
}
