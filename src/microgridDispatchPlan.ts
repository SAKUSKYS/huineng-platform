import { HOUR } from './energy'
import { DAY, validateTariffPlan, type TariffKind, type TariffPlan } from './energyCalendar'
import type { MicrogridReading } from './microgridAnalysis'
import { beijingDayStart, maxEnergyInterval } from './renewablesDemo'

export type DispatchInput = {
  mode: 'peak' | 'local' | 'tariff'
  reserve: number; high: number; target: number
  capacity: number; efficiency: number; charge: number; discharge: number
  exportRate: number; plan: TariffPlan
}
export const modes = { peak: '削峰限需', local: '光伏就地消纳', tariff: '分时充放与限需' }
export type DispatchFrame = MicrogridReading & { backfilled?: boolean }
export type DispatchRow = {
  start: number; end: number; kind: TariffKind; price: number; backfilled: boolean
  original: number; projected: number; battery: number; initialSoc: number; finalSoc: number
  saved: number; limited: boolean; segment: number
}
export function planProblem(input: DispatchInput) {
  if (![input.capacity,input.charge,input.discharge].every(n=>Number.isFinite(n) && n > 0 && n <= 1e9))
    return '容量和充放电功率须大于 0 且不超过 10 亿'
  if (!Number.isFinite(input.efficiency) || input.efficiency <= 0 || input.efficiency > 100) return '单向效率须大于 0 且不超过 100%'
  if (![input.reserve,input.high].every(Number.isFinite) || input.reserve < 0 || input.high > 100 || input.reserve >= input.high)
    return 'SOC 下限须低于上限，范围为 0–100%'
  if (!Number.isFinite(input.target) || input.target < 0 || input.target > 1e9) return '购电目标须为非负数且不超过 10 亿'
  if (!Number.isFinite(input.exportRate) || input.exportRate < 0 || input.exportRate > 1e6 ||
      Object.values(input.plan.rates).some(n=>n > 1e6)) return '电价须在 0 至 100 万元/kWh 之间'
  return validateTariffPlan(input.plan).error
}

export function usableFrame(row: DispatchFrame) {
  return Number.isSafeInteger(row.timestamp) && row.timestamp > 0 && row.timestamp < 8.64e15 &&
    [row.gridKw,row.batteryKw,row.loadKw,row.solarKw,row.soc].every(Number.isFinite) &&
    row.solarKw >= 0 && row.loadKw >= 0 && row.soc >= 0 && row.soc <= 100
}

function meter() { return { cost: 0, imported: 0, exported: 0, peak: 0, over: 0 } }
function add(m: ReturnType<typeof meter>, power: number, hours: number, price: number, cap?: number) {
  m.imported += Math.max(0,power) * hours
  m.exported += Math.max(0,-power) * hours
  m.peak = Math.max(m.peak,power)
  if (cap != null && power > cap + 1e-7) m.over += hours
  m.cost += power * hours * price
}

// Every simulation starts from the measured SOC at the beginning of a contiguous
// run. Gaps are excluded and the final reading never extends beyond its timestamp.
export function runDispatch(samples: DispatchFrame[], input: DispatchInput) {
  if (planProblem(input) || samples.length < 2 || samples.some((r,i)=>i && r.timestamp <= samples[i-1].timestamp)) return
  const { capacity, mode, plan, exportRate } = input
  const efficiency = input.efficiency / 100
  const cap = mode === 'local' ? undefined : input.target
  const { bands } = validateTariffPlan(plan)
  const before = meter(), after = meter(), rows: DispatchRow[] = []
  const start = samples.at(-1)!.timestamp - DAY
  let stored = 0, duration = 0, segments = 0, recovered = 0, charge = 0, discharge = 0, endDifference = 0
  for (let i=0; i<samples.length - 1; i++) {
    const r = samples[i], next = samples[i+1]
    if (r.timestamp < start || !usableFrame(r) || !usableFrame(next) || next.gapBefore || next.timestamp - r.timestamp > maxEnergyInterval) continue
    if (rows.at(-1)?.end !== r.timestamp) {
      segments++
      stored = r.soc / 100 * capacity
    }
    const net = r.loadKw - r.solarKw
    const backfilled = Boolean(r.backfilled || next.backfilled)
    if (backfilled) recovered++
    for (let at = r.timestamp; at < next.timestamp;) {
      const day = beijingDayStart(at)
      const band = bands.find(b => day + b.end * 60000 > at)!
      const end = Math.min(next.timestamp, day + band.end * 60000)
      const hours = (end - at) / HOUR
      const initialSoc = stored / capacity * 100
      const valley = mode === 'tariff' && band.kind === '谷'
      const peak = mode === 'tariff' && band.kind === '峰'
      // Valley grid charging cannot consume demand headroom twice. Discharge
      // offsets load only, and excess PV is sold when storage is constrained.
      const requestedIn = Math.max(0,(valley ? input.target : 0) - net)
      const requestedOut = Math.max(0,net - (peak ? 0 : cap ?? 0))
      const inKw = Math.min(requestedIn, input.charge, Math.max(0,capacity * input.high / 100 - stored) / hours / efficiency)
      const outKw = Math.min(requestedOut, input.discharge, Math.max(0,stored - capacity * input.reserve / 100) * efficiency / hours)
      const battery = outKw - inKw
      const projected = net - battery
      stored += (inKw * efficiency - outKw / efficiency) * hours
      charge += inKw * hours
      discharge += outKw * hours
      duration += end - at
      const price = plan.rates[band.kind]
      const prior = r.gridKw >= 0 ? price : exportRate
      const rate = projected >= 0 ? price : exportRate
      add(before, r.gridKw, hours, prior, cap)
      add(after, projected, hours, rate, cap)
      rows.push({ start:at,end,kind:band.kind,price,original:r.gridKw,projected,battery,initialSoc,
        finalSoc:stored / capacity * 100,backfilled,segment:segments,saved:(r.gridKw * prior - projected * rate) * hours,
        limited:requestedIn - inKw > 1e-7 || requestedOut - outKw > 1e-7 })
      at = end
    }
    const following = samples[i+2]
    if (!following || !usableFrame(following) || following.gapBefore || following.timestamp - next.timestamp > maxEnergyInterval)
      endDifference += stored - next.soc / 100 * capacity
  }
  if (!rows.length) return
  return { rows,before,after,charge,discharge,segments,duration,recovered,saved:before.cost - after.cost,endDifference,
    window:{ start,end:start + DAY }, input }
}
export type DispatchResult = NonNullable<ReturnType<typeof runDispatch>>
