import { calculateEnergy, INCOMER, powerIntervals } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import { apiFetch } from './session'
import type { HistoryFeed } from './useMonitoringFeed'

export const emissionKinds = { electricity: '外购电力', fuel: '燃料燃烧', other: '其他排放' } as const
export const activityMethods = { manual: '人工填报', 'demo-meter': '主进线仿真（单日）', sample: '合成样例' }
export type EmissionKind = keyof typeof emissionKinds
export type EmissionFactor = { id: string; name: string; unit: string; kgPerUnit: number; reference: string; year: number }
export type EmissionSource = { id: string; name: string; kind: EmissionKind; factorId: string }
export type EmissionActivity = {
  id: string; sourceId: string; month: string; quantity: number; reference: string; sourceName: string
  kind: EmissionKind; factor: EmissionFactor; method: 'manual' | 'demo-meter' | 'sample'
}
export type CarbonProject = {
  id: string; year: number; sourceId: string; name: string; owner: string; target: number; weight: number
}
export type CarbonReview = {
  year: number; sourceId: string; snapshot: string; reviewer: string; evidence: string; note: string
  time: number; approved: boolean; through: string; tonnes: number | null
}
export type CarbonPlan = {
  factors: EmissionFactor[]; sources: EmissionSource[]; activities: EmissionActivity[]; budgets: Record<string, number>
  projects: CarbonProject[]; reviews: CarbonReview[]
}
export type CarbonEditorMode = 'activity' | 'source' | 'factor' | 'budget' | 'delete-activity' | 'delete-source' | 'delete-factor' | 'delete-budget'

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const rate = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 12 })
export const carbonNumber = (value: number) => number.format(value)
export const carbonRate = (value: number) => rate.format(value)
export const carbonTonnes = (kg: number) => kg / 1000
export const activityCarbon = (activity: EmissionActivity) => activity.quantity * activity.factor.kgPerUnit
const storagePrefix = 'huineng.carbon.demo.v1.'

export function emptyCarbonPlan(): CarbonPlan { return { factors: [], sources: [], activities: [], budgets: {}, projects: [], reviews: [] } }

function sampleCarbonPlan(year: number): CarbonPlan {
  const electric: EmissionFactor = { id: 'sample-factor-power', name: '购电试算系数', unit: 'kWh',
    kgPerUnit: .52, reference: '产品演示设定，无官方来源', year }
  const gas: EmissionFactor = { id: 'sample-factor-gas', name: '燃气试算系数', unit: 'm³',
    kgPerUnit: 2.05, reference: '产品演示设定，无官方来源', year }
  const factors = [electric, gas]
  const sources: EmissionSource[] = [
    { id: 'sample-source-power', name: '园区外购电', kind: 'electricity', factorId: electric.id },
    { id: 'sample-source-gas', name: '食堂天然气', kind: 'fuel', factorId: gas.id },
  ]
  const rows = [52300, 49400, 55800, 54800, 62500, 68100, 74000, 72600, 61300, 57200, 56000, 59300]
  const activities = [year - 2, year - 1, year].flatMap(sampleYear => rows.flatMap((quantity, index) => {
    const month = sampleYear + '-' + String(index + 1).padStart(2, '0')
    if (month >= siteDate(Date.now()).slice(0, 7)) return []
    return sources.map((source, sourceIndex): EmissionActivity => ({
      id: source.id + month, sourceId: source.id, sourceName: source.name, kind: source.kind,
      factor: { ...factors[sourceIndex], year: sampleYear }, month, method: 'sample', reference: '合成用量',
      quantity: Math.round((sourceIndex === 0 ? quantity : 1770 - 14 * (11 - index)) * (1 + (year - sampleYear) * .04)),
    }))
  }))
  return { factors, sources, activities, budgets: { [year]: 445 }, reviews: [], projects: [
    { id: 'demo-power', year, sourceId: sources[0].id, name: '园区照明与空调节电', owner: '动力班组', target: 16, weight: 80 },
    { id: 'demo-gas', year, sourceId: sources[1].id, name: '食堂燃气节约', owner: '后勤组', target: 1.5, weight: 20 },
  ] }
}

export function loadDemoCarbonPlan(siteId: string, year: number) {
  try {
    const data = JSON.parse(localStorage.getItem(storagePrefix + siteId) ?? 'null') as CarbonPlan | null
    if (data && Array.isArray(data.factors) && Array.isArray(data.sources) && Array.isArray(data.activities) &&
      data.budgets && typeof data.budgets === 'object') return { ...data,
        projects: Array.isArray(data.projects) ? data.projects : [], reviews: Array.isArray(data.reviews) ? data.reviews : [] }
  } catch { /* Invalid or unavailable browser storage falls back to the sample. */ }
  return sampleCarbonPlan(year)
}

export function storeDemoCarbonPlan(siteId: string, plan: CarbonPlan) {
  localStorage.setItem(storagePrefix + siteId, JSON.stringify(plan))
}

export function carbonTotal(rows: EmissionActivity[]) { return rows.reduce((sum, row) => sum + activityCarbon(row), 0) }

export function carbonMonthly(rows: EmissionActivity[], year: number) {
  return Array.from({ length: 12 }, (_, index) => {
    const month = year + '-' + String(index + 1).padStart(2, '0')
    const entries = rows.filter(activity => activity.month === month)
    return { period: month, entries: entries.length, kg: entries.length ? carbonTotal(entries) : null }
  })
}

export async function demoElectricalActivity(day: string, signal: AbortSignal) {
  const start = siteDayStart(day)
  if (start === null || day >= siteDate(Date.now())) throw new Error('请选择今天之前的一个完整自然日。')
  const response = await apiFetch('/api/history?' + new URLSearchParams({ point: INCOMER, hours: '168' }), { signal })
  if (!response.ok) throw new Error('暂时无法读取用能分析样例。')
  const feed = await response.json() as HistoryFeed
  if (feed.point !== INCOMER || feed.source !== 'simulation' || feed.unit !== 'kW' || !Array.isArray(feed.samples)) {
    throw new Error('没有符合条件的主进线仿真数据。')
  }
  const result = calculateEnergy(powerIntervals(feed.samples, 168), { start, end: start + DAY })
  if (result.energy === null || result.energy < 0 || result.coverage < .999) throw new Error('该日没有完整的近 7 天主进线样例，请选择其他日期。')
  return Math.round(result.energy * 1000) / 1000
}
