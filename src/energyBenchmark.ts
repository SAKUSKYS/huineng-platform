import { DAY, siteDate, siteDayStart } from './energyCalendar'
import { parseFixed } from './metering'
import type { CustomRow } from './customReport'

export const productionUnits = ['件', '套', 'kg', 't', 'm³'] as const
export type ProductionUnit = typeof productionUnits[number]
export type Process = { id: string; name: string; point: string }
export type Product = { id: string; name: string; unit: ProductionUnit; processId: string; unitTarget: number; valueTarget: number }
export type ProductionRecord = { productId: string; day: string; quantity: number; cents: number; source: 'sample' | 'manual' }
export type BenchmarkBook = { version: 1; processes: Process[]; products: Product[]; production: ProductionRecord[] }
export type Intensity = { energy: number | null; byUnit: number | null; byValue: number | null; unitGap: number | null; valueGap: number | null;
  status: '正常' | '电耗缺测' | '电耗覆盖不足' | '电量口径待核' | '缺产量产值' | '零产量' | '零产值' | '零产量及零产值' }

const pointCode = /^[\w.-]{1,64}$/

export function productionCents(text: string) {
  const parsed = parseFixed(text, 3)
  return parsed === null || parsed % 10 ? null : parsed / 10
}

export function benchmarkDays(last: string, days: number) {
  const lastStart = siteDayStart(last)
  if (lastStart === null || days < 1 || days > 7) return []
  return Array.from({ length: days }, (_, index) => {
    const start = lastStart - (days - index - 1) * DAY
    return { day: siteDate(start), start, end: start + DAY }
  })
}

export function benchmarkIntensity(product: Product, production?: ProductionRecord, reading?: CustomRow): Intensity {
  const recordedEnergy = reading?.cells.energy
  const energy = typeof recordedEnergy === 'number' && Number.isFinite(recordedEnergy) ? recordedEnergy : null
  const empty = (status: Intensity['status']): Intensity => ({ energy, byUnit: null, byValue: null, unitGap: null, valueGap: null, status })
  if (energy === null) return empty('电耗缺测')
  if (reading?.state !== '可用') return empty('电耗覆盖不足')
  if (energy < 0) return empty('电量口径待核')
  if (!production) return empty('缺产量产值')
  const byUnit = production.quantity > 0 ? energy / (production.quantity / 1000) : null
  const byValue = production.cents > 0 ? energy / (production.cents / 1_000_000) : null
  return { energy, byUnit, byValue, unitGap: byUnit === null ? null : byUnit - product.unitTarget / 1000,
    valueGap: byValue === null ? null : byValue - product.valueTarget / 1000,
    status: byUnit === null && byValue === null ? '零产量及零产值' : byUnit === null ? '零产量' : byValue === null ? '零产值' : '正常' }
}

export function processError(book: BenchmarkBook, candidate: Process, available: readonly string[]) {
  if (!validName(candidate.name) || !available.includes(candidate.point)) return '请填写工序名称并关联有效有功回路。'
  if (book.processes.some(item => item.id !== candidate.id && (sameName(item.name, candidate.name) || item.point === candidate.point))) {
    return '工序名称和计量回路在本站须唯一。'
  }
  const current = book.processes.find(item => item.id === candidate.id)
  const bound = book.products.filter(product => product.processId === candidate.id).map(product => product.id)
  if (current && current.point !== candidate.point && book.production.some(row => bound.includes(row.productId))) return '已有产量记录的工序需保留原计量回路，可另建工序。'
  return ''
}

export function productError(book: BenchmarkBook, candidate: Product) {
  if (!validName(candidate.name) || !productionUnits.includes(candidate.unit) || !book.processes.some(item => item.id === candidate.processId) ||
    !validNumber(candidate.unitTarget) || !validNumber(candidate.valueTarget)) return '请填写产品、单位、工序和非负目标。'
  if (book.products.some(item => item.id !== candidate.id && (sameName(item.name, candidate.name) || item.processId === candidate.processId))) {
    return '产品名称和关联工序须唯一。'
  }
  const current = book.products.find(item => item.id === candidate.id)
  if (current && book.production.some(row => row.productId === candidate.id) && (current.unit !== candidate.unit || current.processId !== candidate.processId)) {
    return '已有产量记录的产品需保留单位和工序，可另建产品。'
  }
  return ''
}

export function productionError(book: BenchmarkBook, record: ProductionRecord, now: number) {
  const day = siteDayStart(record.day)
  if (day === null || day > now || !book.products.some(item => item.id === record.productId) || !validNumber(record.quantity) || !validNumber(record.cents)) {
    return '请选择产品与有效日期，并填写非负产量和产值。'
  }
  return ''
}

export function decodeBenchmarkBook(value: unknown): BenchmarkBook | undefined {
  const candidate = value as Partial<BenchmarkBook> | null
  if (!candidate || candidate.version !== 1 || !Array.isArray(candidate.processes) || !Array.isArray(candidate.products) || !Array.isArray(candidate.production)) return
  const { processes, products, production } = candidate
  if (processes.length > 12 || products.length > 12 || !processes.every(item => item && typeof item.id === 'string' && validName(item.name) && typeof item.point === 'string' && pointCode.test(item.point)) ||
    !products.every(item => item && typeof item.id === 'string' && validName(item.name) && processes.some(process => process.id === item.processId) &&
      productionUnits.includes(item.unit) && validNumber(item.unitTarget) && validNumber(item.valueTarget))) return
  if (new Set(processes.map(item => item.point)).size !== processes.length || new Set(products.map(item => item.processId)).size !== products.length ||
    new Set(processes.map(item => item.id)).size !== processes.length || new Set(products.map(item => item.id)).size !== products.length) return
  if (!production.every(item => item && products.some(product => product.id === item.productId) && siteDayStart(item.day) !== null &&
    validNumber(item.quantity) && validNumber(item.cents) && (item.source === 'sample' || item.source === 'manual'))) return
  if (new Set(production.map(item => `${item.productId}|${item.day}`)).size !== production.length) return
  return { version: 1, processes, products, production }
}

export function seedBenchmarkBook(site: string, now: number): BenchmarkBook {
  if (site !== 'LOCAL-PARK-01') return { version: 1, processes: [], products: [], production: [] }
  const processes: Process[] = [{ id: 'forming', name: '成型', point: 'out1.p' }, { id: 'packing', name: '包装', point: 'out2.p' }]
  const products: Product[] = [{ id: 'case', name: '结构件', unit: '件', processId: 'forming', unitTarget: 1350, valueTarget: 275000 },
    { id: 'kit', name: '装配组件', unit: '套', processId: 'packing', unitTarget: 1720, valueTarget: 220000 }]
  const days = benchmarkDays(siteDate(now - DAY), 6)
  const production: ProductionRecord[] = products.flatMap((product, index) => days.map(({ day }, ordering) => {
    const run = Math.round((index ? 135 : 315) + 22 * Math.sin(ordering + index * 2) - (ordering === 2 ? 13 : 0))
    const value = run * (index ? 128 : 64)
    return { day, productId: product.id, quantity: run * 1000, cents: value * 100, source: 'sample' }
  }))
  return { version: 1, processes, products, production }
}

function validName(value: unknown): value is string { return typeof value === 'string' && Boolean(value.trim()) && value.length <= 40 }
function validNumber(value: number) { return Number.isSafeInteger(value) && value >= 0 }
function sameName(a: string, b: string) { return a.normalize('NFKC').trim().toLocaleLowerCase() === b.normalize('NFKC').trim().toLocaleLowerCase() }
