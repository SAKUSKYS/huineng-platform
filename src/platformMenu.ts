import { Activity, Bell, ChartNoAxesCombined, PencilRuler, Server, Shield, Sun, Gauge, ClipboardCheck } from 'lucide-vue-next'
import catalog from '../provider/site/customer-page-catalog.json'
import { project } from './projectProfile'
import { isPageRoute, type PageRoute, type Route } from './navigation'
export { isDistributionProject, projectName } from './projectProfile'

export const isEnterpriseHome = project.home === 'project-hub'
export type MenuEntry = { route: PageRoute; label: string; related?: readonly Route[] }

const icons: Partial<Record<string, typeof Activity>> = {
  renewable: Sun, resource: Gauge, shifts: ClipboardCheck,
  monitor: Activity, analysis: ChartNoAxesCombined, operations: Bell,
  devices: Server, system: Shield, diagrams: PencilRuler,
}
const pagesById = new Map(catalog.pages.map(page => [page.id, page]))
const entries = project.modules.map<MenuEntry>(route => {
  const page = pagesById.get(route)
  if (!page || page.legacy) throw new Error(`项目引用了未知模块 ${route}。`)
  const { id, displayName, related } = page
  if (!isPageRoute(id)) throw new Error(`目录引用了未知路由 ${id}。`)
  return { route: id, label: isEnterpriseHome && id === project.home ? '企业总览' : displayName, related: related?.filter(isPageRoute) }
})

export const menuHome = entries.find(entry => entry.route === project.home)!
const enabled = new Set<Route>(entries.flatMap(item => [item.route, ...item.related ?? []]))
export function projectRouteEnabled(route: Route) {
  return enabled.has(route) || ['account', 'settings', 'notifications', 'not-found'].includes(route)
}
const businessGroups = [
  { id: 'renewable', label: '光储与微网', pages: ['solar-monitoring', 'solar-analysis', 'storage', 'storage-analysis', 'microgrid', 'microgrid-analysis'] },
  { id: 'resource', label: '用能与碳排', pages: ['energy', 'load-analysis', 'metering', 'tariffs', 'carbon-analysis'] },
  { id: 'shifts', label: '巡检与值班', pages: ['inspections', 'inspection-records', 'shift-handover', 'workload'] },
]
const grouping = isEnterpriseHome ? catalog.groups.flatMap(group => {
  if (group.id === 'monitor') return [group, businessGroups[0]!, businessGroups[1]!]
  if (group.id === 'operations') return [group, businessGroups[2]!]
  return [group]
}) : catalog.groups
export const menuEntries = grouping.flatMap(group => {
  const icon = icons[group.id]
  const links = entries.filter(entry => {
    if (entry === menuHome) return false
    const custom = isEnterpriseHome && businessGroups.find(item => item.pages.includes(entry.route))
    if (custom) return group.id === custom.id
    const original = pagesById.get(entry.route)?.group
    return (original === 'home' ? 'monitor' : original) === group.id
  })
  const order = businessGroups.find(item => item.id === group.id)?.pages
  if (order) links.sort((a,b) => order.indexOf(a.route) - order.indexOf(b.route))
  return icon && links.length ? [{ ...group, icon, links }] : []
})

const menuRoutes = new Set<string>(entries.map(entry => entry.route))
export function isMenuRoute(value: unknown): value is PageRoute {
  return typeof value === 'string' && menuRoutes.has(value)
}

export function menuRouteModule(route: Route) {
  return pagesById.get(route)?.module
}

export const menuTemplates = catalog.templates.flatMap(template => {
  // A partial preset could hide most of the menu while offering none of its named features.
  const routes = template.routeIds ?? [...menuRoutes]
  if (template.routeIds && routes.length === menuRoutes.size) return []
  return routes.every(isMenuRoute) ? [{ id: template.id, routes: new Set(routes) }] : []
})
