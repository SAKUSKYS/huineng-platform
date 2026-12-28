import { nextTick } from 'vue'
import type { readLocation } from './navigation'
import { prefersReducedMotion } from './motionPreference'

type Location = ReturnType<typeof readLocation>
let active: { transition: ViewTransition; hash: string } | undefined

// Top-level views have several kinds of navigation (header segments,
// station tabs and section bars). Filters, equipment and periods stay live.
export function changesView(from: Location, to: Location) {
  if (from.route !== to.route || ['screen', 'twin', 'editor', 'example', 'not-found'].includes(to.route)) return false
  const changed = (key: string) => from.query.get(key) !== to.query.get(key)
  return changed('tab') || changed('view') || (to.route === 'load-analysis' && changed('demandView'))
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
  root.removeAttribute('data-section-back')
  root.style.removeProperty('--section-clip')
  window.removeEventListener('pointerdown', stopSectionTransition, true)
  window.removeEventListener('keydown', stopSectionTransition, true)
  window.removeEventListener('wheel', stopSectionTransition, true)
}

// Clip the outgoing pixels to the changing pane. Never copy form controls or
// animate the entire shell, including the live telemetry strip and sidebars.
function changingPane(from: Location, to: Location) {
  const host = document.querySelector('.platform-content:not([inert])')
  if (!host?.firstElementChild) return
  if (from.route !== to.route) {
    const separate = ['screen', 'editor', 'example', 'account-setup', 'not-found']
    if (separate.includes(from.route) || separate.includes(to.route)) return
    return host.getBoundingClientRect()
  }
  if (to.route === 'settings' && from.query.get('tab') !== to.query.get('tab')) {
    const body = host.querySelector('.settings-body')
    if (!body) return
    const rect = body.getBoundingClientRect()
    const page = host.getBoundingClientRect()
    return { top: Math.max(page.top, rect.top), bottom: page.bottom, left: rect.left, right: rect.right }
  }
  if (!changesView(from, to)) return
  const main = host.querySelector(':scope > main')
  if (!main || to.route === 'project-hub') return host.getBoundingClientRect()
  const page = main.getBoundingClientRect()
  const nav = main.querySelector(':scope > :is(.section-tabs, .microgrid-workspace-tabs, .station-monitor-tabs, [role="tablist"])')
  const rect = (nav ?? main.querySelector(':scope > header'))?.getBoundingClientRect()
  if (!rect?.height || rect.top < page.top || rect.bottom >= page.bottom) return page
  return { top: rect.bottom, bottom: page.bottom, left: rect.left, right: rect.right }
}

export function changeSection(from: Location, to: Location, update: () => void) {
  if (active?.hash === to.hash) return
  stopSectionTransition()
  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function' ||
      document.hidden || prefersReducedMotion() || document.querySelector('dialog[open], [aria-modal="true"]')) return update()
  const rect = changingPane(from, to)
  if (!rect || rect.bottom <= rect.top || rect.right <= rect.left) return update()

  const root = document.documentElement
  const clip = [rect.top, innerWidth - rect.right, innerHeight - rect.bottom, rect.left]
  root.style.setProperty('--section-clip', clip.map(n => Math.max(0, Math.round(n)) + 'px').join(' '))
  root.dataset.sectionTransition = 'switch'
  let transition: ViewTransition
  const render = async () => {
    if (window.location.hash !== to.hash) return
    update()
    await nextTick()
    if (active?.transition !== transition) return
    // AsyncPage can render only a comment for the first 160 ms. Keep the old
    // image during that interval without blocking the router or awaiting I/O.
    const panel = document.querySelector(to.route === 'settings' ? '.platform-content .settings-body' : '.platform-content > :first-child')
    if (!panel || !Array.from(panel.children).some(child => child.getClientRects().length) ||
        panel.matches('[aria-busy="true"]') ||
        panel.querySelector(':scope > :is([aria-busy="true"], .energy-empty, .flow-empty, .custom-report-message, .message[role=status])')) {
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
