import { onMounted, onScopeDispose, watch } from 'vue'
import { prefersReducedMotion, subscribeReducedMotion } from './motionPreference'

const easing = 'cubic-bezier(.2, .65, .3, 1)'

export function useChartEntrance(selection: () => string | number, ready: () => boolean, start: () => Animation[]) {
  let animations: Animation[] = []
  function finish() {
    for (const animation of animations) {
      if (animation.playState === 'running' || animation.playState === 'paused') animation.finish()
    }
    animations = []
  }

  onMounted(() => {
    const stopPreference = subscribeReducedMotion(reduced => { if (reduced) finish() })
    let played = false
    const stop = watch([selection, ready], ([key, hasData], [previous]) => {
      if (key !== previous) played = false
      if (!played || !hasData) finish()
      if (!hasData || played) return
      played = true
      if (!prefersReducedMotion()) animations = start()
    }, { immediate: true, flush: 'post' })

    onScopeDispose(() => {
      for (const animation of animations) animation.cancel()
      animations = []
      stopPreference()
      stop()
    })
  })

  return finish
}

export function revealTrace(edge: SVGRectElement) {
  return edge.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], {
    duration: 540, easing, fill: 'backwards',
  })
}

export function raiseBars(bars: NodeListOf<HTMLElement>) {
  return Array.from(bars, (bar, index) => bar.animate([{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }], {
    duration: 350, delay: 128 * index / Math.max(1, bars.length - 1), easing, fill: 'backwards',
  }))
}
