import { compareBranches, powerIntervals, type EnergyHours, type Span } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import { pvStep } from './solarPlant'
import { plantRating, type SolarDevice, type SolarHistory } from './solarFleet'
import type { HistorySample } from './useMonitoringFeed'

function intervals(samples:HistorySample[], hours:EnergyHours) {
  const breaks = new Set<number>()
  for (const [i,row] of samples.entries()) {
    if (!Number.isFinite(row.time) || (i && row.time<=samples[i-1].time)) return []
    if (row.breakBefore) breaks.add(row.time)
  }
  return powerIntervals(samples,hours,pvStep).filter(b => !breaks.has(b.end) && b.startPower>=0 && b.endPower>=0)
}

function replayed(rows:HistorySample[],range:Span) {
  return rows.some(s=>s.backfilled && s.time>=range.start && s.time<=range.end)
}

export function underproduction(samples:{p:HistorySample[]; irr:HistorySample[]},hours:EnergyHours,
                                periods:Span[],dc?:number,ac?:number,target?:number|null) {
  const power = intervals(samples.p,hours)
  const sun = intervals(samples.irr,hours)
  const canEstimate = dc && dc>0 && target && target>0 && target<=100
  const reference = canEstimate ? intervals(samples.irr.map(row=>({...row,
    value:row.value===null ? null : Math.min(ac && ac>0 ? ac : Infinity,row.value*dc!*target!/100000),
  })), hours) : []
  const rows = periods.map(period=>{
    const pair = compareBranches([power,sun],period)
    const [energy,insolation] = pair.energy
    const daylight = insolation!==null && insolation>0
    const expected = canEstimate && daylight ? compareBranches([power,reference],period).energy[1] : null
    const gap = expected!==null && energy!==null ? Math.max(0,expected-energy) : null
    return {...period, coverage:pair.coverage, energy, expected, gap,
      irradiation:insolation===null ? null : insolation/1000,
      pr:daylight && dc && dc>0 && energy!==null ? energy*100000/insolation/dc : null,
      recovered:replayed(samples.p,period)||replayed(samples.irr,period)}
  })
  const known = rows.filter(r=>r.gap!==null)
  return {rows, gap:known.length ? known.reduce((n,r)=>n+r.gap!,0) : null,
    expected:known.length ? known.reduce((n,r)=>n+r.expected!,0) : null,
    below:known.filter(r=>r.gap!>1e-6).length, evaluated:known.length}
}

export function peers(devices:SolarDevice[],history:SolarHistory,hours:EnergyHours,range:Span) {
  const channels = devices.map(d=>{
    const p = history.get(d.code+'.p')?.samples ?? []
    const irr = history.get(d.code+'.irr')?.samples ?? []
    return {device:d,dc:plantRating([d]).dc,p:intervals(p,hours),irr:intervals(irr,hours),
      recovered:replayed(p,range)||replayed(irr,range)}
  })
  const same = compareBranches(channels.flatMap(row=>[row.p,row.irr]),range)
  const available = same.coverage>0
  const power = available ? same : compareBranches(channels.map(row=>row.p),range)
  const rows = channels.map(({device,dc,recovered},i)=>{
    const energy = power.energy[available ? i*2 : i]
    const insolation = available ? same.energy[i*2+1] : null
    const specific = energy!=null && dc ? energy/dc : null
    const pr = specific!==null && insolation && insolation>0 ? specific*100000/insolation : null
    return {device,dc,energy,specific,pr,recovered}
  })
  const benchmark = rows.map(r=>r.pr).filter((v):v is number=>v!==null).sort((a,b)=>a-b)
  const n = benchmark.length
  const median = n<2 ? null : (benchmark[Math.floor((n-1)/2)]+benchmark[Math.floor(n/2)])/2
  return {coverage:power.coverage,median,rows:rows.map(r=>({...r,
    delta:r.pr!==null && median!==null ? r.pr-median : null}))}
}

export function strings(text:string) {
  const lines = text.trim().split(/\r?\n/)
  if (!text.trim()) return {error:''}
  if (lines.length<2 || lines.length>256) return {error:'请输入 2–256 路组串电流'}
  const rows:{id:string;value:number}[] = []
  const seen = new Set<string>()
  for (const [i,line] of lines.entries()) {
    const fields = line.trim().split(/[,，\t ]+/)
    const id = fields.length===1 ? String(i+1) : fields[0]
    const raw = fields.at(-1)!
    if (fields.length>2 || !id || id.length>48 || !/^\d{1,6}(?:\.\d{1,6})?$/.test(raw))
      return {error:'第 '+(i+1)+' 行格式无效，请填写编号和非负电流'}
    if (seen.has(id)) return {error:'组串编号重复 · '+id}
    seen.add(id)
    rows.push({id,value:Number(raw)})
  }
  const mean = rows.reduce((s,v)=>s+v.value,0)/rows.length
  const deviation = Math.sqrt(rows.reduce((s,v)=>s+(v.value-mean)**2,0)/rows.length)
  return {error:'',mean,cv:mean>0 ? deviation/mean*100 : null,zero:rows.filter(r=>!r.value).length,
    rows:rows.map(r=>({...r,diff:mean>0 ? (r.value/mean-1)*100 : null})).sort((a,b)=>a.value-b.value)}
}

export function planDate(last:string,interval:number,today:string) {
  const start = siteDayStart(last)
  const now = siteDayStart(today)
  if (!start || !now || start>now || !Number.isInteger(interval) || interval<1 || interval>3650) return
  const next = start+interval*DAY
  return {next:siteDate(next),remaining:(next-now)/DAY}
}

export function cleaningReturn(cost:number|null,kwh:number|null,tariff:number|null) {
  if (cost==null || kwh==null || tariff==null || cost<0 || kwh<=0 || tariff<=0) return null
  const days = cost/(kwh*tariff)
  return Number.isFinite(days) ? Math.ceil(days) : null
}
