// Keep the scroll local: scrollIntoView can also move the surrounding page.
export function revealInList(box: HTMLElement | undefined, selector: string) {
  const item = box?.querySelector<HTMLElement>(selector)
  if (!box || !item || !box.clientHeight || !box.clientWidth) return
  const bounds = box.getBoundingClientRect()
  const rect = item.getBoundingClientRect()
  const top = bounds.top + box.clientTop
  const left = bounds.left + box.clientLeft
  const bottom = top + box.clientHeight
  const right = left + box.clientWidth
  if (rect.top < top - 1) box.scrollTop += rect.top - top
  else if (rect.bottom > bottom + 1) box.scrollTop += rect.bottom - bottom
  if (rect.left < left - 1) box.scrollLeft += rect.left - left
  else if (rect.right > right + 1) box.scrollLeft += rect.right - right
}
