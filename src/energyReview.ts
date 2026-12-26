import { compareBranches, INCOMER, powerIntervals, type EnergyHours, type EnergyReading, type PowerCircuit, type Span } from './energy'
import type { EnergySnapshot } from './useEnergyHistory'
import { routeHref } from './navigation'

export type ReviewInterval = Span & { reading: EnergyReading | null; label: string; later?: boolean }

export const metrics = {
  energy: { label: '电量', unit: 'kWh' },
  peak: { label: '峰值', unit: 'kW' },
  average: { label: '平均负荷', unit: 'kW' },
  coverage: { label: '覆盖率', unit: '%' },
}
export type ReviewMetric = keyof typeof metrics
export function readMetric(value: string | null): ReviewMetric {
  return value && Object.hasOwn(metrics, value) ? value as ReviewMetric : 'energy'
}
export function readingValue(reading: EnergyReading | null, metric: ReviewMetric) {
  if (!reading) return null
  if (metric === 'peak') return reading.peak?.value ?? null
  return metric === 'coverage' ? reading.coverage * 100 : reading[metric]
}
export const roundReading = (v?: number | null) => v == null ? null : Number(v.toFixed(3))

export function energySource(snapshot?: EnergySnapshot, stale = false, point?: string) {
  const source = point ? snapshot?.reads.get(point)?.source : undefined
  const sources = source ? [source] : [...new Set(Array.from(snapshot?.reads.values() ?? [], feed => feed.source))]
  const label = point && !source ? '读取失败' : sources.map(s => s === 'ingest' ? '上报估算' : '网关估算').join(' / ')
  return label + (stale ? '（上次快照）' : '')
}

export function intervalTrend(point: string, hours: EnergyHours, span: Span, mark?: number) {
  return routeHref('history', { hours, point, at: mark ?? Math.round((span.start + span.end) / 2), from: span.start, to: span.end })
}

export function branchMix(snapshot: EnergySnapshot | undefined, circuits: PowerCircuit[], hours: EnergyHours, span?: Span) {
  const branches = circuits.filter(s => s.id !== INCOMER)
  const comparison = snapshot && span && span.start < span.end && branches.every(s => snapshot.reads.has(s.id))
    ? compareBranches(branches.map(s => powerIntervals(snapshot.reads.get(s.id)!.samples, hours)), span)
    : undefined
  const rows = branches.map((circuit, i) => ({ ...circuit, energy: comparison?.energy[i] ?? null, share: comparison?.shares[i] ?? null }))
    .sort((a, b) => (b.energy ?? -Infinity) - (a.energy ?? -Infinity))
  return { rows, coverage: comparison?.coverage ?? null }
}
