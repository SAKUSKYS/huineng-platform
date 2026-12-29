import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { historyRequest } from '../history.mjs'

const python=process.env.PYTHON || (process.platform==='win32'?'python':'python3')
const source=String.raw`
import json, tempfile
from pathlib import Path
from datetime import datetime
from experience.tools.replay import build_replay, _export_history
from gateway.model import sampled_values
from monitoring import report_metrics
samples={}
expected={}
for project, point in [('power','in1.p'), ('solar','pv2.p'), ('storage','ess1.p')]:
    sample=samples[project]=build_replay(project)
    archive=sample['archive']
    start=sample['telemetry']['timestamp'] - 59 * 3600000
    rows=[dict(time=t,value=v) for t,v in zip(archive['times'],archive['points'][point])]
    expected[project]=report_metrics(rows,start,storage=point=='ess1.p')
with tempfile.TemporaryDirectory() as temp:
    _export_history(Path(temp), samples)
    lazy=json.loads((Path(temp)/'power-history.json').read_bytes())
    reports=json.loads((Path(temp)/'power-reports.json').read_bytes())
for date, step in [('2026-05-18',300000), ('2025-06-16',3600000), ('2026-06-09',300000)]:
    start=int(datetime.fromisoformat(date+'T00:00:00+08:00').timestamp()*1000)
    rows=[dict(time=t,value=sampled_values(t,'normal')['in1.p']) for t in range(start,start+86400001,step)]
    expected[date]=report_metrics(rows,start,max_interval=step)
print(json.dumps([samples,expected,lazy,reports],separators=(',',':')))
`
const [samples,expected,long,catalogue]=JSON.parse(execFileSync(python,['-B','-X','utf8','-c',source],
  {cwd:fileURLToPath(new URL('../../',import.meta.url)),encoding:'utf8',maxBuffer:4000000}))
const reply=(body,status=200)=>({body,status})
const get=(path,params={},site='power',elapsed=120000,loader)=>
  historyRequest(path,new URLSearchParams(params),samples[site],elapsed,reply,loader)

test('recent windows include only live frames played so far',async ()=>{
  const {body}=await get('point-window')
  const point=body.points['in1.p']
  assert.equal(point.count,61)
  assert.equal(point.bins.length,30)
  assert.equal(point.bins.filter(x=>x===null).length,18)
  assert.equal(point.lastAt,body.end)
  assert.equal((await get('point-window',{},'power',242000)).body.points['in1.p'].count,1)
  const sig=(await get('point-signal',{point:'in1.s'})).body
  assert.equal(sig.longestFlat.ms,120000)
  assert.equal(sig.frames,61)
  assert.equal(sig.changeCount,0)
})

test('minute quality excludes the unfinished minute and separates gateways',async ()=>{
  const {body}=await get('history-quality',{},'solar')
  assert.equal(body.channels.length,2)
  for (const c of body.channels) for (const point of c.points) {
    assert.equal(point.minutes,'11')
    assert.equal(point.count,60)
  }
  const past=(await get('history-quality',{date:'2026-06-15'})).body
  assert.equal(past.channels[0].observedFrom,null)
  assert.equal(past.channels[0].points[0].count,0)
})

test('statistics and clipped history retain observed times and null endpoints',async ()=>{
  const point='in1.p'
  const {body}=await get('history-statistics',{point,days:1,hour:11})
  assert.equal(body.summary.count,61)
  assert.deepEqual(body.buckets.map(b=>b.count),[30,30,1])
  const end=body.generatedAt-1000
  const feed=(await get('history',{point,end,hours:1})).body
  assert.deepEqual(feed.samples.at(-1),{time:end,value:null})
  assert.equal(feed.samples[0].time,end-3600000)
  assert.equal((await get('history',{point,end:end+3000,hours:1})).status,400)
  assert.equal(get('control'),undefined)
})

test('read-only previews match platform hourly metrics including storage and midnight boundaries',async ()=>{
  for (const [site,pointId] of [['power','in1.p'],['solar','pv2.p'],['storage','ess1.p']]) {
    const catalog=(await get('report-archive',{},site)).body
    assert.equal(catalog.canManage,false)
    assert.deepEqual(catalog.items,[])
    const {report}=(await get('report-archive',{preview:'2026-06-14',pointId},site)).body
    assert.equal(report.trigger,'preview')
    for (const key in expected[site]) assert.deepEqual(report[key],expected[site][key])
  }
})

test('long history loads only for older meters and spans both archive boundaries',async ()=>{
  let loads=0
  const load=async key=>{
    if (key==='power-reports') return catalogue
    assert.equal(key,'power-history')
    loads++
    return long
  }
  const read=(path,params)=>get(path,params,'power',120000,load)
  const pointId='in1.p'
  const catalog=(await read('report-archive')).body
  assert.equal(catalog.minDate,'2025-06-16')
  await read('report-archive',{pointId,preview:'2026-06-10'})
  await read('history',{point:pointId,hours:168})
  await read('history-statistics',{point:'in1.u',days:365})
  assert.equal(loads,0)
  for (const preview of ['2026-05-18','2025-06-16','2026-06-09']) {
    const {report}=(await read('report-archive',{pointId,preview})).body
    for (const key in expected[preview]) assert.deepEqual(report[key],expected[preview][key])
  }
  const year=(await read('history-statistics',{point:pointId,days:365})).body
  assert.equal(year.buckets.length,365)
  assert.equal(year.buckets[0].count,24)
  assert.equal(year.buckets.at(-2).count,288)
  const month=(await read('history',{point:pointId,hours:720})).body
  assert.ok(month.samples.every((r,i)=>!i || r.time>month.samples[i-1].time))
  assert.equal(month.samples.at(-1).time,year.generatedAt)
  assert.equal(loads,5)
})

test('90 replay days per power point are selectable by date, meter and report ID',async ()=>{
  const load=async key=>key==='power-reports'?catalogue:long
  const reports=params=>get('report-archive',params,'power',60000,load)
  const index=(await reports({})).body
  assert.equal(index.items.length,90*index.points.length)
  assert.equal(new Set(index.items.map(item=>item.id)).size,index.items.length)
  assert.equal(index.canManage,false)
  const pointId='in1.p'
  const month=(await reports({pointId,from:'2026-05-01',to:'2026-05-31'})).body
  assert.equal(month.items.length,31)
  assert.ok(month.items.every(r=>r.pointId===pointId && r.trigger==='replay' && r.message.includes('回放')))
  for (const entry of [index.items.at(-1),month.items[12],index.items[0]]) {
    const {report}=(await reports({id:entry.id})).body
    const preview=(await reports({preview:entry.date,pointId:entry.pointId})).body.report
    assert.equal(report.hours.length,24)
    assert.deepEqual(report.hours,preview.hours)
    assert.equal(report.energyKwh,preview.energyKwh)
    assert.equal(report.coveredMs,86400000)
    assert.equal(report.sampleCount,288)
  }
  assert.equal((await reports({id:999999})).status,404)
})

test('missing or unrelated lazy assets cannot become report data',async ()=>{
  for (const load of [async()=>{throw Error('missing')},async()=>({...long,projectId:'solar-station'})]) {
    const result=await get('report-archive',{pointId:'in1.p',preview:'2026-05-13'},'power',0,load)
    assert.equal(result.status,503)
    assert.equal(result.body.report,undefined)
  }
})
