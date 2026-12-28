import type { ObjectDirective } from 'vue'
import { isPlainClick } from './navigation'

// Delegate to the existing button so keyboard access, disabled state and focus return stay local.
function selectFromRow(event: MouseEvent) {
  const row = event.currentTarget
  const target = event.target
  if (!isPlainClick(event) || !(row instanceof HTMLTableRowElement) || !(target instanceof Element)) return
  if (target.closest('tr') !== row || target.closest('button, a, input, label, select, textarea, summary, [contenteditable], [role="button"], [role="link"]')) return
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && selection.containsNode(row, true)) return
  row.querySelector<HTMLButtonElement>('button[data-row-select]:enabled')?.click()
}

export const vRowSelection: ObjectDirective<HTMLTableRowElement> = {
  mounted(row) { row.addEventListener('click', selectFromRow) },
  beforeUnmount(row) { row.removeEventListener('click', selectFromRow) },
}
