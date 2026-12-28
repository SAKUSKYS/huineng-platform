import type { ObjectDirective } from 'vue'
import type { readLocation } from './navigation'
import { changesView, stopSectionTransition } from './sectionTransition'
import { prefersReducedMotion, subscribeReducedMotion } from './motionPreference'

const easing = 'cubic-bezier(.22, .68, .28, 1)'
const optOut = '[data-route-motion="off"]'
const surfaces = '.business-surface, [data-route-motion="panel"]'
const dataRows = 'tbody > tr:has(th, td):not(:has(td[colspan]:only-child))'
const listRows = '[data-route-motion="row"], .directory-device, .picker-list > label, .tree-branches > button'

type Entry = {
  animations: Animation[]
  observer?: MutationObserver
  deadline?: number
}

const entries = new WeakMap<HTMLElement, Entry>()
const stopListeners = new WeakMap<HTMLElement, () => void>()

function endObservation(entry: Entry) {
  entry.observer?.disconnect()
  window.clearTimeout(entry.deadline)
  entry.observer = undefined
  entry.deadline = undefined
}

function cancelEntry(element: HTMLElement) {
  const entry = entries.get(element)
  if (!entry) return
  endObservation(entry)
  for (const animation of entry.animations) animation.cancel()
  entries.delete(element)
}

function play(entry: Entry, target: HTMLElement, id: string, frames: Keyframe[], duration: number, delay: number) {
  entry.animations.push(target.animate(frames, { id, duration, delay, easing, fill: 'backwards' }))
}

function visibleTargets(page: Element, selector: string, limit: number) {
  const frame = page.getBoundingClientRect()
  const targets: HTMLElement[] = []
  for (const target of page.querySelectorAll<HTMLElement>(selector)) {
    if (target.closest(`${optOut}, dialog, [inert]`)) continue
    const bounds = target.getBoundingClientRect()
    if (bounds.width < 1 || bounds.height < 1 || bounds.bottom <= frame.top || bounds.top >= frame.bottom ||
      bounds.left >= frame.right || bounds.right <= frame.left) continue
    targets.push(target)
    if (targets.length === limit) break
  }
  return targets
}

function enterContent(host: HTMLElement, entry: Entry) {
  const page = host.firstElementChild
  if (!page || page.matches('.async-page-status')) return false
  if (page.matches(optOut)) return true

  // Keep the header and table geometry steady. Do not wait for a later poll to animate rows.
  const panels = visibleTargets(page, surfaces, 8).filter(panel => !panel.parentElement?.closest(surfaces)).slice(0, 4)
  for (const panel of panels) play(entry, panel, 'route-panel', [
    { opacity: .66 }, { opacity: 1 },
  ], 285, 0)
  const table = visibleTargets(page, dataRows, 5)
  const rows = table.length ? table : visibleTargets(page, listRows, 4)
  rows.forEach((row, index) => play(entry, row, 'route-row', [
    { opacity: .9 }, { opacity: 1 },
  ], 190, index * 12))
  return true
}

function watchForContent(entry: Entry, root: Element, ready: () => boolean, milliseconds: number) {
  const observer = new MutationObserver(() => {
    if (!ready()) return
    observer.disconnect()
    window.clearTimeout(deadline)
  })
  const deadline = window.setTimeout(() => observer.disconnect(), milliseconds)
  entry.observer = observer
  entry.deadline = deadline
  observer.observe(root, { childList: true })
}

type TabPosition = { group: string | null; index: number; x: number; y: number; width: number }
const previousTabs = new WeakMap<HTMLElement, TabPosition>()
const activeTab = '.section-tabs > [aria-current="page"]'

function tabPosition(tab: HTMLElement, moving = false): TabPosition {
  const nav = tab.parentElement!
  const box = tab.getBoundingClientRect()
  const transform = moving ? getComputedStyle(tab, '::after').transform : 'none'
  const matrix = transform === 'none' ? null : new DOMMatrixReadOnly(transform)
  return {
    group: nav.getAttribute('aria-label'), index: Array.prototype.indexOf.call(nav.children, tab),
    x: box.x + (matrix?.e ?? 0), y: box.y, width: box.width * (matrix?.a ?? 1),
  }
}

function revealSection(entry: Entry, page: HTMLElement, backwards: boolean) {
  const seen = new WeakSet<HTMLElement>()
  const selector = ':scope > .section-tabs ~ :not(nav, header, dialog, iframe, script, style, .energy-toolbar, [role="alert"], [role="status"], [aria-busy="true"])'
  const reveal = () => {
    const frame = page.getBoundingClientRect()
    for (const part of page.querySelectorAll<HTMLElement>(selector)) {
      if (seen.has(part) || part.matches(optOut) || part.closest('[inert]')) continue
      const box = part.getBoundingClientRect()
      if (!box.height || !box.width || box.bottom <= frame.top || box.top >= frame.bottom) continue
      seen.add(part)
      // The outgoing layer covers the start of this motion in browsers with View Transitions.
      // Older browsers only animate the incoming content. No horizontal scroll or layout shift.
      const covered = document.documentElement.hasAttribute('data-section-transition')
      play(entry, part, 'section-body', [
        { opacity: covered ? .68 : .32, translate: '0 ' + (backwards ? '-6px' : '6px') },
        { opacity: 1, translate: '0 0' },
      ], 235, 0)
    }
  }
  reveal()
  // Some sections replace a single loading message with several siblings once history arrives.
  const busy = () => page.matches('[aria-busy="true"]') || !!page.querySelector(':scope > [aria-busy="true"]')
  const waiting = busy()
  entry.observer = new MutationObserver(() => {
    reveal()
    if (waiting && !busy()) endObservation(entry)
  })
  const attributes = { attributes: true, attributeFilter: ['aria-busy'] }
  entry.observer.observe(page, { childList: true, ...attributes })
  // Billing sections keep their root and only change aria-busy when the values arrive.
  for (const child of page.querySelectorAll(':scope > [aria-busy="true"]')) entry.observer.observe(child, attributes)
  entry.deadline = window.setTimeout(() => endObservation(entry), waiting ? 3000 : 420)
}

