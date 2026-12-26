import { powerQualityPhases, powerQualityReplay, powerQualityReplayStart, powerQualitySampleCount, powerQualitySampleInterval,
  powerQualityTrend, type PqPhase, type PqSnapshot, type PqTrendSample } from './powerQuality'

export const pqSiteReportStep = 4 * 60_000
export const pqReportPeriods = [{ id: 'hour', label: '近 1 小时', minutes: 60 }, { id: 'shift', label: '近 6 小时', minutes: 360 },
  { id: 'day', label: '全天', minutes: 1440 }] as const
export type PqReportPeriod = typeof pqReportPeriods[number]['id']
export type PqReportWindow = { start: number; end: number; step: number; expected: number }
export type PqReportMetric = { id: string; name: string; unit: string; values: (number | null)[]; available: boolean }
export type PqReadingPair = { time: number; value: number | null }

const whole = new Intl.NumberFormat('zh-CN')
const values = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const pqReportNumber = (value: number | null) => value === null ? '—' : values.format(value)
export const pqReportTime = (time: number) => clock.format(time)

export function pqReportWindow(replay: boolean, frameIndex: number, stationTime: number | null, period: PqReportPeriod, push = false): PqReportWindow | undefined {
  const duration = pqReportPeriods.find(item => item.id === period)!.minutes * 60_000
  if (!replay && stationTime === null) return undefined
  const step = replay ? powerQualitySampleInterval : push ? 300_000 : pqSiteReportStep
  if (!replay && push && stationTime !== null) {
    return { start: stationTime - duration, end: stationTime, expected: duration / step, step }
  }
  const end = replay ? powerQualityReplayStart + (period === 'day' ? powerQualitySampleCount - 1 : frameIndex) * step
    : Math.floor(stationTime! / step) * step
  return { start: end - duration + step, end, expected: duration / step, step }
}

export function pqSampleTimes(window: PqReportWindow) {
  return Array.from({ length: window.expected }, (_, index) => window.start + index * window.step)
}

export function pqReplayFrames(window: PqReportWindow): (PqSnapshot | undefined)[] {
  return pqSampleTimes(window).map(time => {
    const index = (time - powerQualityReplayStart) / powerQualitySampleInterval
    return index >= 0 && index < powerQualitySampleCount ? powerQualityReplay(index) : undefined
  })
}

export function pqReplayTrend(window: PqReportWindow, metric: Parameters<typeof powerQualityTrend>[0]): PqTrendSample[] {
  const recorded = powerQualityTrend(metric, (window.start - powerQualityReplayStart) / powerQualitySampleInterval,
    (window.end - powerQualityReplayStart) / powerQualitySampleInterval)
  const byTime = new Map(recorded.map(row => [row.time, row]))
  return pqSampleTimes(window).map(time => byTime.get(time) ?? { time, values: {} })
}

export function pqStatistics(samples: readonly (number | null | undefined)[]) {
  const valid = samples.filter((value): value is number => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b)
  const count = valid.length
  return { count, min: valid[0] ?? null, max: valid.at(-1) ?? null,
    mean: count ? valid.reduce((total, item) => total + item, 0) / count : null,
    p95: count ? valid[Math.ceil(count * .95) - 1] : null }
}

export function pqCoverage(valid: number, expected: number) {
  return whole.format(valid) + ' / ' + whole.format(expected) + ' · ' + percent.format(expected ? valid / expected * 100 : 0) + '%'
}

export function pqVoltageCurrentDeviation(a: number | null, b: number | null, c: number | null) {
  if (a === null || b === null || c === null || Math.min(a, b, c) < 0) return null
  const mean = (a + b + c) / 3
  return mean > 0 ? 100 * Math.max(Math.abs(a - mean), Math.abs(b - mean), Math.abs(c - mean)) / mean : null
}

function completeMaximum(values: (number | null | undefined)[]) {
  return values.every((value): value is number => typeof value === 'number' && Number.isFinite(value)) ? Math.max(...values) : null
}

export function pqHarmonicStatistics(frames: ReturnType<typeof pqReplayFrames>, quantity: 'voltage' | 'current', phase: PqPhase, maxOrder: number) {
  const rows = Array.from({ length: maxOrder - 1 }, (_, index) => {
    const order = index + 2
    const series = frames.map(frame => frame?.harmonics[order - 1]?.[quantity][phase] ?? null)
    return { order, ...pqStatistics(series), series }
  })
  const key = quantity === 'voltage' ? 'voltageThd' : 'currentThd'
  const thd = pqStatistics(frames.map(frame => frame?.phases[phase][key]))
  return { rows, thd }
}

