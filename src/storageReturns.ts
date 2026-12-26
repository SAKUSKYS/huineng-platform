import { siteDate, siteDateTime, type TariffKind } from './energyCalendar'
import type { Span } from './energy'
import type { summarize } from './storageOperations'

export const returnMetrics = [
  { id: 'charge', label: '充电量', unit: 'kWh' },
  { id: 'discharge', label: '放电量', unit: 'kWh' },
  { id: 'expense', label: '充电成本', unit: '元' },
  { id: 'income', label: '放电价值', unit: '元' },
] as const
export type ReturnMetric = typeof returnMetrics[number]['id']
export type ReturnRow = ReturnType<typeof summarize> & Span & { label: string }
export type ReturnSeries = TariffKind | '总'
export const series: ReturnSeries[] = ['总', '谷', '平', '峰']
export const colors: Record<ReturnSeries, string> = {
  总: 'var(--theme-danger)', 谷: 'var(--theme-chart-2)', 平: 'var(--theme-chart-primary)', 峰: 'var(--theme-chart-3)',
}

export function tariffFigures(summary: ReturnType<typeof summarize>) {
  return [...summary.breakdown].reverse().map(item => ({ ...item,
    expense: item.charge * item.rate, income: item.discharge * item.rate }))
}

export function returnSeries(rows: ReturnRow[], field: ReturnMetric, hidden: ReadonlySet<ReturnSeries>, hourly: boolean) {
  const maximum = Math.max(0, ...rows.map(row => row.duration ? row[field] : 0))
  const scale = 10 ** Math.floor(Math.log10(maximum || 1))
  const ceiling = Math.ceil((maximum || 1) / scale * 2) * scale / 2
  let path = ''
  let connected = false
  const points = rows.map((row, index) => {
    const x = (index + .5) * 100 / rows.length
    const y = 100 - row[field] / ceiling * 100
    if (row.duration && !hidden.has('总')) path += (connected ? 'L' : 'M') + x + ' ' + y
    connected = !!row.duration
    const columns = tariffFigures(row).flatMap(item => hidden.has(item.kind) || !item.duration || !item[field] ? [] :
      [{ name: item.kind, size: item[field] / ceiling * 100, value: item[field] }])
    return { x, y, columns, row, tick: hourly ? siteDateTime(row.start).slice(11, 16) : siteDate(row.start).slice(5) }
  })
  return { points, path, ceiling }
}
