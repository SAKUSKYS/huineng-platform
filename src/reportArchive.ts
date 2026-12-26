import { projectName } from './projectProfile'
import { session } from './session'

export type PrintOptions = { heading: string; preparedBy: string; reviewer: string; archive: boolean }
export const defaultOptions: PrintOptions = { heading: '', preparedBy: '', reviewer: '', archive: false }
export type SavedReport = { id: string; timestamp: number; title: string; subtitle?: string; filename: string; rows: number; file: Blob }
const key = () => 'huineng.pdf-layout.v1.' + encodeURIComponent(projectName) + '.' + (session.value?.user?.id || session.value?.mode)
export const archiveEnabled = () => session.value?.mode === 'demo'
export const owner = () => key()
export function readOptions(): PrintOptions {
  try {
    const data = JSON.parse(localStorage.getItem(key()) || '{}')
    const text = (v: unknown, n: number) => typeof v === 'string' ? v.trim().replace(/[\r\n]/g, ' ').slice(0, n) : ''
    return { heading: text(data.heading, 32), preparedBy: text(data.preparedBy, 14), reviewer: text(data.reviewer, 14),
      archive: archiveEnabled() && data.archive === true }
  } catch { return { ...defaultOptions } }
}
export function saveOptions(options: PrintOptions) {
  localStorage.setItem(key(), JSON.stringify({ ...options, archive: archiveEnabled() && options.archive }))
}
export function downloadPdf(file: Blob, filename: string) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.download = filename
  link.href = url
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}
async function access<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  if (!archiveEnabled()) throw new Error('仅演示站可使用本机存档')
  const id = key()
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(id, 1)
    req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('请关闭其他页面后重试'))
  })
  try {
    if (key() !== id) throw new Error('当前账号已切换')
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('files', mode)
      const req = run(tx.objectStore('files'))
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}
export async function archive(report: Omit<SavedReport, 'id' | 'timestamp'>) {
  await access('readwrite', store => {
    const count = store.count()
    count.onsuccess = () => {
      if (count.result >= 100) store.transaction.abort()
      else store.add({ ...report, id: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'), timestamp: Date.now() })
    }
    return count
  })
}
export const removeReport = (id: string) => access('readwrite', store => store.delete(id))
export async function savedReports(): Promise<SavedReport[]> {
  const rows: SavedReport[] = await access('readonly', store => store.getAll())
  return rows.sort((a, b) => b.timestamp - a.timestamp)
}
