import sceneRoutes from '../projects/scene-modules.json'
import { project } from './projectProfile'
import type { PageRoute } from './navigation'

export const sceneIds = ['distribution', 'solar', 'storage', 'microgrid'] as const
export type SceneId = typeof sceneIds[number]
export const sceneNames: Record<SceneId, string> = { distribution: '配电', solar: '光伏', storage: '储能', microgrid: '微电网与能碳' }
const available = new Set(project.modules)
export const availableScenes = sceneIds.filter(id => sceneRoutes[id].some(route => available.has(route)))
const requested = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search).get('scenes')?.split(',') ?? []
const scenes = availableScenes.filter(id => requested.includes(id))
export const activeScenes = available.has('project-hub') && scenes.length ? scenes : availableScenes
export const isComposed = activeScenes.length < availableScenes.length

export function includesRoute(route: string, selected: readonly SceneId[]) {
  const scene = sceneIds.find(id => sceneRoutes[id].includes(route))
  return !scene || selected.includes(scene)
}
export function compositionIncludes(route: PageRoute) {
  return !isComposed || includesRoute(route, activeScenes)
}
export function compositionHref(selected: readonly SceneId[], target = 'project-hub') {
  const url = new URL(window.location.href)
  const enabled = availableScenes.filter(id => selected.includes(id))
  if (enabled.length && enabled.length < availableScenes.length) url.searchParams.set('scenes', enabled.join(','))
  else url.searchParams.delete('scenes')
  url.hash = '/' + target
  return url.href
}
