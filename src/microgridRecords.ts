import { ref } from 'vue'

export type DispatchRecord = {
  id: string; timestamp: number; mode: string; reserve: number; target: number | null; peakBefore: number; peakAfter: number
  importBefore: number; importAfter: number; estimatedSavings: number
}

const key = 'huineng.microgrid.demo-dispatch.v1'
const revision = ref(0)

export function demoDispatchRecords(): DispatchRecord[] {
  void revision.value
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(rows)) return []
    return rows.filter(row => row && typeof row.id === 'string' && typeof row.mode === 'string' &&
      [row.timestamp, row.reserve, row.peakBefore, row.peakAfter, row.importBefore, row.importAfter, row.estimatedSavings].every(Number.isFinite) &&
      (row.target === null || Number.isFinite(row.target))).slice(0, 50)
  } catch { return [] }
}

export function recordDemoDispatch(details: Omit<DispatchRecord, 'id' | 'timestamp'>) {
  const record = { ...details, id: crypto.randomUUID(), timestamp: Date.now() }
  localStorage.setItem(key, JSON.stringify([record, ...demoDispatchRecords()].slice(0, 50)))
  revision.value++
}
