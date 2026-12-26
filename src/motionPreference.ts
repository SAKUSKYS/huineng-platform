export function prefersReducedMotion() {
  return document.documentElement.dataset.motion === 'reduce'
}

export function subscribeReducedMotion(listener: (reduced: boolean) => void) {
  let previous = prefersReducedMotion()
  function changed() {
    const reduced = prefersReducedMotion()
    if (previous === reduced) return
    previous = reduced
    listener(reduced)
  }
  window.addEventListener('huineng-appearance', changed)
  return () => window.removeEventListener('huineng-appearance', changed)
}