function switchSettings(host: HTMLElement, from: string, to: string) {
  const body = host.querySelector<HTMLElement>('.settings-body')
  if (!body) return
  cancelEntry(host)
  const links = Array.from(host.querySelectorAll<HTMLAnchorElement>('.settings-sections a'))
  const position = (key: string) => links.findIndex(link =>
    (new URLSearchParams(link.hash.split('?')[1]).get('tab') || 'appearance') === key)
  const backwards = position(to) < position(from)
  const offset = backwards ? '-12px' : '12px'
  const root = document.documentElement
  if (root.hasAttribute('data-section-transition')) root.toggleAttribute('data-section-back', backwards)
  const entry: Entry = { animations: [] }
  entries.set(host, entry)
  const reveal = () => {
    // Previously visited settings can stay mounted with v-show. Wait for
    // the newly selected pane, ignoring hidden drafts and loading messages.
    const visible = Array.from(body.children).some(child =>
      !child.matches('.async-page-status[aria-busy="true"]') && child.getClientRects().length)
    if (!visible) return false
    const covered = document.documentElement.hasAttribute('data-section-transition')
    play(entry, body, 'settings-body', [
      { opacity: covered ? .74 : .42, translate: '0 ' + offset },
      { opacity: 1, translate: '0 0' },
    ], 310, 0)
    return true
  }
  if (!reveal()) watchForContent(entry, body, reveal, 3000)
}

function switchSection(host: HTMLElement, previous: TabPosition) {
  const tab = host.querySelector<HTMLElement>(activeTab)
  if (!tab) return
  const current = tabPosition(tab)
  if (current.group !== previous.group || current.index === previous.index || !current.width) return
  cancelEntry(host)
  const entry: Entry = { animations: [] }
  entries.set(host, entry)
  if (typeof KeyframeEffect !== 'undefined' && 'pseudoElement' in KeyframeEffect.prototype) {
    const from = Math.abs(previous.y - current.y) < 2
      ? 'translateX(' + (previous.x - current.x) + 'px) scaleX(' + (previous.width / current.width) + ')'
      : 'scaleX(.25)'
    entry.animations.push(tab.animate([{ transform: from }, { transform: 'none' }], {
      id: 'section-indicator', pseudoElement: '::after', duration: 210, easing,
    }))
  }
  revealSection(entry, tab.parentElement!.parentElement!, current.index < previous.index)
}

export const pageMotion: ObjectDirective<HTMLElement, ReturnType<typeof readLocation>> = {
  mounted(element) {
    stopListeners.set(element, subscribeReducedMotion(() => {
      stopSectionTransition()
      cancelEntry(element)
    }))
  },
  beforeUpdate(element, { value, oldValue }) {
    if (value === oldValue || value.route !== oldValue?.route || prefersReducedMotion()) return
    const tab = element.querySelector<HTMLElement>(activeTab)
    if (tab) previousTabs.set(element, tabPosition(tab, true))
  },
  updated(element, { value, oldValue }) {
    if (value === oldValue) return
    const previous = previousTabs.get(element)
    previousTabs.delete(element)
    if (value.route === oldValue?.route) {
      if (prefersReducedMotion()) return
      if (value.route === 'settings') {
        const from = oldValue.query.get('tab') || 'appearance'
        const to = value.query.get('tab') || 'appearance'
        if (from !== to) switchSettings(element, from, to)
      } else if (previous) switchSection(element, previous)
      else if (changesView(oldValue, value) && !document.documentElement.hasAttribute('data-section-transition')) {
        cancelEntry(element)
        const entry: Entry = { animations: [] }
        entries.set(element, entry)
        for (const panel of element.querySelectorAll<HTMLElement>(':scope > main > :not(header, nav, dialog, [role="tablist"], .microgrid-workspace-tabs, .station-monitor-tabs)')) {
          if (panel.matches(optOut) || !panel.getClientRects().length) continue
          play(entry, panel, 'workspace-view', [{ opacity: .45 }, { opacity: 1 }], 250, 0)
        }
      }
      return
    }
    cancelEntry(element)
    if (prefersReducedMotion() || value.route === 'screen' || oldValue?.route === 'screen') return

    const entry: Entry = { animations: [] }
    entries.set(element, entry)
    if (!enterContent(element, entry)) watchForContent(entry, element, () => enterContent(element, entry), 3000)
  },
  beforeUnmount(element) {
    stopSectionTransition()
    cancelEntry(element)
    previousTabs.delete(element)
    stopListeners.get(element)?.()
    stopListeners.delete(element)
  },
}
