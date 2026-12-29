// node --test experience/tools/test-replay.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { energySeries, frameAt, pointHistory, siteSummary } from '../portal/replay.mjs'

const samples = JSON.parse(execFileSync(
  process.env.PYTHON || (process.platform==='win32'?'python':'python3'),
  ['-B','-X','utf8','-c',[
    'import json',
    'from experience.tools.replay import PROJECTS, build_replay',
    'print(json.dumps({p: build_replay(p) for p in PROJECTS}, separators=(",",":")))',
  ].join('\n')],
  {cwd:fileURLToPath(new URL('../../',import.meta.url)), maxBuffer:4*1024*1024, encoding:'utf8'},
))
const solar = samples.solar
const interval = solar.telemetry.delivery.intervalMs
const cycle = (solar.frames.length+1)*interval
const first = solar.telemetry.timestamp
const day = 86400000
const step = 300000
const rounded = n=>Number(n.toFixed(3))

test('inverter readings and station totals agree at every frame and loop boundary',()=>{
  for (let elapsed=0;elapsed<=cycle;elapsed+=interval) {
    const frame = frameAt(solar,elapsed)
    const site = siteSummary('solar',solar,elapsed)
    assert.equal(site.updatedAt,frame.timestamp)
    assert.equal(frame.delivery.frames,frame.delivery.channels.reduce((n,c)=>n+c.frames,0))
    const feeds = ['pv1.p','pv2.p'].map(id=>pointHistory(solar,elapsed,id,24))
    for (const period of ['today','yesterday']) {
      assert.equal(site[period].coverage,1)
      assert.equal(site[period].energyKwh,rounded(feeds[0][period].energyKwh+feeds[1][period].energyKwh))
    }
    for (const feed of feeds) {
      const meter = frame.points.find(p=>p.id===feed.point)
      assert.equal(feed.gatewayId,meter.gatewayId)
      assert.deepEqual(feed.samples.at(-1),{time:frame.timestamp,value:meter.value})
    }
  }
  assert.deepEqual(siteSummary('solar',solar,cycle),siteSummary('solar',solar,0))
})

test('seven-day archive joins detailed history and subsequent frames without duplicating timestamps',()=>{
  for (const [name,point] of [['enterprise','out1.p'],['power','in1.p'],['solar','pv2.irr'],['storage','ess1.soc']]) {
    const sample = samples[name]
    const feed = pointHistory(sample,0,point,168)
    const energy = energySeries(sample,0,168)
    const times = Array.from({length:2017},(_,i)=>first-7*day+i*step)
    assert.deepEqual(feed.samples.map(s=>s.time),times)
    assert.ok(feed.samples.every(s=>Number.isFinite(s.value)))
    assert.deepEqual(energy.map(s=>s.timestamp),times)
    const last = energySeries(sample,cycle-1,168)
    assert.equal(last.at(-1).timestamp,first+cycle-interval)
    assert.ok(last.every((s,i)=>!i || s.timestamp>last[i-1].timestamp))
  }
  assert.equal(pointHistory(samples.power,0,'in1.u',168).samples[0].time,first-day)
  assert.equal(pointHistory(samples.power,0,'pv1.p',168),null)
  assert.equal(pointHistory(solar,0,'pv1.irr',24).today,undefined)
})

test('quarter-hour means preserve empty buckets, incomplete quarters and signed storage setpoints',()=>{
  const power = siteSummary('power',samples.power,0)
  assert.equal(power.trend.length,672)
  assert.equal(power.trend.at(-1).powerKw,null)
  assert.ok(power.trend.slice(0,-1).every(p=>Number.isFinite(p.powerKw)))
  const recent = pointHistory(samples.power,0,'in1.p',24).samples.slice(-4)
  const mean = (recent[0].value+2*recent[1].value+2*recent[2].value+recent[3].value)/6
  assert.equal(power.trend.at(-2).powerKw,rounded(mean))
  const next = siteSummary('power',samples.power,interval)
  assert.equal(next.trend.at(-1).powerKw,rounded((power.powerKw+next.powerKw)/2))
  const storage = siteSummary('storage',samples.storage,interval)
  assert.equal(storage.trend.at(-1).powerKw,samples.storage.telemetry.energy.batteryKw)
  assert.equal(storage.today.energyKwh,null)
  assert.ok(storage.today.chargeKwh>0)
})

test('missing summaries do not become zero output or full coverage',()=>{
  const partial = {...solar,summaries:{'pv1.p':solar.summaries['pv1.p']}}
  const site = siteSummary('solar',partial,0)
  assert.equal(site.today.coverage,0.5)
  assert.ok(site.trend.every(p=>p.powerKw===null))
  assert.equal(pointHistory(partial,0,'pv2.p',24).today,undefined)
  const empty = siteSummary('solar',{...solar,summaries:undefined},0)
  assert.equal(empty.today.energyKwh,null)
  assert.equal(empty.yesterday.coverage,0)
})
