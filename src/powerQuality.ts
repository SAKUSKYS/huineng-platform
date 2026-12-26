import type { Point } from './model'

export const powerQualityModels = ['YQK-9200', 'YQK-9200B'] as const
export const powerQualityPhases = ['A', 'B', 'C'] as const
export const powerQualityLinePairs = ['AB', 'BC', 'CA'] as const
export const powerQualityReplayStart = Date.parse('2026-06-18T00:00:00+08:00')
export const powerQualitySampleInterval = 60_000
export const powerQualitySampleCount = 1440

export type PqModel = typeof powerQualityModels[number]
export type PqPhase = typeof powerQualityPhases[number]
export type PqLinePair = typeof powerQualityLinePairs[number]
export type PqMetric = 'voltage' | 'current' | 'activePower' | 'frequency' | 'voltageThd' | 'currentThd'
  | 'voltageUnbalance' | 'currentUnbalance' | 'flickerPst' | 'powerFactor' | 'reactivePower' | 'apparentPower'

type Reading = number | null
export type PqPhaseValues = {
  voltage: Reading; current: Reading; activePower: Reading; reactivePower: Reading; apparentPower: Reading
  powerFactor: Reading; voltageThd: Reading; currentThd: Reading
}
export type PqHarmonic = { order: number; voltage: Record<PqPhase, Reading>; current: Record<PqPhase, Reading> }
export type PqTrendSample = { time: number; values: Record<string, Reading> }
export type PqEvent = {
  id: string; time: number; endTime: number; sampleIndex: number; peakTime: number
  label: string; kind: 'voltage-sag' | 'voltage-swell' | 'voltage-interruption' | 'harmonic-distortion'
  phase: PqPhase | null; peak: number; unit: string; detail: string
}
export type PqSnapshot = {
  mode: 'replay' | 'station'
  time: number | null
  phases: Record<PqPhase, PqPhaseValues>
  lineVoltage: Record<PqLinePair, Reading>
  lineVoltageMeasured: Reading
  lineCurrentMeasured: Reading
  frequency: Reading
  frequencyDeviation: Reading
  voltageThdTotal?: Reading
  currentThdTotal?: Reading
  voltageUnbalance: Reading
  currentUnbalance: Reading
  activePowerTotal: Reading
  reactivePowerTotal: Reading
  apparentPowerTotal: Reading
  powerFactorTotal: Reading
  flickerPst: Record<PqLinePair, Reading>
  harmonics: PqHarmonic[]
}

function perPhase<T>(read: (phase: PqPhase, index: number) => T): Record<PqPhase, T> {
  return { A: read('A', 0), B: read('B', 1), C: read('C', 2) }
}

function blankPhase(): PqPhaseValues {
  return { voltage: null, current: null, activePower: null, reactivePower: null, apparentPower: null,
    powerFactor: null, voltageThd: null, currentThd: null }
}

function blankSnapshot(mode: PqSnapshot['mode'], time: number | null): PqSnapshot {
  return {
    mode, time, phases: perPhase(blankPhase),
    lineVoltage: { AB: null, BC: null, CA: null }, lineVoltageMeasured: null, lineCurrentMeasured: null,
    activePowerTotal: null, reactivePowerTotal: null, apparentPowerTotal: null, powerFactorTotal: null,
    frequency: null, frequencyDeviation: null, voltageUnbalance: null, currentUnbalance: null,
    flickerPst: { AB: null, BC: null, CA: null }, harmonics: [],
  }
}

function validTime(time: number | undefined): time is number {
  return time !== undefined && Number.isFinite(time) && time > 0
}

/**
 * The receiver already checks the freshness of individual device readings.
 * Leave unsupported quantities blank and never advance a sample time on a heartbeat.
 */
