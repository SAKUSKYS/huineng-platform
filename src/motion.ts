import type { ObjectDirective } from 'vue'
import type { readLocation } from './navigation'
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
  for (const panel of panels) play(entry, panel, 'route-panel', [{ opacity: .95 }, { opacity: 1 }], 160, 0)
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
  const page = tab.parentElement!.parentElement!
  const content = visibleTargets(page, ':scope > .section-tabs ~ :is(section, article, div, form, aside, p)', 8)
  for (const part of content) play(entry, part, 'section-body', [{ opacity: .86 }, { opacity: 1 }], 170, 0)
}

export const pageMotion: ObjectDirective<HTMLElement, ReturnType<typeof readLocation>> = {
  mounted(element) {
    stopListeners.set(element, subscribeReducedMotion(() => cancelEntry(element)))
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
      if (previous && !prefersReducedMotion()) switchSection(element, previous)
      return
    }
    cancelEntry(element)
    if (prefersReducedMotion() || value.route === 'screen' || oldValue?.route === 'screen') return

    const entry: Entry = { animations: [] }
    entries.set(element, entry)
    if (!enterContent(element, entry)) watchForContent(entry, element, () => enterContent(element, entry), 240)
  },
  beforeUnmount(element) {
    cancelEntry(element)
    previousTabs.delete(element)
    stopListeners.get(element)?.()
    stopListeners.delete(element)
  },
}
