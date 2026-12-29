import { frameAt,pointHistory } from './portal/replay.mjs'

const minute=60000, hour=60*minute, day=24*hour
const midnight=t=>Math.floor((t+8*hour)/day)*day-8*hour
const date=t=>new Date(t+8*hour).toISOString().slice(0,10)
function dayStart(text) {
  const at=Date.parse(text+'T00:00:00+08:00')
  return Number.isFinite(at) && date(at)===text ? at : NaN
}

// As on the platform, generated five-minute history is useful for energy
// reports, but cannot stand in for individual live receipts or diagnostics.
function receipts(sample,end) {
  const base=sample.telemetry
  return [{timestamp:base.timestamp,values:base.points.map(p=>p.value)},
    ...sample.frames.filter(row=>row.timestamp<=end)]
}

function pointWindow(frame,rows) {
  const end=frame.timestamp, start=end-5*minute, stepMs=10000
  const points={}
  frame.points.forEach(({id},i)=>{
    const bins=Array(30).fill(null)
    let count=0, total=0, changes=0, min=Infinity, max=-Infinity, lastAt=0, last
    for (const row of rows) {
      const at=row.timestamp, value=row.values[i]
      if (at<start || at<=lastAt || !Number.isFinite(value)) continue
      if (count && id.endsWith('.s') && at-lastAt<=frame.delivery.staleMs && value!==last) changes++
      lastAt=at
      last=value
      count++
      total+=value
      min=Math.min(min,value)
      max=Math.max(max,value)
      bins[Math.min(29,Math.floor((at-start)/stepMs))]=value
    }
    if (count) points[id]={min,max,lastAt,last,changes,bins,count,mean:total/count}
  })
  return {start,end,stepMs,points}
}

function channel(frame,point) {
  return frame.delivery.channels?.find(c=>c.gatewayId===point.gatewayId) || frame.delivery
}

function signal(frame,rows,i) {
  const point=frame.points[i], link=channel(frame,point)
  const start=frame.timestamp-5*minute
  const result={point:point.id,source:frame.source,gatewayId:link.gatewayId,lastReceivedAt:link.lastReceivedAt,
    generatedAt:frame.timestamp,start,frames:0,truncated:false,stale:true,samples:0,missing:0,repeated:0,
    backwards:0,gaps:0,changeCount:0,longestFlat:null,largestStep:null,maxLag:null,latest:null}
  let last, flat, previous
  for (const {timestamp:time,values} of rows) {
    if (time<start) continue
    result.frames++
    if (time-previous>=link.staleMs) {result.gaps++; last=null}
    previous=time
    const value=values[i]
    if (!Number.isFinite(value)) {result.stale=true; result.missing++; last=null; continue}
    result.maxLag ??= {sent:time,at:time,ms:0}
    result.stale=frame.timestamp-time>=link.staleMs
    result.latest={time,value}
    if (last && time===last.time) {result.repeated++; continue}
    if (last && time<last.time) {result.backwards++; last=null}
    result.samples++
    if (!last || value!==last.value) {
      flat=time
      if (last) {
        result.changeCount++
        const delta=value-last.value
        if (!result.largestStep || Math.abs(delta)>Math.abs(result.largestStep.delta))
          result.largestStep={start:last.time,end:time,before:last.value,after:value,delta}
      }
    } else if (!result.longestFlat || time-flat>result.longestFlat.ms)
      result.longestFlat={start:flat,end:time,value,ms:time-flat}
    last=result.latest
  }
  return result
}

function quality(frame,rows,start) {
  const end=Math.min(start+day,Math.floor(frame.timestamp/minute)*minute)
  const complete=rows.filter(r=>r.timestamp>=start && r.timestamp<end)
  const channels=(frame.delivery.channels || [frame.delivery]).map(link=>{
    const ids=frame.points.map((p,i)=>channel(frame,p)===link ? i : -1).filter(i=>i>=0)
    const first=complete.find(r=>ids.some(i=>Number.isFinite(r.values[i])))
    const observedFrom=rows[0].timestamp<start ? start : first ? Math.floor(first.timestamp/minute)*minute : null
    const points=ids.map(i=>{
      const marks=Array((end-(observedFrom??end))/minute).fill('0')
      let count=0
      for (const r of complete) if (Number.isFinite(r.values[i])) {
        count++
        marks[Math.floor((r.timestamp-observedFrom)/minute)]='1'
      }
      return {point:frame.points[i].id,count,backfillCount:0,minutes:marks.join(''),stale:frame.points[i].quality==='stale'}
    })
    return {gatewayId:link.gatewayId,source:frame.source,lastReceivedAt:link.lastReceivedAt,
      connected:link.connected,observedFrom,points}
  })
  return {start,end,generatedAt:frame.timestamp,channels}
}