export function powerQualityStation(points: readonly Point[], timestamp?: number, deviceUpload = false, extended = false): PqSnapshot {
  const validPoints = validTime(timestamp) ? points.filter(point =>
    (point.quality === 'good' || point.quality === 'alarm') && validTime(point.time) &&
    point.time <= timestamp && (deviceUpload || timestamp - point.time < 1000)) : []
  let latest = 0
  function reading(id: string, unit: string) {
    const point = validPoints.find(point => point.id === id && point.unit === unit)
    if (typeof point?.value !== 'number' || !Number.isFinite(point.value)) return null
    latest = Math.max(latest, point.time)
    return point.value
  }
  const voltage = reading('in1.u', 'V')
  const current = reading('in1.i', 'A')
  const activePowerTotal = reading('in1.p', 'kW')
  const phases = perPhase(phase => ({ ...blankPhase(), current: reading('in1.i' + phase.toLowerCase(), 'A') }))
  const extra: Partial<PqSnapshot> = {}
  if (extended) {
    const kv = (id: string) => {
      const value = reading(id, 'V')
      return value === null ? null : value / 1000
    }
    for (const phase of powerQualityPhases) phases[phase].voltage = kv('in1.u' + phase.toLowerCase())
    extra.lineVoltage = { AB: kv('in1.vab'), BC: kv('in1.vbc'), CA: kv('in1.vca') }
    extra.frequency = reading('in1.f', 'Hz')
    extra.powerFactorTotal = reading('in1.pf', '')
    extra.reactivePowerTotal = reading('in1.q', 'kvar')
    extra.apparentPowerTotal = reading('in1.kva', 'kVA')
    extra.voltageUnbalance = reading('in1.unbu', '%')
    extra.currentUnbalance = reading('in1.unbi', '%')
    extra.voltageThdTotal = reading('in1.thdu', '%')
    extra.currentThdTotal = reading('in1.thdi', '%')
  }
  const hasReading = latest > 0
  return {
    ...blankSnapshot('station', hasReading && validTime(timestamp) ? (deviceUpload ? latest : timestamp) : null), phases, ...extra,
    lineVoltageMeasured: voltage === null ? null : voltage / 1000, lineCurrentMeasured: current,
    activePowerTotal,
  }
}

const minute = powerQualitySampleInterval
const nominalFrequency = 50
const lastSampleIndex = powerQualitySampleCount - 1
const fundamental = 100
const harmonicOrders = Array.from({ length: 51 }, (_, index) => index + 1)
const phaseAngles = [0, -2 * Math.PI / 3, 2 * Math.PI / 3]
const voltageHarmonics: Record<number, number> = { 3: .46, 5: 1.18, 7: .68, 9: .14, 11: .29, 13: .23, 17: .11, 19: .08, 23: .05 }
const currentHarmonics: Record<number, number> = { 3: 2.45, 5: 4.20, 7: 2.93, 9: .75, 11: 1.28, 13: .92, 17: .46, 19: .31, 23: .21 }

type ReplayEvent = {
  id: string; index: number; duration: number; kind: PqEvent['kind']; label: string; phase: PqPhase | null; factor: number
}
const scenarios: ReplayEvent[] = [
  { id: 'sample-sag', index: 8 * 60 + 24, duration: 27_000, kind: 'voltage-sag', label: 'B 相电压暂降', phase: 'B', factor: .58 },
  { id: 'sample-harmonics', index: 10 * 60 + 42, duration: 9 * minute, kind: 'harmonic-distortion', label: 'A 相电流谐波抬升', phase: 'A', factor: 2.8 },
  { id: 'sample-swell', index: 14 * 60 + 16, duration: 38_000, kind: 'voltage-swell', label: 'C 相电压暂升', phase: 'C', factor: 1.19 },
  { id: 'sample-interruption', index: 17 * 60 + 38, duration: 12_000, kind: 'voltage-interruption', label: '三相电压短时中断', phase: null, factor: 0 },
]

type Waveform = {
  phase: number; voltage: number; current: number; lag: number; voltageRatio: number[]; currentRatio: number[]
}
type ReplayReadings = Omit<PqSnapshot, 'harmonics'>
const replayReadings: Array<ReplayReadings | undefined> = []

function clampIndex(index: number) {
  return Number.isFinite(index) ? Math.min(lastSampleIndex, Math.max(0, Math.round(index))) : 0
}

export function powerQualityReplayIndex(time: number) {
  return clampIndex((time - powerQualityReplayStart) / minute)
}

