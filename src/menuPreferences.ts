import { computed, shallowRef, watch } from 'vue'
import type { PageRoute } from './navigation'
import { isMenuRoute, menuEntries, menuHome, type MenuEntry } from './platformMenu'
import { session } from './session'
import { compositionIncludes } from './projectScenes'

export type MenuLayout = {
  groupOrder: string[]
  pageOrder: Record<string, string[]>
  groupNames: Record<string, string>
  pageNames: Record<string, string>
}

const groups = new Map(menuEntries.map(group => [group.id, group]))
const pages = new Map<string, MenuEntry>([menuHome, ...menuEntries.flatMap(group => group.links)].map(link => [link.route, link]))

export function defaultMenuLayout(): MenuLayout {
  return {
    groupOrder: [...groups.keys()],
    pageOrder: Object.fromEntries(menuEntries.map(group => [group.id, group.links.map(link => link.route)])),
    groupNames: {},
    pageNames: {},
  }
}

export function normalizeMenuName(value: unknown) {
  return typeof value === 'string' ? [...value.trim().replace(/\s+/g, ' ')].slice(0, 16).join('').trimEnd() : ''
}

// A saved order may predate new modules or group changes. Only the project defines membership.
function ordered(ids: string[], saved: unknown) {
  if (!Array.isArray(saved)) return ids
  const remaining = new Set(ids)
  return [...saved.filter(id => remaining.delete(id)), ...remaining]
}

function normalizeLayout(value: unknown): MenuLayout {
  const layout = defaultMenuLayout()
  if (!value || typeof value !== 'object') return layout
  const saved = value as Partial<MenuLayout>
  layout.groupOrder = ordered(layout.groupOrder, saved.groupOrder)
  for (const [id, group] of groups) {
    layout.pageOrder[id] = ordered(layout.pageOrder[id], saved.pageOrder?.[id])
    const name = normalizeMenuName(saved.groupNames?.[id])
    if (name && name !== group.label) layout.groupNames[id] = name
  }
  for (const [route, link] of pages) {
    const name = normalizeMenuName(saved.pageNames?.[route])
    if (name && name !== link.label) layout.pageNames[route] = name
  }
  return layout
}

const owner = computed(() => {
  const current = session.value
  if (current?.mode === 'demo') return 'demo'
  if (current?.mode !== 'authenticated' || !current.user?.id) return ''
  // Keep existing account keys, reserving the demo key for demo sessions.
  return current.user.id === 'demo' ? 'account:demo' : encodeURIComponent(current.user.id)
})
const visibilityKey = computed(() => owner.value && `huineng.menu-visibility.v1.${owner.value}`)
const layoutKey = computed(() => owner.value && `huineng.menu-layout.v1.${owner.value}`)
const hidden = shallowRef<ReadonlySet<PageRoute>>(new Set())
const layout = shallowRef(defaultMenuLayout())
export const hiddenMenuRoutes = computed(() => hidden.value)
export const menuLayout = computed(() => layout.value)

function displayLink(link: MenuEntry) {
  return { ...link, originalLabel: link.label, label: layout.value.pageNames[link.route] ?? link.label }
}
export const displayMenuHome = computed(() => displayLink(menuHome))
export const displayMenuGroups = computed(() => layout.value.groupOrder.map(id => {
  const group = groups.get(id)!
  return {
    ...group, originalLabel: group.label, label: layout.value.groupNames[id] ?? group.label,
    links: layout.value.pageOrder[id].map(route => displayLink(pages.get(route)!)),
  }
}))

export function menuVisible(route: PageRoute) {
  return isMenuRoute(route) && !hidden.value.has(route) && compositionIncludes(route)
}

function read(key: string): unknown {
  if (!key) return
  try { return JSON.parse(window.localStorage.getItem(key) ?? 'null') } catch { return }
}

function reload(key: string | null) {
  if (key === null || key === visibilityKey.value) {
    const value = read(visibilityKey.value)
    hidden.value = new Set(Array.isArray(value) ? value.filter(isMenuRoute) : [])
  }
  if (key === null || key === layoutKey.value) layout.value = normalizeLayout(read(layoutKey.value))
}

watch(owner, () => reload(null), { immediate: true, flush: 'sync' })
if (typeof window !== 'undefined') window.addEventListener('storage', event => reload(event.key))

export function saveMenuSettings(routes: ReadonlySet<PageRoute>, next: MenuLayout): boolean {
  if (!owner.value) return false
  hidden.value = new Set([...routes].filter(isMenuRoute))
  layout.value = normalizeLayout(next)
  try {
    if (hidden.value.size) window.localStorage.setItem(visibilityKey.value, JSON.stringify([...hidden.value]))
    else window.localStorage.removeItem(visibilityKey.value)
    const data = JSON.stringify(layout.value)
    if (data === JSON.stringify(defaultMenuLayout())) window.localStorage.removeItem(layoutKey.value)
    else window.localStorage.setItem(layoutKey.value, data)
    return true
  } catch { return false }
}
