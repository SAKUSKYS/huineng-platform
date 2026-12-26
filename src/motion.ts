import type { ObjectDirective } from 'vue'
import type { Route } from './navigation'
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
  if (!page) return false
  if (page.matches(optOut)) return true

  const panels = visibleTargets(page, surfaces, 8).filter(panel => !panel.parentElement?.closest(surfaces)).slice(0, 4)
  panels.forEach((panel, index) => {
    const shadow = getComputedStyle(panel).boxShadow
    const existing = shadow === 'none' ? '' : `${shadow}, `
    play(entry, panel, 'route-panel', [
      { boxShadow: `${existing}inset 0 2px 0 transparent` },
      { boxShadow: `${existing}inset 0 2px 0 var(--theme-accent-border)`, offset: .25 },
      { boxShadow: `${existing}inset 0 2px 0 transparent` },
    ], 260, 28 + index * 24)
  })

  const enterRows = () => {
    const table = visibleTargets(page, dataRows, 5)
    const rows = table.length ? table : visibleTargets(page, listRows, 4)
    rows.forEach((row, index) => play(entry, row, 'route-row', [
      { opacity: .62 }, { opacity: 1 },
    ], 172, 66 + index * 17))
    return rows.length > 0
  }

  if (!enterRows()) watchForContent(entry, page, enterRows, 160, true)
  return true
}

function watchForContent(entry: Entry, root: Element, ready: () => boolean, milliseconds: number, subtree = false) {
  const observer = new MutationObserver(() => {
    if (!ready()) return
    observer.disconnect()
    window.clearTimeout(deadline)
  })
  const deadline = window.setTimeout(() => observer.disconnect(), milliseconds)
  entry.observer = observer
  entry.deadline = deadline
  observer.observe(root, { childList: true, subtree })
}

export const pageMotion: ObjectDirective<HTMLElement, Route> = {
  mounted(element) {
    stopListeners.set(element, subscribeReducedMotion(() => cancelEntry(element)))
  },
  updated(element, { value, oldValue }) {
    if (value === oldValue) return
    cancelEntry(element)
    if (prefersReducedMotion() || value === 'screen' || oldValue === 'screen') return

    const entry: Entry = { animations: [] }
    entries.set(element, entry)
    if (!enterContent(element, entry)) watchForContent(entry, element, () => enterContent(element, entry), 240)
  },
  beforeUnmount(element) {
    cancelEntry(element)
    stopListeners.get(element)?.()
    stopListeners.delete(element)
  },
}
