// Scope both halves of navigation to the same visible workspace. Do not
// animate a live feed, a hidden settings draft or the surrounding navigation.
export type Scope = 'route' | 'settings' | 'section'
export type Bounds = Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>
const fixed = 'nav, dialog, script, style, iframe, [hidden], [inert], [aria-modal=true], [role=tablist], .settings-sections, .trend-directory, .microgrid-workspace-tabs, .station-monitor-tabs, .carbon-tabs, [data-route-motion=off]'
const waiting = '[aria-busy=true], [role=status], [role=alert], .async-page-status'
// These workspaces run their own render loops. Move only the surrounding
// cards once on navigation, never individual values, charts or the 3D scene.
export const independentPages = '.run-overview, .my-dashboard, .twin-page'
const independentCards = [
  '.run-overview > .run-content > :is(.run-kpis, .run-circuit, .run-delivery)',
  '.run-overview .run-grid > .run-paper', '.run-overview .run-energy-strip',
  '.my-dashboard > .board-grid > .board-card', '.my-dashboard > .board-empty',
  '.twin-page > .twin-layout > .twin-rack',
  '.twin-readings > .readings-body > :is(.primary-reading, .metrics, .distribution, .phases)',
].join(', ')
const structure = [
  '.business-surface', '[data-route-motion=panel]', 'section', 'article', 'aside', 'fieldset',
  '.enterprise-metrics > button', '.power-curves', '.patrol-column', '.online-metric',
  '.menu-workspace > div', '.appearance-visuals > div', '.appearance-setting',
  '.alarm-filters', '.energy-toolbar', '.preference-grid > *', '[role=region]', 'footer',
].join(', ')

export function inFrame(el: HTMLElement, frame: Bounds) {
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0 && r.bottom > Math.max(frame.top, 0) && r.top < Math.min(frame.bottom, innerHeight)
    && r.right > Math.max(frame.left, 0) && r.left < Math.min(frame.right, innerWidth)
}

// These pages keep a directory or live indicators above/beside a nested
// workspace. Restrict both the snapshot and the reveal to the active pane.
export function nestedPane(page: HTMLElement, scope: Scope = 'section') {
  if (scope !== 'section' && !page.matches('.trend-view')) return
  const candidates = page.querySelectorAll<HTMLElement>(
    ':scope > :is(.asset-workspace-surface, .pq-workspace) > [role=tabpanel], :scope > .trend-workspace > :not(.trend-directory)')
  return Array.from(candidates).find(el => el.getClientRects().length)
}

export function contentParts(page: HTMLElement, scope: Scope) {
  const frame = page.getBoundingClientRect()
  const roots: HTMLElement[] = []
  const parts: HTMLElement[] = []
  if (scope === 'route' && page.matches(independentPages)) {
    for (const card of page.querySelectorAll<HTMLElement>(independentCards)) {
      if (!roots.some(root => root.contains(card)) && inFrame(card, frame)) roots.push(card)
      if (roots.length >= 12) break
    }
    return { roots, parts, frame }
  }
  if (page.matches(fixed + ', ' + waiting)) return { roots, parts, frame }
  // A layout wrapper can own several independently arriving panels. Its
  // background stays in place, only the visible groups inside get depth.
  const pane = nestedPane(page, scope)
  // The curve draws itself. Only its legend and data blocks move after
  // loading, keeping the pointer coordinates and the directory stable.
  if (pane?.matches('.trend-review')) {
    if (!pane.matches(waiting) && inFrame(pane, frame)) {
      roots.push(pane)
      for (const block of pane.querySelectorAll<HTMLElement>(':scope > :is(.review-legend, .review-stats, .review-data)')) {
        if (inFrame(block, frame)) parts.push(block)
      }
    }
    return { roots, parts, frame }
  }
  for (const child of pane ? [pane] : page.children) {
    if (!(child instanceof HTMLElement) || child.matches(fixed + ', ' + waiting + ', header, h1') ||
      (scope === 'section' && child.matches('.energy-toolbar, .carbon-controls, .metering-controls')) || !inFrame(child, frame)) continue
    roots.push(child)
    for (const el of child.querySelectorAll<HTMLElement>(structure)) {
      if (parts.length >= 14) break
      if (el.closest(fixed + ', ' + waiting) || !inFrame(el, frame)) continue
      if (parts.some(container => container.contains(el))) continue
      parts.push(el)
    }
  }
  return { roots, parts, frame }
}

// Only independent, fully visible groups get their own outgoing layer. The
// clipped root snapshot covers scrolled edges, large tables and the remainder.
export function exitParts(page: HTMLElement, scope: Scope, clip: Bounds) {
  const { roots, parts } = contentParts(page, scope)
  const layers: HTMLElement[] = []
  for (const item of roots) {
    const children = parts.filter(part => item.contains(part))
    for (const target of children.length >= 2 ? children : [item]) {
      const box = target.getBoundingClientRect()
      if (box.top < clip.top - 1 || box.bottom > clip.bottom + 1 || box.left < clip.left - 1 || box.right > clip.right + 1 ||
        box.width < 40 || box.height < 24 || target.querySelector('dialog[open], canvas, video, [data-route-motion=off]')) continue
      layers.push(target)
      if (layers.length === 8) return layers
    }
  }
  return layers
}
