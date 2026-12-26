import { activityCarbon, carbonTonnes, emissionKinds, type CarbonPlan, type EmissionActivity, type EmissionKind } from './carbonAnalysis'
import type { Inventory } from './carbonAccounting'

export const bases = {
  output: ['产值', '万元'], added: ['增加值', '万元'], people: ['人数', '人'], area: ['面积', 'm²'],
} as const
export type Basis = keyof typeof bases
export const basisKeys = Object.keys(bases) as Basis[]
export type BasisBook = Record<string, Partial<Record<Basis, number>>>

export function decodeBasis(text: string | null): BasisBook {
  const result: BasisBook = {}
  const data = JSON.parse(text ?? '{}')
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('月度依据格式无效')
  for (const [month, row] of Object.entries(data)) {
    if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month) || !row || typeof row !== 'object') continue
    for (const key of basisKeys) {
      const value = (row as Record<string, unknown>)[key]
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e12 &&
          (key !== 'people' || Number.isInteger(value))) (result[month] ??= {})[key] = value
    }
  }
  return result
}

export function intensity(value: number | null, denominator: number | undefined, complete: boolean) {
  if (value === null) return { value: null, hint: '无活动记录' }
  if (!complete) return { value: null, hint: '月度数据不完整' }
  if (denominator === undefined) return { value: null, hint: '分母未填报' }
  if (denominator === 0) return { value: null, hint: '分母为零' }
  return { value: value / denominator, hint: '' }
}

export function changeRate(value: number | null, prior: number | null) {
  return value === null || !prior ? null : (value - prior) / prior * 100
}

export const activityKey = (row: EmissionActivity) => JSON.stringify([row.kind, row.factor.unit])
export const seriesName = (kind: EmissionKind) => emissionKinds[kind]

// Only combine like quantities: a volume of gas cannot be added to kWh.
// Each record uses its own factor snapshot, including in prior years.
export function boardData(plan: CarbonPlan, ledger: Inventory) {
  const rows = plan.activities.filter(row => row.month.startsWith(ledger.year + '-'))
  const previous = plan.activities.filter(row => row.month.startsWith((ledger.year - 1) + '-'))
  const months = ledger.periods.map(period => ({
    period, entries: rows.filter(row => row.month === period),
    prior: previous.filter(row => row.month.slice(5) === period.slice(5)),
  }))
  const resources = new Map<string, { id: string; label: string; kind: EmissionKind; unit: string }>()
  for (const row of rows) {
    const id = activityKey(row)
    resources.set(id, { id, label: seriesName(row.kind), kind: row.kind, unit: row.factor.unit })
  }
  function totals(key: string) {
    const match = (row: EmissionActivity) => key === 'carbon' || activityKey(row) === key
    const expected = new Set(key === 'carbon' ? plan.sources.map(source => source.id) : rows.filter(match).map(row => row.sourceId))
    function sum(entries: EmissionActivity[]) {
      const data = entries.filter(match)
      const value = data.length ? data.reduce((total, row) =>
        total + (key === 'carbon' ? carbonTonnes(activityCarbon(row)) : row.quantity), 0) : null
      const full = value !== null && expected.size === data.length &&
        data.every(row => expected.has(row.sourceId) && row.method !== 'demo-meter')
      return { value, full }
    }
    const series = months.map(({ period, entries, prior }) => {
      const actual = sum(entries)
      const priorMonth = sum(prior)
      const complete = period < ledger.currentMonth && actual.full
      return { period, value: actual.value, complete, prior: priorMonth.full ? priorMonth.value : null }
    })
    const recorded = series.filter(item => item.value !== null)
    const comparable = recorded.length && recorded.every(item => item.complete && item.prior !== null)
    const current = sum(rows).value
    const prior = comparable ? recorded.reduce((acc, item) => acc + item.prior!, 0) : null
    return { current, prior, rate: changeRate(current, prior), series }
  }
  return { rows, carbon: totals('carbon'), resources: [...resources.values()].map(resource => ({ ...resource, ...totals(resource.id) })) }
}

export function carbonFlows(rows: EmissionActivity[]) {
  const groups = new Map<EmissionKind, Map<string, { name: string; sourceId: string; tonnes: number }>>()
  for (const row of rows) {
    const group = groups.get(row.kind) ?? new Map()
    const previous = group.get(row.sourceId)
    group.set(row.sourceId, { name: row.sourceName, sourceId: row.sourceId,
      tonnes: (previous?.tonnes ?? 0) + carbonTonnes(activityCarbon(row)) })
    groups.set(row.kind, group)
  }
  const categories = [...groups].map(([kind, sources]) => ({
    kind, name: emissionKinds[kind], sources: [...sources.values()].sort((a, b) => b.tonnes - a.tonnes),
    tonnes: [...sources.values()].reduce((acc, row) => acc + row.tonnes, 0),
  })).sort((a, b) => b.tonnes - a.tonnes)
  const total = categories.reduce((sum, category) => sum + category.tonnes, 0)
  let offset = 0
  const links = categories.flatMap(category => category.sources.map(source => {
    const fraction = total ? source.tonnes / total : 0
    const link = { ...source, kind: category.kind, fraction, offset,
      inCategory: category.tonnes ? source.tonnes / category.tonnes : null }
    offset += fraction
    return link
  }))
  return { categories, total, links }
}
