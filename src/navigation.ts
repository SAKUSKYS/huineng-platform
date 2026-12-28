import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { changeSection } from './sectionTransition'

const routes = [
  'project-hub', 'overview', 'screen', 'live', 'points', 'twin', 'my-dashboard', 'power-quality', 'history', 'compare', 'energy', 'load-analysis', 'reports', 'daily', 'tariffs',
  'solar-monitoring', 'solar-analysis', 'storage', 'storage-analysis', 'microgrid', 'microgrid-analysis',
  'data-query', 'carbon-analysis', 'defects', 'shift-handover', 'workload',
  'device-topology', 'spare-parts',
  'station-monitoring', 'fire-monitoring', 'equipment-monitoring', 'vision-monitoring', 'metering',
  'alarms', 'notifications', 'automation', 'workorders', 'inspections', 'inspection-records', 'sites', 'devices', 'device', 'device-groups', 'asset-management', 'product-models', 'model-library', 'editor', 'example',
  'account-setup', 'account', 'accounts', 'permission-groups', 'organization', 'audit-records', 'platform-authorization',
  'settings',
] as const
export type PageRoute = (typeof routes)[number]
export type Route = PageRoute | 'not-found'
export function isPageRoute(value: string): value is PageRoute {
  return routes.some(route => route === value)
}
type QueryValues = Record<string, string | number | null | undefined>

export function routeHref(route: PageRoute, params?: URLSearchParams | QueryValues) {
  const query = params instanceof URLSearchParams ? params : new URLSearchParams()
  if (params && !(params instanceof URLSearchParams)) {
    for (const [key, value] of Object.entries(params)) if (value != null) query.set(key, String(value))
  }
  return query.size ? `#/${route}?${query}` : `#/${route}`
}

export function displayHref(query: URLSearchParams) {
  return query.size ? `#/display?${query}` : '#/display'
}

export function readLocation(hash = window.location.hash) {
  const fragment = hash.slice(1)
  const index = fragment.indexOf('?')
  const path = index < 0 ? fragment : fragment.slice(0, index)
  const name = path.replace(/^\//, '').replace(/\/$/, '').toLowerCase()
  // Display uses the existing screen route for all module, account and site checks.
  const display = name === 'display'
  const route: Route = display ? 'screen' : isPageRoute(name) ? name : (name ? 'not-found' : 'overview')
  const query = new URLSearchParams(index < 0 ? '' : fragment.slice(index + 1))
  const href = display ? displayHref(query) : route === 'not-found' ? hash : routeHref(route, query)
  return { hash, route, query, href, display }
}

const currentLocation = shallowRef(readLocation())

function syncLocation() {
  if (currentLocation.value.hash === window.location.hash) return
  const next = readLocation()
  changeSection(currentLocation.value, next, () => {
    if (currentLocation.value.hash !== next.hash) currentLocation.value = next
  })
}

export function useNavigation() {
  // Multiple nested consumers can mount and unmount independently.
  const sync = () => syncLocation()
  onMounted(() => {
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    syncLocation()
  })
  onBeforeUnmount(() => {
    window.removeEventListener('popstate', sync)
    window.removeEventListener('hashchange', sync)
  })
  return currentLocation
}

export function useMonitorQuery(...allowedRoutes: PageRoute[]) {
  const { route, query: initial } = currentLocation.value
  const query = shallowRef(initial)
  watch(currentLocation, (next) => {
    if (allowedRoutes.length ? next.route !== 'not-found' && allowedRoutes.includes(next.route) : next.route === route) query.value = next.query
  }, { flush: 'sync' })
  return query
}

type NavigationOptions = { replace?: boolean; returnTo?: string }

export function navigateTo(href: string, options: NavigationOptions = {}) {
  if (!href.startsWith('#/') || href === window.location.hash) return
  const state = options.replace ? { ...window.history.state } : {}
  if (options.returnTo) state.huinengReturnTo = options.returnTo
  if (options.replace) window.history.replaceState(state, '', href)
  else window.history.pushState(state, '', href)
  syncLocation()
}

export function updateRouteQuery(updates: QueryValues, options?: NavigationOptions) {
  const { route, query, display } = readLocation()
  if (route === 'not-found') return
  for (const [key, value] of Object.entries(updates)) {
    if (value == null) query.delete(key)
    else query.set(key, String(value))
  }
  navigateTo(display ? displayHref(query) : routeHref(route, query), { replace: true, ...options })
}

export function returnHref(value: string | null, ...allowedRoutes: PageRoute[]) {
  if (!value?.startsWith('#/')) return undefined
  const target = readLocation(value)
  if (target.route === 'not-found' || target.route === 'screen') return undefined
  return allowedRoutes.length && !allowedRoutes.includes(target.route) ? undefined : target.href
}

export function isPlainClick(event: MouseEvent) {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

export function followLink(event: MouseEvent, href: string, options?: NavigationOptions) {
  if (!isPlainClick(event)) return
  event.preventDefault()
  navigateTo(href, options)
}

export function followReturn(event: MouseEvent, href: string) {
  if (!isPlainClick(event) || window.history.state?.huinengReturnTo !== href) return
  event.preventDefault()
  window.history.back()
}

export function returnToRoute(href: string) {
  if (window.history.state?.huinengReturnTo === href) window.history.back()
  else navigateTo(href, { replace: true })
}

export function readNavPreference(key: string) {
  try { return window.localStorage.getItem(key) } catch { return null }
}

export function saveNavPreference(key: string, value: string) {
  try { window.localStorage.setItem(key, value) } catch { /* Current controls remain usable without storage. */ }
}