function waveforms(index: number, event?: ReplayEvent): Record<PqPhase, Waveform> {
  const hour = index / 60
  const businessLoad = .8 * Math.exp(-(((hour - 10.8) / 2.45) ** 2)) + Math.exp(-(((hour - 15.4) / 2.7) ** 2))
  return perPhase((phase, offset) => {
    const affected = event && (event.phase === null || event.phase === phase)
    const harmonicEvent = affected && event.kind === 'harmonic-distortion'
    const voltageScale = affected && !harmonicEvent ? event.factor : 1
    const interrupted = affected && event.kind === 'voltage-interruption'
    const shift = Math.sin(index / 13 + offset * 2.1)
    const angle = phaseAngles[offset]! + .009 * Math.cos(index / 44 + offset * 1.4)
    const voltage = (.232 - .0035 * businessLoad + .0014 * shift + (offset - 1) * .0011) * voltageScale
    const current = interrupted ? 0 : (54 + 76 * businessLoad + 4.5 * Math.cos(index / 22 + offset * 1.4)) *
      (1 + [0.042, -.036, -.006][offset]!) * (affected && event.kind === 'voltage-sag' ? .83 : 1)
    const lag = .37 + .075 * Math.cos(index / 95 + .4 * offset)
    function ratio(order: number, profile: Record<number, number>, scale: number) {
      if (order === 1) return fundamental
      const baseline = profile[order] ?? .08 / Math.sqrt(order)
      return baseline * scale * (1 + .12 * Math.sin(index / 31 + .72 * order + offset))
    }
    return {
      phase: angle, voltage, current, lag,
      voltageRatio: harmonicOrders.map(order => ratio(order, voltageHarmonics, 1 + .26 * businessLoad)),
      currentRatio: harmonicOrders.map(order => ratio(order, currentHarmonics, (1 + .3 * businessLoad) * (harmonicEvent ? event.factor : 1))),
    }
  })
}

function harmonicDistortion(reference: number, ratios: number[]): Reading {
  return reference > 0 ? Math.hypot(...ratios.slice(1)) : null
}

function phaseValues(wave: Waveform): PqPhaseValues {
  const voltageThd = harmonicDistortion(wave.voltage, wave.voltageRatio)
  const currentThd = harmonicDistortion(wave.current, wave.currentRatio)
  const voltage = wave.voltage * Math.hypot(1, (voltageThd ?? 0) / 100)
  const current = wave.current * Math.hypot(1, (currentThd ?? 0) / 100)
  const activePower = wave.voltage * wave.current * Math.cos(wave.lag)
  const reactivePower = wave.voltage * wave.current * Math.sin(wave.lag)
  const apparentPower = voltage * current
  return { voltage, current, activePower, reactivePower, apparentPower, voltageThd, currentThd,
    powerFactor: apparentPower > 0 ? activePower / apparentPower : null }
}

function lineVoltageBetween(a: Waveform, b: Waveform) {
  // Each harmonic voltage contributes its line-to-line RMS independently.
  return Math.sqrt(harmonicOrders.reduce((sum, order) => {
    const x = a.voltage * a.voltageRatio[order - 1]! / 100
    const y = b.voltage * b.voltageRatio[order - 1]! / 100
    const difference = (x - y) ** 2 + 4 * x * y * Math.sin(order * (a.phase - b.phase) / 2) ** 2
    return sum + difference
  }, 0))
}

function unbalance(waves: Record<PqPhase, Waveform>, quantity: 'voltage' | 'current'): Reading {
  function sequence(direction: number) {
    let real = 0
    let imaginary = 0
    powerQualityPhases.forEach((phase, index) => {
      const wave = waves[phase]
      const angle = wave.phase - (quantity === 'current' ? wave.lag : 0) + direction * index * (2 * Math.PI / 3)
      real += wave[quantity] * Math.cos(angle)
      imaginary += wave[quantity] * Math.sin(angle)
    })
    return Math.hypot(real, imaginary)
  }
  const positive = sequence(1)
  return positive > 0 ? 100 * sequence(-1) / positive : null
}

