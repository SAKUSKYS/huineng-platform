import { customerError } from './customerAccess'
import { apiFetch } from './session'
import { isSolarProject, isStorageProject } from './projectProfile'

export type PartDraft = { code: string; name: string; model: string; unit: string; location: string; minimum: number }
export type SparePart = PartDraft & { id: string; siteId: string; balance: number; revision: number; updatedAt: string }
export type MovementDraft = { id: string; partId: string; direction: 'in' | 'out'; quantity: number; reason: string }
export type SpareMovement = MovementDraft & { balance: number; actorName: string; createdAt: string }
export type SpareDirectory = { parts: SparePart[]; movements: SpareMovement[] }

const maximum = 2_147_483_647
const demoPrefix = 'huineng.spare-parts.demo.v1:'
export const emptySpareDirectory = (): SpareDirectory => ({ parts: [], movements: [] })
export const spareId = () => crypto.randomUUID().replaceAll('-', '')
export const spareCode = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase('zh-CN')

function demoSeed(siteId: string): SpareDirectory {
  const updatedAt = new Date().toISOString()
  const parts = isSolarProject ? [
    { id: '01'.repeat(16), siteId, code: 'PV-FUSE-01', name: '光伏直流熔芯', model: 'gPV 15 A', unit: '只', location: '光伏库 A-02', minimum: 6, balance: 12, revision: 1, updatedAt },
    { id: '02'.repeat(16), siteId, code: 'PV-CON-02', name: '组串连接器', model: '4 mm²', unit: '套', location: '光伏库 B-03', minimum: 3, balance: 2, revision: 1, updatedAt },
  ] : isStorageProject ? [
    { id: '01'.repeat(16), siteId, code: 'ESS-FLT-01', name: '储能柜进风滤网', model: '300 × 300 mm', unit: '片', location: '储能库 A-02', minimum: 6, balance: 12, revision: 1, updatedAt },
    { id: '02'.repeat(16), siteId, code: 'ESS-FAN-02', name: '变流器散热风扇', model: 'DC 24 V', unit: '只', location: '储能库 B-03', minimum: 3, balance: 2, revision: 1, updatedAt },
  ] : [
    { id: '01'.repeat(16), siteId, code: 'SP-FUSE-01', name: '低压熔芯', model: '10 A', unit: '只', location: '配电库 A-02', minimum: 6, balance: 12, revision: 1, updatedAt },
    { id: '02'.repeat(16), siteId, code: 'SP-CON-02', name: '接触器辅助触点', model: '1NO + 1NC', unit: '套', location: '配电库 B-03', minimum: 3, balance: 2, revision: 1, updatedAt },
  ]
  const movements = parts.map(part => ({
    id: part.id, partId: part.id, direction: 'in' as const, quantity: part.balance, balance: part.balance,
    reason: '期初盘点', actorName: '仓库管理员', createdAt: updatedAt,
  }))
  return { parts, movements }
}

export function readDemoSpares(siteId: string) {
  const raw = localStorage.getItem(demoPrefix + siteId)
  if (!raw) return demoSeed(siteId)
  const stored = JSON.parse(raw) as SpareDirectory | null
  if (!stored || !Array.isArray(stored.parts) || !Array.isArray(stored.movements)) throw new Error('本机备件记录无法读取。')
  return stored
}

export function editDemoSpares(siteId: string, change: (current: SpareDirectory) => SpareDirectory) {
  const commit = () => {
    const result = change(readDemoSpares(siteId))
    localStorage.setItem(demoPrefix + siteId, JSON.stringify(result))
    return result
  }
  const key = demoPrefix + siteId
  return navigator.locks ? navigator.locks.request(key, commit) : Promise.resolve(commit())
}

export function draftPart(fields: PartDraft): PartDraft {
  const { minimum } = fields
  const [code, name, model, unit, location] = [fields.code, fields.name, fields.model, fields.unit, fields.location].map(value => value.trim())
  if (!code || !name || !unit) throw new Error('请填写备件编号、名称和单位。')
  if (!Number.isInteger(minimum) || minimum < 0 || minimum > maximum) throw new Error('最低库存须为非负整数。')
  return { code, name, model, unit, location, minimum }
}

export function demoSavePart(current: SpareDirectory, siteId: string, fields: PartDraft, previous?: SparePart): SpareDirectory {
  const latest = previous && current.parts.find(part => part.id === previous.id)
  if (previous && latest?.revision !== previous.revision) throw new Error('备件已更新，请刷新后编辑。')
  if (latest && latest.unit !== fields.unit && current.movements.some(movement => movement.partId === latest.id)) {
    throw new Error('有出入库流水的备件须沿用原单位。')
  }
  if (current.parts.some(part => part.id !== previous?.id && spareCode(part.code) === spareCode(fields.code))) throw new Error('本站已有同编号备件。')
  const saved = {
    ...fields, siteId, id: latest?.id ?? spareId(), balance: latest?.balance ?? 0,
    revision: (latest?.revision ?? 0) + 1, updatedAt: new Date().toISOString(),
  }
  return { ...current, parts: [...current.parts.filter(part => part.id !== saved.id), saved] }
}

export function validateQuantity(quantity: number) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maximum) throw new Error('数量须为正整数。')
  return quantity
}

export function demoMoveSpare(current: SpareDirectory, fields: MovementDraft): SpareDirectory {
  const part = current.parts.find(item => item.id === fields.partId)
  if (!part) throw new Error('找不到本站备件。')
  const balance = part.balance + validateQuantity(fields.quantity) * (fields.direction === 'in' ? 1 : -1)
  if (balance < 0) throw new Error('库存不足，无法出库。')
  if (balance > maximum) throw new Error('结存超过允许范围。')
  return {
    parts: current.parts.map(item => item.id === part.id ? { ...item, balance } : item),
    movements: [{ ...fields, balance, actorName: '仓库管理员', createdAt: new Date().toISOString() }, ...current.movements],
  }
}

async function readResponse<Result>(response: Response): Promise<Result> {
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.error ?? `请求失败（${response.status}）`)
  return payload as Result
}

export async function loadSpares(signal?: AbortSignal) {
  return readResponse<SpareDirectory>(await apiFetch('/api/spare-parts', { cache: 'no-store', signal }))
}

export async function saveSpare(siteId: string, fields: PartDraft, previous?: SparePart) {
  return readResponse<SparePart>(await apiFetch('/api/spare-parts', {
    method: previous ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...fields, siteId, id: previous?.id, revision: previous?.revision }),
  }))
}

export async function moveSpare(siteId: string, fields: MovementDraft) {
  return readResponse<SpareMovement>(await apiFetch('/api/spare-movements', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...fields, siteId }),
  }))
}

export function spareError(cause: unknown) { return customerError(cause) }
