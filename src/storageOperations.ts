import { HOUR, type Span } from './energy'
import { DAY, SITE_OFFSET, defaultPlan, tariffKinds, validateTariffPlan, type TariffPlan } from './energyCalendar'
import type { Point } from './model'
import type { HistorySample } from './useMonitoringFeed'

export const midnight = (time: number) => Math.floor((time + SITE_OFFSET) / DAY) * DAY - SITE_OFFSET
export const clock = (minutes: number) => String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
export const number = (value?: number | null, digits = 1) =>
  value == null || !Number.isFinite(value) ? '—' : value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })

export function stationTariff() {
  try {
    const stored = JSON.parse(localStorage.getItem('huineng.tariffs.v1') || 'null') as TariffPlan | null
    if (stored && !validateTariffPlan(stored).error) return { plan: stored, label: '本机分时规则' }
  } catch { /* Storage may be disabled. Always identify the default tariff. */ }
  return { plan: defaultPlan, label: '示例分时电价' }
}

export function spread(points: Map<string, Point>, key: 'v' | 't') {
  const min = points.get(key + 'min')
  const max = points.get(key + 'max')
  if (min?.value == null || max?.value == null) return { reason: '缺少极值' }
  if (min.time !== max.time) return { reason: '采样不同步' }
  if (max.value < min.value) return { reason: '极值倒置' }
  return { value: (max.value - min.value) * (key === 'v' ? 1000 : 1) }
}

type Segment = Span & { kw: number }
export function segments(samples: HistorySample[], limit: number) {
  const out: Segment[] = []
  for (let i = 1; i < samples.length; i++) {
    const { time: start, value } = samples[i - 1]
    const { time: end, value: next } = samples[i]
    if (value != null && Number.isFinite(value) && Number.isFinite(next) && end > start && end - start <= limit)
      out.push({ start, end, kw: value })
  }
  return out
}

export function summarize(rows: Segment[], window: Span, plan: TariffPlan) {
  const bands = validateTariffPlan(plan).bands
  const breakdown = tariffKinds.map(kind => ({ kind, rate: plan.rates[kind], charge: 0, discharge: 0, duration: 0, net: 0 }))
  let duration = 0, charge = 0, discharge = 0, expense = 0, income = 0
  for (const row of rows) {
    let start = Math.max(row.start, window.start)
    const end = Math.min(row.end, window.end)
    while (start < end) {
      const day = midnight(start)
      const band = bands.find(b => day + b.end * 60_000 > start)!
      const target = breakdown.find(b => b.kind === band.kind)!
      const finish = Math.min(end, day + band.end * 60_000)
      const energy = row.kw * (finish - start) / HOUR
      const input = Math.max(-energy, 0)
      const output = Math.max(energy, 0)
      charge += input
      discharge += output
      expense += input * target.rate
      income += output * target.rate
      duration += finish - start
      target.charge += input
      target.discharge += output
      target.duration += finish - start
      target.net += energy * target.rate
      start = finish
    }
  }
  return { duration, charge, discharge, expense, income, net: income - expense, breakdown,
    coverage: duration ? duration / (window.end - window.start) : 0 }
}

// Controller configuration from gateway/energy.py, only used as a reference for simulation.
export const reference = { capacity: 480, efficiency: 94, chargeKw: 77.5, dischargeKw: 77.5 * 4 * 0.94 ** 2 / 3.5,
  startSoc: 28, chargeStart: 600, chargeEnd: 840, dischargeStart: 1050, dischargeEnd: 1260 }
export type Scenario = typeof reference & { low: number; high: number }

export function trial(input: Scenario, plan: TariffPlan) {
  const { capacity, efficiency, chargeKw, dischargeKw, startSoc, low, high, chargeStart, chargeEnd, dischargeStart, dischargeEnd } = input
  if (!Object.values(input).every(Number.isFinite) || capacity <= 0 || efficiency <= 0 || efficiency > 100 || chargeKw <= 0 || dischargeKw <= 0)
    return { error: '请输入正数容量和功率，单向效率须在 0% 至 100% 之间。' }
  if (low < 0 || high > 100 || low >= high || startSoc < low || startSoc > high)
    return { error: '请检查 SOC 上下限与初始荷电状态，初始值须在上下限之间。' }
  if (chargeStart < 0 || chargeStart >= chargeEnd || chargeEnd > dischargeStart || dischargeStart >= dischargeEnd || dischargeEnd > 1440)
    return { error: '请按先充后放设置同一天的两个时段，时段不能重叠。' }
  const eta = efficiency / 100
  const start = midnight(0)
  const time = (minute: number) => start + minute * 60_000
  const requested = (chargeEnd - chargeStart) * chargeKw / 60
  const charged = Math.min(requested, capacity * (high - startSoc) / 100 / eta)
  const peakSoc = startSoc + charged * eta / capacity * 100
  const demand = (dischargeEnd - dischargeStart) * dischargeKw / 60
  const discharged = Math.min(demand, capacity * (peakSoc - low) / 100 * eta)
  const endSoc = peakSoc - discharged / eta / capacity * 100
  const cost = summarize([
    { start: time(chargeStart), end: time(chargeStart) + charged / chargeKw * HOUR, kw: -chargeKw },
    { start: time(dischargeStart), end: time(dischargeStart) + discharged / dischargeKw * HOUR, kw: dischargeKw },
  ], { start, end: start + DAY }, plan)
  return { cost, peakSoc, endSoc, shortCharge: requested - charged, shortDischarge: demand - discharged,
    balance: (endSoc - startSoc) * capacity / 100 }
}
