import { nextTick, type ObjectDirective } from 'vue'
import type { readLocation } from './navigation'
import { changesView, contentReady, stopSectionTransition } from './sectionTransition'
import { contentParts, independentPages, inFrame, nestedPane, type Scope } from './contentMotion'
import { prefersReducedMotion, subscribeReducedMotion } from './motionPreference'

const easing = 'cubic-bezier(.32, .02, .16, 1)'
const activeTab = [
  '.section-tabs > [aria-current="page"]',
  ':is(.asset-workspace-tabs, .pq-tabs) > [aria-selected=true]',
  ':is(.carbon-tabs, .station-monitor-tabs, .microgrid-workspace-tabs, .trend-heading .business-segments, .metering-controls nav) > [aria-pressed=true]',
].join(', ')
const dataRows = 'tbody > tr:not(:has(td[colspan]:only-child))'
const listRows = '[data-route-motion="row"], .picker-list > label, .tree-branches > button, .preview .reading, .menu-workspace .page-row, .preference-grid > section > label, .appearance-shapes > label'
type Location = ReturnType<typeof readLocation>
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
  const animation = target.animate(frames, { id, duration, delay, fill: 'backwards', pseudoElement,
    easing: pseudoElement ? 'cubic-bezier(.2, .76, .24, 1)' : easing })
  entry.animations.add(animation)
  const release = () => entry.animations.delete(animation)
  animation.finished.then(release, release)
}

// Move towards the selected entry, including browser history and custom menu
// ordering. A hidden/filtered destination has no reliable relative position.
function direction(scope: Scope, to: Location, from: Location, previous?: TabPosition, current?: TabPosition) {
  if (scope === 'section') {
    return previous && current && previous.group === current.group && previous.index > current.index ? -1 : 1
  }
  const settings = scope === 'settings'
  const links = document.querySelectorAll<HTMLAnchorElement>(settings ? '.settings-sections a[href]' : '.platform-nav a[href]')
  const keys = Array.from(links, link => {
    const [route, query] = link.hash.split('?')
    return settings ? new URLSearchParams(query).get('tab') ?? 'appearance' : route.slice(2)
  })
  const index = (loc: Location) => keys.indexOf(settings ? loc.query.get('tab') ?? 'appearance' : loc.route)
  const destination = index(to)
  return destination >= 0 && destination < index(from) ? -1 : 1
}

// Pair the horizontal travel with an equal inset on each side so the
// moving surface never expands its scrollport. Keep headings on their baseline.
function arrival(sign: number, inset: number, height: number): Keyframe[] {
  return [
    { opacity: .08, translate: sign * inset + '% 0', scale: (1 - inset / 50) + ' ' + height },
    // Bring the surface into focus while it's still travelling. Multiplying
    // three slow fades (frame, panel and row) leaves a dark gap in the middle.
    { opacity: .91, offset: .32 },
    { opacity: 1, translate: '0% 0', scale: '1 1' },
  ]
}

