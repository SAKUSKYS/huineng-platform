import type { Point } from './model'
import { apiFetch, session } from './session'

type Reading = { unit: string; value: number | null; sampleTime: number | null; stale: boolean }
export type Calculated = Reading & {
  id: string; name: string; version: number; formula: string; reason: string; gatewayId: string
  source: 'simulation' | 'ingest'; updatedAt: number; updatedBy: string; lastReceivedAt: number | null
  inputs: (Reading & { pointId: string })[]
}
export type Draft = { id: string | null; version: number; name: string; formula: string }
export type Catalog = { canManage: boolean; canHistory?: boolean; generatedAt: number; items: Calculated[] }
export type Detail = { generatedAt: number; item: Calculated; samples: { time: number; value: number; breakBefore: boolean }[] }
export const endpoint = '/api/calculated-points'
const isTime = (n: number) => Number.isSafeInteger(n) && n > 0 && n < 8.64e15
const validReading = (p: Reading) => typeof p?.stale === 'boolean' && typeof p.unit === 'string' &&
  (p.sampleTime === null || isTime(p.sampleTime)) && (p.value === null || Number.isFinite(p.value))

function isCalculated(p: Calculated) {
  return validReading(p) && typeof p.name === 'string' && typeof p.formula === 'string' &&
    typeof p.gatewayId === 'string' && (p.source === 'simulation' || p.source === 'ingest') &&
    (p.lastReceivedAt === null || isTime(p.lastReceivedAt)) && Number.isInteger(p.version) &&
    Array.isArray(p.inputs) && p.inputs.every(v => validReading(v) && typeof v.pointId === 'string')
}

export function asCatalog(response: Catalog) {
  if (!isTime(response?.generatedAt) || !Array.isArray(response.items) || typeof response.canManage !== 'boolean' ||
    (response.canHistory !== undefined && typeof response.canHistory !== 'boolean') ||
    !response.items.every(p => isCalculated(p) && /^calc-[0-9a-f]{32}$/.test(p.id))) throw new Error('目录数据无效')
  return response
}

export function asDetail(response: Detail, id?: string) {
  if (!isTime(response?.generatedAt) || !isCalculated(response.item) || (id && response.item.id !== id) ||
    !Array.isArray(response.samples) || !response.samples.every((s, i, rows) => isTime(s?.time) &&
      Number.isFinite(s.value) && typeof s.breakBefore === 'boolean' && (!i || s.time > rows[i - 1].time))) {
    throw new Error('计算结果无效')
  }
  return response
}

export class CalcError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export async function request<T>(signal: AbortSignal, options: { id?: string; body?: object } = {}): Promise<T> {
  const { body, id } = options
  const headers = new Headers()
  if (body) {
    headers.set('Content-Type', 'application/json')
    if (session.value?.mode === 'demo') headers.set('X-Role', 'editor')
  }
  const result = await apiFetch(id ? endpoint + '?id=' + encodeURIComponent(id) : endpoint, {
    method: body ? 'POST' : 'GET', headers, cache: 'no-store', body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  })
  if (!result.ok) {
    const detail = await result.json().catch(() => null)
    throw new CalcError(result.status, typeof detail?.error === 'string' ? detail.error : '请求失败')
  }
  return result.json()
}

// Templates only compose expressions from this site's actual catalog. The station evaluates every reading.
export function presets(points: Point[]) {
  const catalog = new Map(points.map(p => [p.id, p]))
  const result: { name: string; formula: string }[] = []
  function add(name: string, keys: string[], formula: string) {
    const first = catalog.get(keys[0])
    if (first && keys.every(id => {
      const p = catalog.get(id)
      return p && p.gatewayId === first.gatewayId && p.unit === first.unit
    })) result.push({ name, formula })
  }
  const branches = ['out1.p', 'out2.p', 'out3.p', 'out4.p'].filter(key => catalog.has(key))
  if (branches.length >= 2) {
    const sum = branches.map(key => '[' + key + ']').join(' + ')
    add('出线总有功功率', branches, sum)
    add('进出线功率差', ['in1.p', ...branches], '[in1.p] - (' + sum + ')')
  }
  add('单体温差', ['ess1.tmax', 'ess1.tmin'], '[ess1.tmax] - [ess1.tmin]')
  add('单体压差', ['ess1.vmax', 'ess1.vmin'], '[ess1.vmax] - [ess1.vmin]')
  const phases = points.find(p => p.id.endsWith('.ia') && ['b','c'].every(q => catalog.has(p.id.slice(0, -1) + q)))
  if (phases) {
    const keys = ['a','b','c'].map(q => phases.id.slice(0, -1) + q)
    add(phases.device + '三相平均电流', keys, '(' + keys.map(key => '[' + key + ']').join(' + ') + ') / 3')
  }
  const solar = points.find(p => /^pv\d+\.p$/.test(p.id))
  if (solar) add(solar.device + '交直流功率差', [solar.id + 'dc', solar.id], '[' + solar.id + 'dc] - [' + solar.id + ']')
  return result.slice(0, 4)
}
