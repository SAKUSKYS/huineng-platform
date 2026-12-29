// The only values used here are recorded by the simulator at build time.
// Replay the original clock and loop all stations at the same frame boundary.
function indexAt(sample, elapsed) {
  return Math.floor(Math.max(0, elapsed) / sample.telemetry.delivery.intervalMs) % (sample.frames.length+1)
}

export function frameAt(sample, elapsed) {
  const base = sample.telemetry
  const index = indexAt(sample, elapsed)
  if (!index) return structuredClone(base)
  const {timestamp,values,energy} = sample.frames[index-1]
  const channel = c => ({ ...c, frames:c.frames+index, sentAt:timestamp, lastReceivedAt:timestamp })
  const delivery = channel(base.delivery)
  if (delivery.channels) {
    delivery.channels = delivery.channels.map(channel)
    delivery.frames = delivery.channels.reduce((sum,c)=>sum+c.frames,0)
  }
  const points = base.points.map((p,i)=>({
    ...p,time:timestamp,value:values[i],lastValid:{ time:timestamp, value:values[i] },
  }))
  return {...base, timestamp, energy, delivery, points}
}

// Only the latest day has full rows. Expand a single requested column of
// the preceding six days, never a whole archive per chart or per refresh.
function windowAt(sample,elapsed,hours) {
  const index = indexAt(sample,elapsed)
  const end = index ? sample.frames[index-1].timestamp : sample.telemetry.timestamp
  const start = end-hours*3600000
  return {index,start,end}
}

export function energySeries(sample, elapsed, hours) {
  const {index,start} = windowAt(sample,elapsed,hours)
  const {archive,history,telemetry,frames} = sample
  const rows = []
  if (archive && start < history[0].timestamp) {
    const columns = Object.entries(archive.energy)
    archive.times.forEach((timestamp,j)=>{
      if (timestamp < start) return
      const row = {timestamp}
      for (const [key,values] of columns) row[key] = values[j] ?? null
      rows.push(row)
    })
  }
  for (const row of history) if (row.timestamp >= start) rows.push(row.energy)
  if (telemetry.timestamp >= start) rows.push(telemetry.energy)
  for (let j=0;j<index;j++) if (frames[j].timestamp >= start) rows.push(frames[j].energy)
  return rows
}

export function pointHistory(sample,elapsed,pointId,hours) {
  const {telemetry,archive,history,frames} = sample
  const i = telemetry.points.findIndex(p=>p.id===pointId)
  if (i<0 || !(hours>0) || !Number.isFinite(hours)) return null
  const {index,start,end} = windowAt(sample,elapsed,hours)
  const point = telemetry.points[i]
  const samples = []
  const column = archive?.points[pointId]
  if (column && start < history[0].timestamp) {
    archive.times.forEach((time,j)=>{
      if (time >= start) samples.push({time,value:column[j] ?? null})
    })
  }
  function append(row) {
    if (row.timestamp >= start) samples.push({time:row.timestamp, value:row.values[i] ?? null})
  }
  for (const row of history) append(row)
  if (telemetry.timestamp >= start) samples.push({time:point.time,value:point.value})
  for (let j=0;j<index;j++) append(frames[j])
  const feed = { source:telemetry.source, transport:'push', gatewayId:point.gatewayId || telemetry.delivery.gatewayId,
    samples, stepMs:300000, recent:samples.filter(p=>p.time>=end-300000), point:pointId, unit:point.unit }
  const state = sample.summaries?.[pointId]?.states[index]
  if (hours >= 24 && state) {
    feed.today = state.today
    feed.yesterday = state.yesterday
  }
  return feed
}

const quarter = 900000
const sum = values => values.length ? Number(values.reduce((a,b)=>a+b,0).toFixed(3)) : null

// Same aggregation as ChannelSamples.station_totals. A missing channel
// reduces daily coverage and leaves a gap in the combined kW trace.
function aggregate(states,period) {
  const rows = states.map(s=>s?.[period])
  const energy = key => sum(rows.map(r=>r?.[key]).filter(Number.isFinite))
  return {energyKwh:energy('energyKwh'),chargeKwh:energy('chargeKwh'),dischargeKwh:energy('dischargeKwh'),
    coverage:rows.length ? rows.reduce((n,r)=>n+(r?.coverage??0),0)/rows.length : 0}
}

export function siteSummary(name,sample,elapsed) {
  const channel = {power:'loadKw',solar:'solarKw',storage:'batteryKw'}[name]
  const profile = name==='power'?'distribution':name
  const frame = frameAt(sample,elapsed)
  const time = frame.timestamp
  const devices = new Set(frame.points.map(p=>p.id.split('.')[0])).size
  const meters = name==='power' ? ['in1.p'] : frame.points.filter(p=>p.id.endsWith('.p')).map(p=>p.id)
  const index = indexAt(sample,elapsed)
  const summaries = meters.map(point=>sample.summaries?.[point])
  const states = summaries.map(summary=>summary?.states[index])
  const traces = summaries.map((summary,i)=>states[i] ? summary.closed.concat(states[i].tail).slice(-672) : [])
  const end = Math.floor(time/quarter)*quarter
  const trend = Array.from({length:672},(_,i)=>{
    const values = traces.map(row=>row[i])
    return {time:end-(671-i)*quarter, powerKw:values.every(Number.isFinite) ? sum(values) : null}
  })
  return {id:name,name:frame.site.name,profile,release:frame.site.release,status:'online',source:frame.source,
    updatedAt:time,totalDevices:devices,onlineDevices:devices,powerKw:frame.energy[channel],soc:frame.energy.soc??null,
    today:aggregate(states,'today'), yesterday:aggregate(states,'yesterday'),alarms:[],trend}
}