export function pqReplayAssessment(window: PqReportWindow): PqReportMetric[] {
  const directional = (id: 'voltage' | 'current' | 'voltageThd' | 'currentThd', name: string, unit: string, high = false) => {
    const phase = pqReplayTrend(window, id)
    return { id, name, unit, available: true, values: phase.map(row => {
      const readings = powerQualityPhases.map(channel => row.values[channel])
      if (high) return completeMaximum(readings)
      return readings.every((value): value is number => typeof value === 'number') ? readings.reduce((sum, value) => sum + value, 0) / 3 : null
    }) }
  }
  const global = (id: 'frequency' | 'voltageUnbalance' | 'currentUnbalance' | 'activePower', name: string, unit: string) => (
    { id, name, unit, available: true, values: pqReplayTrend(window, id).map(row => row.values.total ?? null) }
  )
  return [directional('voltage', '三相相电压均值', 'kV'), directional('current', '三相相电流均值', 'A'), global('activePower', '总有功功率', 'kW'),
    global('frequency', '频率', 'Hz'), directional('voltageThd', '最高相电压 THD', '%', true),
    directional('currentThd', '最高相电流 THD', '%', true), global('voltageUnbalance', '电压负序/正序', '%'),
    global('currentUnbalance', '电流负序/正序', '%')]
}

const qualityChannels = [
  ['frequency','频率','Hz'], ['powerFactor','功率因数',''], ['voltageThd','电压 THD','%'], ['currentThd','电流 THD','%'],
  ['voltageUnbalance','电压不平衡度','%'], ['currentUnbalance','电流不平衡度','%'],
] as const
export type PqSiteReportChannel = 'A' | 'B' | 'C' | 'lineVoltage' | 'activePower' | typeof qualityChannels[number][0]
export type PqSiteReports = Partial<Record<PqSiteReportChannel, Map<number, number | null>>>

// Pick a measured instant inside each reporting interval. Never combine phase
// currents sampled at different times, even when they fall in the same interval.
export function pqStationTimes(window: PqReportWindow, reads: PqSiteReports, channels: readonly PqSiteReportChannel[]) {
  const chosen = new Map<number, number>()
  for (const at of reads[channels[0]]?.keys() ?? []) {
    const bucket = Math.floor((window.end - at) / window.step)
    if (bucket < 0 || bucket >= window.expected || at < window.start) continue
    if (channels.every(channel => reads[channel]?.get(at) != null)) {
      chosen.set(bucket, Math.max(at, chosen.get(bucket) ?? at))
    }
  }
  return Array.from({ length: window.expected }, (_, i) => {
    const bucket = window.expected - i - 1
    return chosen.get(bucket) ?? window.end - bucket * window.step
  })
}

export function pqStationAssessment(window: PqReportWindow, reads: PqSiteReports): PqReportMetric[] {
  const times = pqStationTimes(window, reads, powerQualityPhases)
  const metrics: PqReportMetric[] = [
    { id: 'lineVoltage', name: '进线线电压', unit: 'kV', available: Boolean(reads.lineVoltage),
      values: pqStationTimes(window, reads, ['lineVoltage']).map(time => reads.lineVoltage?.get(time) ?? null) },
    { id: 'current', name: '三相相电流均值', unit: 'A', available: Boolean(reads.A && reads.B && reads.C),
      values: times.map(time => {
        const currents = powerQualityPhases.map(phase => reads[phase]?.get(time))
        return currents.every((value): value is number => typeof value === 'number' && value >= 0)
          ? currents.reduce((sum, value) => sum + value, 0) / 3 : null
      }) },
    { id: 'activePower', name: '总有功功率', unit: 'kW', available: Boolean(reads.activePower),
      values: pqStationTimes(window, reads, ['activePower']).map(time => reads.activePower?.get(time) ?? null) },
    { id: 'currentDeviation', name: '相电流最大偏差率', unit: '%', available: Boolean(reads.A && reads.B && reads.C),
      values: times.map(time => pqVoltageCurrentDeviation(reads.A?.get(time) ?? null, reads.B?.get(time) ?? null, reads.C?.get(time) ?? null)) },
  ]
  return [...metrics, ...qualityChannels.map(([id,name,unit]) => ({
    id, name, unit, available: Boolean(reads[id]),
    values: reads[id] ? pqStationTimes(window, reads, [id]).map(time => reads[id]?.get(time) ?? null) : [],
  }))]
}
