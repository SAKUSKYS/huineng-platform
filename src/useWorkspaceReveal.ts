import type { InjectionKey, ObjectDirective } from 'vue'
import { prefersReducedMotion, subscribeReducedMotion } from './motionPreference'

type RevealKind = 'number' | 'arc' | 'bar' | 'gauge' | 'marker' | 'spark'
type UpdateKind = 'width' | 'span' | 'arc' | 'position'
type Reveal = {
  kind: RevealKind
  key: string
  ready: boolean
  quiet?: boolean
  order?: number
  transition?: UpdateKind
  transitionReady?: boolean
  transitionTarget?: string
}

export const dashboardReveal: InjectionKey<ObjectDirective<Element, Reveal>> = Symbol('dashboardComponentReveal')

export function createWorkspaceReveal(): ObjectDirective<Element, Reveal> {
  const played = new Set<string>()
  const stopByElement = new WeakMap<Element, () => void>()
  const geometryBeforeMove = new WeakMap<Element, { left?: string; width: string }>()
  const moving = new WeakMap<Element, Animation>()
  function show(element: Element, reveal: Reveal) {
    if (!reveal.ready || played.has(reveal.key)) return
    played.add(reveal.key)
    if (reveal.quiet || prefersReducedMotion() || document.hidden) return
    if (!(element instanceof HTMLElement || element instanceof SVGElement)) return

    const delay = Math.min(reveal.order ?? 0, 5) * 18
    element.style.setProperty('--workspace-reveal-delay', delay + 'ms')
    element.dataset.workspaceReveal = reveal.kind

    function stop() {
      element.removeEventListener('animationend', finish)
      element.removeEventListener('animationcancel', finish)
      element.removeAttribute('data-workspace-reveal')
      if (element instanceof HTMLElement || element instanceof SVGElement) element.style.removeProperty('--workspace-reveal-delay')
      stopByElement.delete(element)
    }

    function finish(event: Event) {
      if (event.target === element && (event as AnimationEvent).animationName.startsWith('workspace-reveal-')) stop()
    }

    stopByElement.set(element, stop)
    element.addEventListener('animationend', finish)
    element.addEventListener('animationcancel', finish)
  }

  function readGeometry(element: Element, transition: UpdateKind | undefined) {
    const style = getComputedStyle(element)
    return { width: style.width, ...(transition === 'span' ? { left: style.left } : {}) }
  }

  function finishMove(element: Element, transition: UpdateKind | undefined) {
    const before = geometryBeforeMove.get(element)
    if (!before) return
    geometryBeforeMove.delete(element)
    const after = readGeometry(element, transition)
    if (before.width === after.width && before.left === after.left) return
    const style = getComputedStyle(element)
    const animation = element.animate([before, after], {
      duration: 400,
      easing: style.getPropertyValue('--data-change-easing').trim() || 'cubic-bezier(.22, .68, .25, 1)',
    })
    animation.id = 'workspace-reordered-reading'
    moving.set(element, animation)
    const stopPreference = subscribeReducedMotion(reduced => { if (reduced) animation.cancel() })
    const cleanupMove = () => {
      stopPreference()
      if (moving.get(element) === animation) moving.delete(element)
    }
    animation.onfinish = cleanupMove
    animation.oncancel = cleanupMove
  }

  return {
    mounted: (element, { value }) => show(element, value),
    beforeUpdate(element, { oldValue, value }) {
      if (!value.transition) return
      const sameReading = oldValue?.key === value.key
      const hadValue = oldValue?.transitionReady ?? oldValue?.ready
      const hasValue = value.transitionReady ?? value.ready
      if (!sameReading || !hadValue || !hasValue) {
        moving.get(element)?.cancel()
        element.removeAttribute('data-workspace-update')
        return
      }
      const changed = value.transitionTarget !== undefined && oldValue?.transitionTarget !== value.transitionTarget
      const reordered = oldValue?.order !== value.order
      if (changed && (reordered || moving.has(element)) && !element.hasAttribute('data-workspace-reveal') &&
        !prefersReducedMotion() && !document.hidden) {
        // Inserting a keyed row at its new position can discard the browser's previous transition style.
        geometryBeforeMove.set(element, readGeometry(element, value.transition))
        moving.get(element)?.cancel()
        element.removeAttribute('data-workspace-update')
      } else if (!moving.has(element)) element.setAttribute('data-workspace-update', value.transition)
    },
    updated: (element, { value }) => {
      if (!value.ready) stopByElement.get(element)?.()
      else show(element, value)
      finishMove(element, value.transition)
    },
    unmounted: element => {
      stopByElement.get(element)?.()
      moving.get(element)?.cancel()
    },
  }
}