function statistics(frame,rows,i,start,end,days) {
  const point=frame.points[i], link=channel(frame,point)
  const stepMs=days===1 ? minute : days<=30 ? hour : day
  const empty=()=>({count:0,backfillCount:0,avg:null,min:null,max:null,minAt:null,maxAt:null,firstAt:null,lastAt:null})
  const buckets=Array.from({length:Math.ceil((end-start)/stepMs)},(_,j)=>({time:start+j*stepMs,...empty()}))
  const summary=empty()
  for (const {time:t,value:v} of rows) {
    if (t<start || t>=end || !Number.isFinite(v)) continue
    for (const r of [summary,buckets[Math.floor((t-start)/stepMs)]]) {
      if (!r.count || v<r.min) {r.min=v; r.minAt=t}
      if (!r.count || v>r.max) {r.max=v; r.maxAt=t}
      r.firstAt ??= t
      r.lastAt=t
      r.avg=(r.avg??0)+v
      r.count++
    }
  }
  for (const r of [summary,...buckets]) if (r.count) r.avg/=r.count
  return {point:point.id,unit:point.unit,source:frame.source,gatewayId:link.gatewayId,days,stepMs,start,end,
    generatedAt:frame.timestamp,lastReceivedAt:link.lastReceivedAt,stale:point.quality==='stale',summary,buckets}
}

// Mirror monitoring.report_metrics. A right endpoint closes an interval
// without counting as a reading in the preceding hour.
function metrics(samples,start,storage,maxInterval) {
  const empty=()=>({coveredMs:0,sampleCount:0,peakKw:null,peakAt:null,area:0,charge:0,discharge:0})
  const hours=Array.from({length:24},(_,hour)=>({hour,...empty()}))
  const total=empty()
  let last
  for (const row of samples) {
    const {time,value}=row
    if (!Number.isFinite(value)) {last=null; continue}
    if (time>=start && time<start+day) {
      for (const r of [hours[Math.floor((time-start)/hour)],total]) {
        r.sampleCount++
        if (r.peakKw===null || value>r.peakKw) {r.peakKw=value; r.peakAt=time}
      }
    }
    if (last && !row.breakBefore && time>last.time && time-last.time<=maxInterval) {
      const slope=storage ? 0 : (value-last.value)/(time-last.time)
      let cursor=Math.max(last.time,start)
      while (cursor<Math.min(time,start+day)) {
        const index=Math.floor((cursor-start)/hour)
        const until=Math.min(time,start+(index+1)*hour)
        const ms=until-cursor
        const area=(last.value+slope*(cursor-last.time+ms/2))*ms
        for (const r of [hours[index],total]) {
          r.coveredMs+=ms
          r.area+=area
          r.charge+=Math.max(0,-area)
          r.discharge+=Math.max(0,area)
        }
        cursor=until
      }
    }
    last=row
  }
  function reading({area,charge,discharge,...row}) {
    const ms=row.coveredMs
    return {...row,averageKw:ms ? area/ms : null, energyKwh:ms ? area/hour : null,
      ...(storage && {chargeKwh:ms ? charge/hour : null,dischargeKwh:ms ? discharge/hour : null})}
  }
  return {...reading(total),hours:hours.map(reading)}
}

const names={'enterprise-demo':'enterprise','power-room':'power','solar-station':'solar','storage-station':'storage'}

// On-demand only. The station's readAsset cache is shared by every report.
// A missing file, wrong project or missing column cannot supply observations.
async function series(sample,elapsed,frame,id,start,end,load) {
  const feed=pointHistory(sample,elapsed,id,Math.max(1,Math.ceil((frame.timestamp-start)/hour)))
  const recent=feed.samples.filter(r=>r.time>=start && r.time<=end)
  const edge=sample.archive?.times[0] ?? sample.history[0].timestamp
  const older=[]
  if (start<edge && sample.archive?.points[id] && load) {
    const project=frame.site.projectId
    const data=await load(names[project]+'-history')
    if (data.source!=='simulation' || data.projectId!==project ||
        data.segments?.at(-1)?.end!==edge) throw Error('回放归属或时间不符')
    for (const segment of data.segments) {
      const {start:left,end:right,stepMs:step,points}=segment
      if (right<=start || left>end) continue
      if (![hour,5*minute].includes(step) || (right-left)/step!==points[id]?.length)
        throw Error('归档列不完整')
      feed.stepMs=Math.max(step,feed.stepMs)
      const from=Math.max(0,Math.ceil((start-left)/step))
      const until=Math.min(points[id].length,Math.floor((end-left)/step)+1)
      for (let j=from;j<until;j++) older.push({time:left+step*j,value:points[id][j]??null})
    }
  }
  feed.samples=older.concat(recent)
  return feed
}