function buildReplay(index: number, includeHarmonics: boolean): PqSnapshot {
  const time = powerQualityReplayStart + index * minute
  // A deliberate empty interval shows missing samples distinctly from a sampled zero.
  if (index >= 3 * 60 + 12 && index < 3 * 60 + 20) return blankSnapshot('replay', time)
  const event = scenarios.find(scenario => index >= scenario.index && time <
    powerQualityReplayStart + scenario.index * minute + scenario.duration)
  const waves = waveforms(index, event)
  const phases = perPhase(phase => phaseValues(waves[phase]))
  const activePowerTotal = powerQualityPhases.reduce((sum, phase) => sum + phases[phase].activePower!, 0)
  const reactivePowerTotal = powerQualityPhases.reduce((sum, phase) => sum + phases[phase].reactivePower!, 0)
  const apparentPowerTotal = powerQualityPhases.reduce((sum, phase) => sum + phases[phase].apparentPower!, 0)
  const interrupted = event?.kind === 'voltage-interruption'
  const frequency = interrupted ? null : nominalFrequency + .028 * Math.sin(index / 21) + .018 * Math.cos(index / 71)
  const lineVoltage = {
    AB: lineVoltageBetween(waves.A, waves.B), BC: lineVoltageBetween(waves.B, waves.C), CA: lineVoltageBetween(waves.C, waves.A),
  }
  const pst = (offset: number) => interrupted ? null : .38 + .12 * Math.sin(index / 67 + offset) + .045 * Math.cos(index / 19 - offset)
  return {
    mode: 'replay', time, phases, lineVoltage, lineVoltageMeasured: null, lineCurrentMeasured: null,
    frequency, frequencyDeviation: frequency === null ? null : frequency - nominalFrequency,
    voltageUnbalance: unbalance(waves, 'voltage'), currentUnbalance: unbalance(waves, 'current'),
    activePowerTotal, reactivePowerTotal, apparentPowerTotal,
    powerFactorTotal: apparentPowerTotal > 0 ? activePowerTotal / apparentPowerTotal : null,
    flickerPst: { AB: pst(0), BC: pst(1), CA: pst(2) },
    harmonics: includeHarmonics ? harmonicOrders.map(order => ({
      order,
      voltage: perPhase(phase => waves[phase].voltage > 0 ? waves[phase].voltageRatio[order - 1]! : null),
      current: perPhase(phase => waves[phase].current > 0 ? waves[phase].currentRatio[order - 1]! : null),
    })) : [],
  }
}

export function powerQualityReplay(index: number): PqSnapshot {
  return buildReplay(clampIndex(index), true)
}

export function powerQualityTrend(metric: PqMetric, fromIndex = 0, toIndex = lastSampleIndex): PqTrendSample[] {
  const start = clampIndex(fromIndex)
  const end = clampIndex(toIndex)
  const series: PqTrendSample[] = []
  for (let index = start; index <= end; index++) {
    const frame = replayReadings[index] ??= buildReplay(index, false)
    let values: Record<string, Reading>
    if (metric === 'flickerPst') values = { ...frame.flickerPst }
    else if (metric === 'frequency' || metric === 'voltageUnbalance' || metric === 'currentUnbalance') values = { total: frame[metric] }
    else if (metric === 'reactivePower') values = { total: frame.reactivePowerTotal }
    else if (metric === 'apparentPower') values = { total: frame.apparentPowerTotal }
    else if (metric === 'powerFactor') values = { total: frame.powerFactorTotal }
    else if (metric === 'activePower') values = { ...perPhase(phase => frame.phases[phase][metric]), total: frame.activePowerTotal }
    else values = perPhase(phase => frame.phases[phase][metric])
    series.push({ time: frame.time!, values })
  }
  return series
}

export const powerQualityEvents: readonly PqEvent[] = scenarios.map(event => {
  const { id, kind, label, phase, index } = event
  const time = powerQualityReplayStart + index * minute
  const endTime = time + event.duration
  if (kind === 'harmonic-distortion' && phase) {
    // Keep replay calculations dormant when the station view loads this module.
    let maximum: PqSnapshot | undefined
    function peakFrame() {
      return maximum ??= Array.from({ length: Math.ceil(event.duration / minute) }, (_, offset) => buildReplay(index + offset, false))
        .reduce((highest, frame) => frame.phases[phase!].currentThd! > highest.phases[phase!].currentThd! ? frame : highest)
    }
    return { id, kind, label, phase, time, endTime, sampleIndex: index, unit: '%',
      get peak() { return peakFrame().phases[phase!].currentThd! }, get peakTime() { return peakFrame().time! },
      detail: '回放中该相电流谐波含量抬升，代表值为该时段的最高电流 THD。' }
  }
  return { id, kind, label, phase, time, endTime, sampleIndex: index, peakTime: time, unit: 'kV',
    get peak() { return buildReplay(index, false).phases[phase ?? 'A'].voltage! },
    detail: kind === 'voltage-sag' ? '回放中相电压暂降，显示事件中的最低采样值。' :
      kind === 'voltage-swell' ? '回放中相电压暂升，显示事件中的最高采样值。' : '回放中三相电压在事件时刻均采样为零。' }
})
