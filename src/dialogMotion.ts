// close() releases modal focus immediately. Let the browser finish painting
// the closing surface before a Vue v-if removes it. Ignore a subsequent reopen.
export async function dismissModal(element?: HTMLDialogElement) {
  if (!element?.open) return false
  element.close()
  const exit = element.getAnimations?.().filter(animation => typeof CSSTransition !== 'undefined' && animation instanceof CSSTransition) ?? []
  if (exit.length) await Promise.allSettled(exit.map(animation => animation.finished))
  return element.isConnected && !element.open
}
