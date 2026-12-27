import { ref } from 'vue'

export type DispatchRecord = {
  id: string; timestamp: number; mode: string; reserve: number; target: number | null; peakBefore: number; peakAfter: number
  importBefore: number; importAfter: number; estimatedSavings: number; end?: number; coverage?: number
}

const key = 'huineng.microgrid.demo-dispatch.v1'
const recordKey = (account: string) => account === 'standalone' ? key : 'huineng.microgrid.dispatch.v2/' + account
const revision = ref(0)

export function demoDispatchRecords(account: string): DispatchRecord[] {
  if (!account) return []
  void revision.value
  try {
    const rows = JSON.parse(localStorage.getItem(recordKey(account)) ?? '[]')
    if (!Array.isArray(rows)) return []
    return rows.filter(row => row && typeof row.id === 'string' && typeof row.mode === 'string' &&
      [row.timestamp, row.reserve, row.peakBefore, row.peakAfter, row.importBefore, row.importAfter, row.estimatedSavings].every(Number.isFinite) &&
      (row.end == null || (Number.isSafeInteger(row.end) && row.end > 0 && row.end < 8.64e15 && Number.isFinite(row.coverage))) &&
      (row.target === null || Number.isFinite(row.target))).slice(0, 50)
  } catch { return [] }
}

export function recordDemoDispatch(account: string, details: Omit<DispatchRecord, 'id' | 'timestamp'>) {
  if (!account) throw new Error('当前账号不可用')
  const record = { ...details, id: crypto.randomUUID(), timestamp: Date.now() }
  localStorage.setItem(recordKey(account), JSON.stringify([record, ...demoDispatchRecords(account)].slice(0, 50)))
  revision.value++
}
