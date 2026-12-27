type Observation = {
  point:string; current:number|null; sampleAt:number|null; stale:boolean
  samples:number; backfillCount:number; observedMs:number; coverage:number
}
export type Metric = Observation & {
  label:string; unit:string; minimum:number|null; maximum:number|null; peakAt:number|null
  mean:number|null; rms:number|null; loadedMs?:number; loadedRms?:number|null
}
export type Diagnosis = {
  device:string; gatewayId:string; source:string; days:number; generatedAt:number; template:boolean
  name:string; partial:boolean; stale:boolean; metrics:Metric[]; transformerPoint:string|null
  switching:(Observation & {opens:number; closes:number; cycles:number})|null
}
export type Parameters = Record<string,string|undefined>
const numeric = (value:number|null) => value === null || Number.isFinite(value)
const valid = (m:Observation) => typeof m?.point === 'string' && numeric(m.current) && numeric(m.sampleAt) &&
  typeof m.stale === 'boolean' && Number.isFinite(m.coverage) && m.coverage >= 0 && m.coverage <= 100 &&
  [m.observedMs,m.samples,m.backfillCount].every(v => Number.isSafeInteger(v) && v >= 0)

export function validDiagnosis(result:Diagnosis, device:string, days:number) {
  return result?.device === device && result.days === days && typeof result.gatewayId === 'string' &&
    Number.isSafeInteger(result.generatedAt) && typeof result.template === 'boolean' &&
    Array.isArray(result.metrics) && result.metrics.every(m => valid(m) && m.point.startsWith(device + '.') &&
      [m.mean,m.minimum,m.maximum,m.peakAt,m.rms].every(numeric)) &&
    (result.switching === null || valid(result.switching) && result.switching.point === device + '.s' &&
      [result.switching.opens,result.switching.closes,result.switching.cycles].every(v => Number.isSafeInteger(v) && v >= 0))
}

export function decimal(input?:string) {
  if (!input || !/^-?\d{1,10}(?:\.\d{1,6})?$/.test(input.trim())) return null
  return Number(input.trim())
}

export function endurance(params:Parameters) {
  const rated = decimal(params.rated)
  const counter = decimal(params.counter)
  if (rated === null || counter === null || !Number.isInteger(rated) || !Number.isInteger(counter) ||
      rated <= 0 || counter < 0) return null
  return { used:100*counter/rated, remaining:Math.max(0,rated-counter), reached:counter >= rated }
}

export function estimateLosses(params:Parameters, meter?:Metric) {
  const rated = decimal(params.capacity)
  const p0 = decimal(params.core)
  const pk = decimal(params.copper)
  if (!rated || !p0 || !pk || rated < 0 || p0 < 0 || pk < 0) return null
  const ratio = Math.sqrt(p0/pk)
  const rms = meter?.loadedRms
  const hours = (meter?.loadedMs ?? 0) / 3_600_000
  const load = rms && rms > 0 && hours > 0 ? rms/rated : null
  // Losses use the time-weighted square of the load, never the square of its mean.
  const fixed = load ? p0*hours/1000 : null
  const variable = load ? pk*load*load*hours/1000 : null
  return { ratio, target:ratio*rated, load, fixed, variable,
    total:fixed !== null && variable !== null ? fixed+variable : null }
}
