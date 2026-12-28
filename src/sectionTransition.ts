import { nextTick } from 'vue'
import type { readLocation } from './navigation'
import { prefersReducedMotion } from './motionPreference'

type Location = ReturnType<typeof readLocation>
let active: { transition: ViewTransition; hash: string } | undefined

function switched(from: Location, to: Location) {
  if (from.route !== to.route) return false
  const changed = (key: string) => from.query.get(key) !== to.query.get(key)
  switch (to.route) {
    case 'load-analysis': return changed('tab') || changed('demandView')
    case 'workorders':
    case 'automation': return changed('tab')
    case 'energy':
    case 'tariffs':
    case 'reports':
    case 'alarms': return changed('view')
    default: return false
  }
}

export function stopSectionTransition() {
  if (!active) return
  active.transition.skipTransition()
  active = undefined
  clearSnapshot()
}

function clearSnapshot() {
  const root = document.documentElement
  root.removeAttribute('data-section-transition')
  root.style.removeProperty('--section-clip')
  window.removeEventListener('pointerdown', stopSectionTransition, true)
  window.removeEventListener('keydown', stopSectionTransition, true)
  window.removeEventListener('wheel', stopSectionTransition, true)
}

// Only the pixels below the tabs crossfade. Never retain or clone outgoing controls.
// Do not wait for a request in the update callback: the header stays interactive.
export function changeSection(from: Location, to: Location, update: () => void) {
  if (active?.hash === to.hash) return
  stopSectionTransition()
  if (!switched(from, to) || typeof document === 'undefined' || typeof document.startViewTransition !== 'function' ||
      document.hidden || prefersReducedMotion() || document.querySelector('dialog[open]')) return update()
  const nav = document.querySelector('.platform-content:not([inert]) > main > .section-tabs')
  if (!nav) return update()
  const rect = nav.getBoundingClientRect()
  const page = nav.parentElement!.getBoundingClientRect()
  if (rect.top < page.top || rect.bottom >= page.bottom) return update()

  const root = document.documentElement
  const clip = [rect.bottom, innerWidth - rect.right, innerHeight - page.bottom, rect.left]
  root.style.setProperty('--section-clip', clip.map(n => Math.max(0, Math.round(n)) + 'px').join(' '))
  root.dataset.sectionTransition = 'switch'
  let transition: ViewTransition
  const render = async () => {
    if (window.location.hash !== to.hash) return
    update()
    await nextTick()
    if (active?.transition !== transition) return
    const panel = document.querySelector('.platform-content > main')
    if (panel?.matches('[aria-busy="true"]') ||
        panel?.querySelector(':scope > :is([aria-busy="true"], .energy-empty, .flow-empty, .custom-report-message, .message[role=status])')) {
      root.dataset.sectionTransition = 'loading'
    }
  }
  try {
    transition = document.startViewTransition(render)
  } catch {
    clearSnapshot()
    return update()
  }
  active = { transition, hash: to.hash }
  window.addEventListener('pointerdown', stopSectionTransition, true)
  window.addEventListener('keydown', stopSectionTransition, true)
  window.addEventListener('wheel', stopSectionTransition, { capture: true, passive: true })
  // A skipped transition still runs its update callback, including rapid back/forward.
  transition.ready.catch(() => {})
  const finish = () => {
    if (active?.transition === transition) {
      active = undefined
      clearSnapshot()
    }
  }
  transition.finished.then(finish, finish)
}