async function reports(frame,query,sample,elapsed,reply,load) {
  const today=midnight(frame.timestamp), stationName=frame.site.name, source=frame.source
  const points=frame.points.filter(p=>p.id.endsWith('.p')).map(p=>({id:p.id,name:p.device+' 有功功率'}))
  let items=[], item
  if (load && !query.has('preview')) {
    const project=frame.site.projectId
    const catalog=await load(names[project]+'-reports')
    if (catalog.source!=='simulation' || catalog.projectId!==project || !Array.isArray(catalog.items) ||
        catalog.items.some(row=>row.trigger!=='replay' || row.generatedAt!==sample.telemetry.timestamp))
      throw Error('日报目录与回放版本不符')
    items=catalog.items
  }
  if (query.has('id')) {
    item=items.find(row=>String(row.id)===query.get('id'))
    if (!item || query.size!==1) return reply({error:'未找到该回放日报'},404)
  }
  const point=points.find(p=>p.id===(item?.pointId??query.get('pointId')))
  if (query.has('pointId') && !point) return reply({error:'请选择本站有功功率测点'},400)
  if (!item && !query.has('preview')) {
    const from=query.has('from') ? dayStart(query.get('from')) : today-365*day
    const to=query.has('to') ? dayStart(query.get('to')) : today-day
    if (!(from<=to)) return reply({error:'请选择有效的日报日期范围'},400)
    const first=date(from), last=date(to)
    return reply({canManage:false,source,stationName,today:date(today),
      minDate:date(today-(load?365:6)*day),maxDate:date(today-day),points,
      items:items.filter(r=>r.date>=first && r.date<=last && (!point || r.pointId===point.id)),
      schedule:{enabled:false,time:'00:00',pointId:points[0]?.id,revision:0,nextRunAt:null,firstRunAt:null}})
  }
  const start=dayStart(item?.date??query.get('preview'))
  if (!point || !(start>=today-(load?365:6)*day && start<today)) return reply({error:'请选择可预览的完整自然日'},400)
  const feed=await series(sample,elapsed,frame,point.id,start,start+day,load)
  const result=metrics(feed.samples,start,point.id.startsWith('ess'),feed.stepMs)
  if (item) {
    if (item.coveredMs!==result.coveredMs || item.sampleCount!==result.sampleCount ||
        Math.abs(item.energyKwh-result.energyKwh)>1e-8) throw Error('日报目录与回放明细不一致')
    return reply({report:{...item,hours:result.hours}})
  }
  return reply({report:{id:0,date:date(start),pointId:point.id,pointName:point.name,stationName,source,
    generatedAt:frame.timestamp,trigger:'preview',status:result.coveredMs?'ready':'empty',
    stepMs:feed.stepMs,message:result.coveredMs?'':'没有可积分的连续样本',...result}})
}

const routes=new Set(['history','point-window','point-signal','history-quality','history-statistics','report-archive'])
export function historyRequest(path,query,sample,elapsed,reply,load) {
  if (!routes.has(path)) return
  return readHistory(path,query,sample,elapsed,reply,load)
    .catch(()=>reply({error:'所选回放文件暂时不可用，请刷新后重试'},503))
}

async function readHistory(path,query,sample,elapsed,reply,load) {
  const frame=frameAt(sample,elapsed), now=frame.timestamp
  const invalid=()=>reply({error:'请选择回放范围内的测点和时间'},400)
  if (path==='report-archive') return reports(frame,query,sample,elapsed,reply,load)
  const point=query.get('point'), i=frame.points.findIndex(p=>p.id===point)
  if (path==='history') {
    const hours=Number(query.get('hours')??24)
    const end=Number(query.get('end')??now), start=end-hours*hour
    if (i<0 || !Number.isInteger(hours) || hours<1 || hours>365*24 || !Number.isSafeInteger(end) ||
        end>now || start<midnight(now)-365*day) return invalid()
    const feed=await series(sample,elapsed,frame,point,start,end,load)
    if (feed.samples[0]?.time!==start) feed.samples.unshift({time:start,value:null})
    if (feed.samples.at(-1)?.time!==end) feed.samples.push({time:end,value:null})
    if (end!==now) {delete feed.today; delete feed.yesterday}
    feed.recent=feed.samples.filter(r=>r.time>=end-5*minute && r.time>=sample.telemetry.timestamp)
    return reply(feed)
  }
  const rows=receipts(sample,now)
  if (path==='point-window') return query.size ? invalid() : reply(pointWindow(frame,rows))
  const today=midnight(now)
  const until=query.has('date') ? dayStart(query.get('date')) : today
  if (!(until<=today)) return invalid()
  if (path==='history-quality') return until<today-30*day ? invalid() : reply(quality(frame,rows,until))
  if (i<0) return invalid()
  if (path==='point-signal') return reply(signal(frame,rows,i))
  const days=Number(query.get('days')??30), h=Number(query.get('hour')??0)
  if (![1,7,30,90,365].includes(days) || !Number.isInteger(h) || h<0 || h>23 ||
      (query.has('hour') && days!==1)) return invalid()
  const start=until-(days-1)*day+h*hour
  const end=Math.min(now+1,query.has('hour') ? start+hour : until+day)
  if (start>=end || start<today-(days===1?30:399)*day) return invalid()
  const feed=await series(sample,elapsed,frame,point,start,end,load)
  return reply(statistics(frame,feed.samples,i,start,end,days))
}
