import { normalizeQuerySamples } from './dataQuery'
import { HOUR, INCOMER, calculateEnergy, compareBranches, powerIntervals, type PowerCircuit, type Span } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import type { HistoryFeed } from './useMonitoringFeed'

const step = 300_000
const slot = HOUR / 2
type Interval = ReturnType<typeof powerIntervals>[number]

export function prepareCircuits(circuits: PowerCircuit[], history: Map<string, HistoryFeed>) {
  return circuits.map(circuit => {
    const feed = history.get(circuit.id)
    const readings = normalizeQuerySamples(feed?.samples)
    const breaks = new Set(feed?.samples.filter(r => r?.breakBefore).map(r => r.time))
    const intervals = powerIntervals(readings, 168, step).filter(i => !breaks.has(i.end))
    let i = readings.length - 1
    while (i >= 0 && readings[i].value === null) i--
    const last = readings[i]
    return { ...circuit, feed, readings, intervals, lastReadingAt: last?.time ?? null }
  })
}
export type PowerTrace = ReturnType<typeof prepareCircuits>[number]

// Split at the zero crossing before integration. Import and reverse flow must not cancel.
export function splitDirections(intervals: Interval[]) {
  const forward: Interval[] = [], reverse: Interval[] = []
  function add(start: number, end: number, a: number, b: number) {
    forward.push({ start, end, startPower: Math.max(0, a), endPower: Math.max(0, b) })
    reverse.push({ start, end, startPower: Math.max(0, -a), endPower: Math.max(0, -b) })
  }
  for (const { start, end, startPower: a, endPower: b } of intervals) {
    if (a * b < 0) {
      const zero = start + (end - start) * a / (a - b)
      add(start, zero, a, 0)
      add(zero, end, 0, b)
    } else add(start, end, a, b)
  }
  return [forward, reverse]
}

export function includesReplay(trace: PowerTrace, span: Span) {
  return trace.readings.some(r => r.backfilled && r.time >= span.start && r.time <= span.end) ||
    !!trace.feed?.backfillRanges?.some(r => r.start <= span.end && r.end >= span.start)
}

export type FlowNode = { id: string; name: string; energy: number; color: string }
export function balance(traces: PowerTrace[], span: Span) {
  const candidates = traces.some(t => t.id === INCOMER) && traces.length >= 2 && span.start < span.end
  const common = candidates ? compareBranches(traces.flatMap(t => splitDirections(t.intervals)), span) : null
  const incoming: FlowNode[] = [], outgoing: FlowNode[] = []
  const colors = ['primary','2','blue','4','3']
  const lines = traces.map((t,i) => {
    const forward = common?.energy[i*2] ?? null, reverse = common?.energy[i*2+1] ?? null
    const color = 'var(--theme-chart-' + colors[i % colors.length] + ')'
    const supply = t.id === INCOMER
    if (forward && forward > 0) (supply ? incoming : outgoing).push({id:t.id,name:t.name,energy:forward,color})
    if (reverse && reverse > 0) (supply ? outgoing : incoming).push({id:t.id,name:t.name+' · 反送',energy:reverse,color})
    const reading = calculateEnergy(t.intervals, span)
    return { ...t, ...reading, forward, reverse, replay:includesReplay(t,span), color }
  })
  const sum = (nodes: FlowNode[]) => nodes.reduce((s,node) => s + node.energy,0)
  const supply = sum(incoming), demand = sum(outgoing)
  const delta = !common?.coverage ? null : Math.abs(supply-demand) < 1e-8 ? 0 : supply-demand
  if (delta) (delta > 0 ? outgoing : incoming).push({
    name:delta > 0 ? '未分项差额' : '流出超计差额', id:'difference', energy:Math.abs(delta), color:'var(--theme-warning)',
  })
  return { ...span, lines, incoming, outgoing, coverage:common?.coverage ?? 0, delta,
    supply: delta === null ? null : supply, demand: delta === null ? null : demand,
    reason: !candidates ? '需同时接入进线和出线有功测点' : traces.some(t => !t.feed) ? '回路读取不全'
      : !common?.coverage ? '回路无共同有效时段' : !supply && !demand ? '共同观测电量为零' : '' }
}

export type NightSettings = { begin: number; end: number; margin: number; fixed: number|null; minutes: number }
export const defaultNight: NightSettings = { begin:22, end:6, margin:20, fixed:null, minutes:60 }
export function nightDates(asOf: number, settings: NightSettings) {
  const midnight = siteDayStart(siteDate(asOf))!
  const start = midnight + settings.begin * HOUR
  const latest = asOf >= start ? start : start - DAY
  return Array.from({length:7}, (_, i) => {
    const start = latest - i * DAY
    return { start, end:start + (24 - settings.begin + settings.end)*HOUR, day:siteDate(start) }
  })
}

// Binary search keeps the nightly sweep bounded on dense histories with backfills.
function halfHour(trace: PowerTrace, start: number) {
  const records = trace.intervals, end = start+slot
  let lo = 0, hi = records.length
  while (lo < hi) {
    const i = (lo+hi) >>> 1
    if (records[i].end <= start) lo = i+1
    else hi = i
  }
  let stop = lo
  while (stop < records.length && records[stop].start < end) stop++
  const window = records.slice(lo,stop)
  const stat = calculateEnergy(window, { start, end })
  // An interrupted period never joins the run on either side of the gap.
  return stat.coverage === 1 ? stat.average : null
}

function median(values: number[]) {
  const sorted = values.sort((a,b) => a-b)
  return (sorted[Math.floor((sorted.length-1)/2)] + sorted[Math.floor(sorted.length/2)])/2
}

export function nightReview(trace: PowerTrace, night: Span, settings: NightSettings, asOf: number) {
  const cells = Array.from({length:(night.end-night.start)/slot}, (_,i) => {
    const start = night.start + i*slot, end = start+slot
    const actual = end <= asOf ? halfHour(trace,start) : null
    const history: number[] = []
    if (settings.fixed === null) {
      for (let past = start-DAY; past >= asOf-7*DAY; past -= DAY) {
        const base = halfHour(trace,past)
        if (base !== null && base >= 0) history.push(base)
      }
    }
    const baseline = history.length >= 3 ? median(history) : null
    const limit = settings.fixed ?? (baseline === null ? null : baseline * (1+settings.margin/100))
    const state = end > asOf ? '未结束' : actual === null ? '缺测' : actual < 0 ? '反送'
      : limit === null ? '缺基线' : actual > limit + 1e-8 ? '短时偏高' : '未超限'
    return { start,end,actual,baseline,limit,count:history.length,state,abnormal:false }
  })
  const events: (Span & { excess:number; peak:number })[] = []
  let i = 0
  while (i < cells.length) {
    if (cells[i].state !== '短时偏高') { i++; continue }
    const first = i
    while (cells[i]?.state === '短时偏高') i++
    if ((i-first)*30 < settings.minutes) continue
    const run = cells.slice(first,i)
    for (const cell of run) cell.abnormal = true
    events.push({start:run[0].start, end:run.at(-1)!.end, peak:Math.max(...run.map(c => c.actual!)),
      excess:run.reduce((sum,c) => sum + (c.actual!-c.limit!)/2,0)})
  }
  const assessed = cells.filter(c => c.state === '短时偏高' || c.state === '未超限').length
  return { ...trace, cells, events, assessed, replay:includesReplay(trace,night),
    minutes:cells.filter(c => c.abnormal).length*30, excess:events.reduce((n,e) => n + e.excess,0),
    finished:cells.filter(c => c.end <= asOf).length }
}
