import { nextTick, type ObjectDirective } from 'vue'
import type { readLocation } from './navigation'
import { changesView, contentReady, stopSectionTransition } from './sectionTransition'
import { contentParts, inFrame, nestedPane, type Scope } from './contentMotion'
import { prefersReducedMotion, subscribeReducedMotion } from './motionPreference'

const easing = 'cubic-bezier(.2, .76, .24, 1)'
const activeTab = '.section-tabs > [aria-current="page"]'
const dataRows = 'tbody > tr:not(:has(td[colspan]:only-child))'
const listRows = '[data-route-motion="row"], .directory-device, .picker-list > label, .tree-branches > button, .preview .reading, .menu-workspace .page-row, .preference-grid > section > label, .appearance-shapes > label'
type Entry = {
  animations: Set<Animation>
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

function play(entry: Entry, target: HTMLElement, id: string, frames: Keyframe[], duration: number,
  delay: number, pseudoElement?: string) {
  const animation = target.animate(frames, { id, duration, delay, easing, fill: 'backwards', pseudoElement })
  entry.animations.add(animation)
  const release = () => entry.animations.delete(animation)
  animation.finished.then(release, release)
}

// Keep the native hit area and the layout of the table, filters and titles.
// Nested details settle slightly later than their parent, never one timer per cell.
function enterContent(host: HTMLElement, entry: Entry, scope: Scope) {
  const seen = new WeakSet<HTMLElement>()
  const covered = document.documentElement.hasAttribute('data-section-transition')
  const start = covered ? 54 : 0
  const groupId = { route: 'route-panel', settings: 'settings-body', section: 'section-body' }[scope]
  let rowsPlayed = false
  function reveal(page: HTMLElement) {
    const { roots, parts, frame } = contentParts(page, scope)
    roots.forEach((panel, index) => {
      if (seen.has(panel)) return
      seen.add(panel)
      const steady = parts.some(part => panel.contains(part)) ||
        panel.querySelector('header, h1, h2, table, canvas, [data-route-motion=off]') || panel.matches('.settings-body')
      const frames = steady ? [{ opacity: .32 }, { opacity: 1 }] : [
        { opacity: .15, scale: '.985' }, { opacity: 1, scale: '1' },
      ]
      play(entry, panel, groupId, frames, 254, start + Math.min(index, 4) * 13)
    })
    parts.forEach((part, index) => {
      if (seen.has(part)) return
      seen.add(part)
      const pinned = part.querySelector('h1, h2, table, canvas, [data-route-motion=off]') || part.matches('[role=region], footer')
      const frames = pinned ? [{ opacity: .38 }, { opacity: 1 }] : [
        { opacity: .26, scale: '.981' }, { opacity: 1, scale: '1' },
      ]
      play(entry, part, 'component-in', frames, 234, start + 14 + Math.min(index, 5) * 11)
    })
    if (rowsPlayed || !roots.length) return roots.length
    const rows: HTMLElement[] = []
    for (const row of page.querySelectorAll<HTMLElement>(dataRows + ', ' + listRows)) {
      if (row.closest('dialog, nav, [data-route-motion=off], [hidden], [inert], [aria-busy=true]') ||
          !roots.some(root => root.contains(row)) || !inFrame(row, frame)) continue
      rows.push(row)
      if (rows.length === 32) break
    }
    // Keep the whole visible list in one short wave, even on a tall display.
    const step = Math.min(16, 64 / Math.max(1, rows.length - 1))
    rows.forEach((row, i) => play(entry, row, 'route-row', [{ opacity: .26 }, { opacity: 1 }],
      210, start + 30 + Math.round(i * step)))
    rowsPlayed = rows.length > 0
    return roots.length
  }

  // Observe only the page boundary and known loading placeholders. A live
  // value change, filter or a newly received table row must not start a reveal.
  const inspect = () => {
    if (document.hidden || prefersReducedMotion() || entries.get(host) !== entry) return endObservation(entry)
    const page = host.querySelector<HTMLElement>(scope === 'settings' ? '.settings-body' : ':scope > main')
    if (!page || page.matches('.async-page-status')) return
    if (page.matches('[data-route-motion=off]')) return endObservation(entry)
    const count = reveal(page)
    const pending = Array.from(page.querySelectorAll(':scope > [aria-busy=true]'))
    const pane = scope === 'section' && nestedPane(page)
    if (pane && pane.matches('[aria-busy=true]')) pending.push(pane)
    if (count && !pending.length && !page.matches('[aria-busy=true]') &&
        !page.querySelector(':scope > :is(.energy-empty, .flow-empty, .message[role=status], .custom-report-message, .group-empty[role=status])')) {
      contentReady()
      return endObservation(entry)
    }
    const attributes = { attributes: true, attributeFilter: ['aria-busy'] }
    entry.observer?.observe(page, { childList: true, ...attributes })
    for (const busy of pending) entry.observer?.observe(busy, attributes)
  }
  entry.observer = new MutationObserver(inspect)
  entry.observer.observe(host, { childList: true })
  entry.deadline = window.setTimeout(() => endObservation(entry), 3000)
  inspect()
}

type TabPosition = { group: string | null; index: number; x: number; y: number; width: number }
const previousTabs = new WeakMap<HTMLElement, TabPosition>()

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

function switchIndicator(entry: Entry, tab: HTMLElement, previous: TabPosition) {
  const current = tabPosition(tab)
  if (current.group !== previous.group || current.index === previous.index || !current.width) return
  if (typeof KeyframeEffect !== 'undefined' && 'pseudoElement' in KeyframeEffect.prototype) {
    const from = Math.abs(previous.y - current.y) < 2
      ? 'translateX(' + (previous.x - current.x) + 'px) scaleX(' + (previous.width / current.width) + ')'
      : 'scaleX(.25)'
    play(entry, tab, 'section-indicator', [{ transform: from }, { transform: 'none' }], 210, 0, '::after')
  }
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
    if (value === oldValue || !oldValue) return
    const previous = previousTabs.get(element)
    previousTabs.delete(element)
    const route = value.route !== oldValue.route
    const tab = previous && element.querySelector<HTMLElement>(activeTab)
    const changedTab = tab && tabPosition(tab).index !== previous.index
    if (!route && !changedTab && !changesView(oldValue, value)) return
    cancelEntry(element)
    if (document.hidden || prefersReducedMotion() || value.route === 'screen' || oldValue.route === 'screen' ||
        typeof element.animate !== 'function') return
    const entry: Entry = { animations: new Set() }
    entries.set(element, entry)
    if (!route && previous && tab) switchIndicator(entry, tab, previous)
    // Descendant v-show directives may still be hiding the previous form.
    // Read after their post-flush hooks, but before the next paint.
    void nextTick(() => {
      if (entries.get(element) === entry) {
        enterContent(element, entry, route ? 'route' : value.route === 'settings' ? 'settings' : 'section')
      }
    })
  },
  beforeUnmount(element) {
    stopSectionTransition()
    cancelEntry(element)
    previousTabs.delete(element)
    stopListeners.get(element)?.()
    stopListeners.delete(element)
  },
}