function enterContent(host: HTMLElement, entry: Entry, scope: Scope, sign: number) {
  const seen = new WeakSet<HTMLElement>()
  const covered = document.documentElement.hasAttribute('data-section-transition')
  const start = covered ? 36 : 0
  const groupId = { route: 'route-panel', settings: 'settings-body', section: 'section-body' }[scope]
  let rowsPlayed = false
  function reveal(page: HTMLElement) {
    const { roots, parts, frame } = contentParts(page, scope)
    if (!roots.length) return 0
    // Collect geometry before playing anything. Offscreen rows should not be
    // pulled into the wave by their parent's initial transform.
    const rows: HTMLElement[] = []
    if (!rowsPlayed && !page.matches('[data-route-motion=off]')) {
      for (const row of page.querySelectorAll<HTMLElement>(dataRows + ', ' + listRows)) {
        if (row.closest('dialog, nav, .trend-directory, [data-route-motion=off], [hidden], [inert], [aria-busy=true]') ||
            !roots.some(root => root.contains(row)) || !inFrame(row, frame)) continue
        rows.push(row)
        if (rows.length === 32) break
      }
    }
    // Keep shared frames still. Cards and rows follow reading order, even
    // on back navigation, so a footer never appears ahead of the main form.
    function enter(items: HTMLElement[], nested: boolean) {
      const step = Math.min(42, 100 / Math.max(1, items.length - 1))
      items.forEach((item, index) => {
        if (seen.has(item)) return
        seen.add(item)
        if (!nested && (parts.some(part => item.contains(part)) || item.matches('.trend-review'))) {
          play(entry, item, groupId, [{ opacity: .2 }, { opacity: 1 }], 170, start)
          return
        }
        const pinned = item.querySelector('header, h1, h2, table, canvas, [data-route-motion=off]') ||
          item.matches('footer, [role=region], .board-card, .run-paper, .twin-rack')
        play(entry, item, nested ? 'component-in' : groupId, arrival(sign, 4.5, pinned ? 1 : .94),
          450, start + (nested ? 8 : 0) + Math.round(step * index))
      })
    }
    enter(roots, false)
    enter(parts, true)
    const step = Math.min(30, 198 / Math.max(1, rows.length - 1))
    rows.forEach((row, i) => play(entry, row, 'route-row', arrival(sign, 2.4, 1),
      350, start + 72 + Math.round(i * step)))
    if (rows.length) rowsPlayed = true
    return roots.length
  }

  // Observe only the page boundary and known loading placeholders. A live
  // value change, filter or a newly received table row must not start a reveal.
  const inspect = () => {
    if (document.hidden || prefersReducedMotion() || entries.get(host) !== entry) return endObservation(entry)
    const page = host.querySelector<HTMLElement>(scope === 'settings' ? '.settings-body' : ':scope > main')
    if (!page || page.matches('.async-page-status')) return
    if (page.matches('[data-route-motion=off]') && !page.matches(independentPages)) return endObservation(entry)
    const count = reveal(page)
    const pending = Array.from(page.querySelectorAll(':scope > [aria-busy=true]'))
    const pane = nestedPane(page, scope)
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

function switchIndicator(entry: Entry, tab: HTMLElement, previous: TabPosition, current: TabPosition) {
  if (current.group !== previous.group || current.index === previous.index || !current.width) return
  if (typeof KeyframeEffect !== 'undefined' && 'pseudoElement' in KeyframeEffect.prototype) {
    const from = Math.abs(previous.y - current.y) < 2
      ? 'translateX(' + (previous.x - current.x) + 'px) scaleX(' + (previous.width / current.width) + ')'
      : 'scaleX(.25)'
    play(entry, tab, 'section-indicator', [{ transform: from }, { transform: 'none' }], 210, 0, '::after')
  }
}

export const pageMotion: ObjectDirective<HTMLElement, Location> = {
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
    const current = tab ? tabPosition(tab) : undefined
    const indicator = tab?.parentElement?.matches('.section-tabs')
    const changedTab = indicator && current && previous && current.index !== previous.index
    if (!route && !changedTab && !changesView(oldValue, value)) return
    cancelEntry(element)
    if (document.hidden || prefersReducedMotion() || value.route === 'screen' || oldValue.route === 'screen' ||
        typeof element.animate !== 'function') return
    const entry: Entry = { animations: new Set() }
    entries.set(element, entry)
    if (!route && indicator && previous && tab && current) switchIndicator(entry, tab, previous, current)
    const scope = route ? 'route' : value.route === 'settings' ? 'settings' : 'section'
    const sign = direction(scope, value, oldValue, previous, current)
    const root = document.documentElement
    if (root.dataset.sectionTransition) root.style.setProperty('--section-exit-x', -sign * 3.5 + '%')
    // Descendant v-show directives may still be hiding the previous form.
    // Read after their post-flush hooks, but before the next paint.
    void nextTick(() => {
      if (entries.get(element) === entry) {
        // The first visit to Settings can mount an empty body ahead of the
        // async form. Observe that body just as we do for subsequent tabs.
        enterContent(element, entry, value.route === 'settings' ? 'settings' : scope, sign)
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
