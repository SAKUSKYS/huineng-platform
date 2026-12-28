import { computed, shallowRef, watch } from 'vue'
import { displayMenuGroups, displayMenuHome, menuVisible } from './menuPreferences'
import type { PageRoute } from './navigation'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { menuHome } from './platformMenu'
import { session } from './session'

const safeRoutes = new Set<PageRoute>([
  'project-hub', 'overview', 'live', 'points', 'twin', 'my-dashboard', 'power-quality', 'solar-monitoring', 'storage', 'microgrid',
  'station-monitoring', 'fire-monitoring', 'equipment-monitoring', 'vision-monitoring',
  'history', 'energy', 'load-analysis', 'metering', 'alarms', 'sites', 'devices', 'asset-management',
])
export const startupOptions = computed(() => [
  { id: 'home', label: '首页', links: [displayMenuHome.value] }, ...displayMenuGroups.value,
].map(group => ({
  id: group.id, label: group.label,
  links: group.links.filter(link => (link.route === menuHome.route || safeRoutes.has(link.route)) && canOpen(link.route) &&
    menuVisible(link.route) && !platformRouteRestriction(link.route)),
})).filter(group => group.links.length))

const storageKey = computed(() => {
  const current = session.value
  if (current?.mode === 'demo') return 'huineng.start-page.v1.demo'
  if (current?.mode === 'authenticated' && current.user) return 'huineng.start-page.v1.account.' + encodeURIComponent(current.user.id)
  return ''
})
const saved = shallowRef<PageRoute>()

function reload() {
  let value: string | null = null
  try { if (storageKey.value) value = window.localStorage.getItem(storageKey.value) } catch { /* Use the default page. */ }
  saved.value = value && (value === menuHome.route || safeRoutes.has(value as PageRoute)) ? value as PageRoute : undefined
}

watch(storageKey, reload, { immediate: true, flush: 'sync' })
window.addEventListener('storage', event => {
  if (event.key === null || event.key === storageKey.value) reload()
})

function isAvailable(route: string | undefined): route is PageRoute {
  return startupOptions.value.some(group => group.links.some(link => link.route === route))
}

// The initial route follows the local project menu, user preferences and module grants.
export const defaultStart = computed(() => startupOptions.value[0]?.links[0])
export const preferredStartRoute = computed(() => isAvailable(saved.value) ? saved.value : undefined)
export const savedStartRouteUnavailable = computed(() => Boolean(saved.value) && !preferredStartRoute.value)

export function saveStartRoute(value: string) {
  if (!storageKey.value || (value && !isAvailable(value))) return false
  saved.value = isAvailable(value) ? value : undefined
  try {
    if (saved.value) window.localStorage.setItem(storageKey.value, saved.value)
    else window.localStorage.removeItem(storageKey.value)
    return true
  } catch { return false }
}
