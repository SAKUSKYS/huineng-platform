import { computed, shallowRef, watch } from 'vue'
import type { PageRoute } from './navigation'
import { isMenuRoute } from './platformMenu'
import { session } from './session'
import { compositionIncludes } from './projectScenes'

const owner = computed(() => {
  const current = session.value
  return current?.mode === 'demo' ? 'demo' : current?.mode === 'authenticated' ? current.user?.id : undefined
})
const storageKey = computed(() => owner.value ? `huineng.menu-visibility.v1.${encodeURIComponent(owner.value)}` : '')
const hidden = shallowRef<ReadonlySet<PageRoute>>(new Set())
export const hiddenMenuRoutes = computed(() => hidden.value)

export function menuVisible(route: PageRoute) {
  return isMenuRoute(route) && !hidden.value.has(route) && compositionIncludes(route)
}

function read(key: string) {
  if (!key) return new Set<PageRoute>()
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]')
    return new Set<PageRoute>(Array.isArray(value) ? value.filter(isMenuRoute) : [])
  } catch { return new Set<PageRoute>() }
}

watch(storageKey, key => { hidden.value = read(key) }, { immediate: true, flush: 'sync' })
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (event.key === null || event.key === storageKey.value) hidden.value = read(storageKey.value)
})

export function saveMenuVisibility(routes: ReadonlySet<PageRoute>) {
  const key = storageKey.value
  if (!key) return false
  hidden.value = new Set([...routes].filter(isMenuRoute))
  try {
    if (hidden.value.size) window.localStorage.setItem(key, JSON.stringify([...hidden.value]))
    else window.localStorage.removeItem(key)
    return true
  } catch { return false }
}
