import { nextTick } from 'vue'
import type { readLocation } from './navigation'
import { prefersReducedMotion } from './motionPreference'
import { exitParts, nestedPane, type Scope } from './contentMotion'

type Location = ReturnType<typeof readLocation>
let active: { transition: ViewTransition; hash: string; release: () => void } | undefined
let hold: number | undefined
let fallback: { hash: string; finish: () => void } | undefined

export function contentReady() {
  if (hold === undefined) return
  window.clearTimeout(hold)
  hold = undefined
  if (active) document.documentElement.dataset.sectionTransition = 'switch'
}

// Top-level views have several kinds of navigation (header segments,
// station tabs and section bars). Filters, equipment and periods stay live.
export function changesView(from: Location, to: Location) {
  if (from.route !== to.route || ['screen', 'twin', 'editor', 'example', 'not-found'].includes(to.route)) return false
  const changed = (key: string) => from.query.get(key) !== to.query.get(key)
  return changed('tab') || changed('view') || (to.route === 'load-analysis' && changed('demandView'))
}

export function stopSectionTransition() {
  fallback?.finish()
  if (!active) return
  active.release()
  active.transition.skipTransition()
  active = undefined
  clearSnapshot()
}

// Older WebViews have Web Animations but cannot snapshot. Soften the current
// panels briefly, without cloning live inputs or keeping two Vue pages mounted.
function leaveInPlace(parts: HTMLElement[], hash: string, update: () => void) {
  if (!parts.length || typeof parts[0].animate !== 'function') return update()
  const animations = parts.map(part => part.animate([{ opacity: 1, scale: '1' }, { opacity: .32, scale: '.95' }], {
    id: 'component-out', duration: 130, easing: 'cubic-bezier(.4,0,.64,1)', fill: 'forwards',
  }))
  function finish() {
    if (fallback?.finish !== finish) return
    fallback = undefined
    window.clearTimeout(deadline)
    for (const anim of animations) anim.cancel()
    if (window.location.hash === hash) update()
  }
  // The animation timeline can stop if the tab goes into the background.
  const deadline = window.setTimeout(finish, 155)
  fallback = { hash, finish }
  Promise.all(animations.map(a => a.finished)).then(finish, finish)
}

function clearSnapshot() {
  contentReady()
  const root = document.documentElement
  root.removeAttribute('data-section-transition')
  root.style.removeProperty('--section-clip')
  root.style.removeProperty('--section-exit-x')
  window.removeEventListener('pointerdown', stopSectionTransition, true)
  window.removeEventListener('keydown', stopSectionTransition, true)
  window.removeEventListener('wheel', stopSectionTransition, true)
}

// Name only the outgoing components, for one capture. A saved settings
// form may be re-used by Vue on the next visit, so restore it before patching.
function captureParts(parts: HTMLElement[]) {
  const restore = parts.map((el, index) => {
    const before = el.style.getPropertyValue('view-transition-name')
    el.style.setProperty('view-transition-name', 'hn-leave-' + index)
    return () => el.style.setProperty('view-transition-name', before)
  })
  return () => { for (const reset of restore.splice(0)) reset() }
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
  const main = host.querySelector<HTMLElement>(':scope > main')
  if (!main || to.route === 'project-hub') return host.getBoundingClientRect()
  const page = main.getBoundingClientRect()
  const pane = nestedPane(main)
  if (pane) {
    const box = pane.getBoundingClientRect()
    return { left: Math.max(page.left, box.left), right: Math.min(page.right, box.right),
      top: Math.max(page.top, box.top), bottom: Math.min(page.bottom, box.bottom) }
  }
  const nav = main.querySelector(':scope > :is(.section-tabs, .microgrid-workspace-tabs, .station-monitor-tabs, .carbon-controls, .metering-controls, [role="tablist"])')
  const rect = (nav ?? main.querySelector(':scope > header'))?.getBoundingClientRect()
  if (!rect?.height || rect.top < page.top || rect.bottom >= page.bottom) return page
  return { top: rect.bottom, bottom: page.bottom, left: rect.left, right: rect.right }
}

export function changeSection(from: Location, to: Location, update: () => void) {
  if (active?.hash === to.hash || fallback?.hash === to.hash) return
  stopSectionTransition()
  if (typeof document === 'undefined' ||
      document.hidden || prefersReducedMotion() || document.querySelector('dialog[open], [aria-modal="true"]')) return update()
  const rect = changingPane(from, to)
  if (!rect || rect.bottom <= rect.top || rect.right <= rect.left) return update()

  const root = document.documentElement
  const scope: Scope = from.route !== to.route ? 'route' : to.route === 'settings' ? 'settings' : 'section'
  const page = document.querySelector<HTMLElement>(scope === 'settings'
    ? '.platform-content .settings-body' : '.platform-content > main')
  const parts = page ? exitParts(page, scope, rect) : []
  if (typeof document.startViewTransition !== 'function') return leaveInPlace(parts, to.hash, update)
  const release = captureParts(parts)
  const clip = [rect.top, innerWidth - rect.right, innerHeight - rect.bottom, rect.left]
  root.style.setProperty('--section-clip', clip.map(n => Math.max(0, Math.round(n)) + 'px').join(' '))
  root.dataset.sectionTransition = 'switch'
  let transition: ViewTransition
  const render = async () => {
    release()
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
      hold = window.setTimeout(contentReady, 160)
    }
  }
  try {
    transition = document.startViewTransition(render)
  } catch {
    release()
    clearSnapshot()
    return update()
  }
  active = { transition, hash: to.hash, release }
  window.addEventListener('pointerdown', stopSectionTransition, true)
  window.addEventListener('keydown', stopSectionTransition, true)
  window.addEventListener('wheel', stopSectionTransition, { capture: true, passive: true })
  // A skipped transition still runs its update callback, including rapid back/forward.
  transition.ready.catch(() => {})
  const finish = () => {
    release()
    if (active?.transition === transition) {
      active = undefined
      clearSnapshot()
    }
  }
  transition.finished.then(finish, finish)
}
