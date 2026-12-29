// node --test experience/tools/test-monitoring.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { monitoring } from '../monitoring.mjs'
import { frameAt } from '../portal/replay.mjs'

const sites = JSON.parse(execFileSync(
  process.env.PYTHON || (process.platform==='win32'?'python':'python3'),
  ['-B','-X','utf8','-c',[
    'import json',
    'from experience.tools.replay import PROJECTS, build_replay',
    'from experience.tools.monitoring import observations',
    'sites = {}',
    'for site in PROJECTS:',
    '    sample = build_replay(site)',
    '    sites[site] = dict(telemetry=sample["telemetry"], frames=sample["frames"], data=observations(site, sample))',
    'print(json.dumps(sites, ensure_ascii=False, allow_nan=False, separators=(",",":")))',
  ].join('\n')],
  {cwd:fileURLToPath(new URL('../../',import.meta.url)), maxBuffer:8*1024*1024, encoding:'utf8'},
))

for (const [site,sample] of Object.entries(sites)) {
  const load = name=>{
    assert.equal(name,'monitoring-'+site)
    return sample.data
  }
  const request = (path,frame,params={},expected=200)=>monitoring(path,new URLSearchParams(params),frame,load,
    (body,status=200)=>{assert.equal(status,expected,path);return body})
  test(site+' gateway timing, events, camera links and read-only switches',async()=>{
    const dt = sample.telemetry.delivery.intervalMs
    const cycle = dt*(sample.frames.length+1)
    for (let elapsed=0;elapsed<=cycle;elapsed+=dt) {
      const frame = frameAt(sample,elapsed)
      const fire = await request('fire-monitoring',frame)
      const video = await request('equipment-monitoring',frame)
      const vision = await request('vision-monitoring',frame)
      assert.ok(fire.sensors.length && video.cameras.length)
      for (const feed of [fire,video,vision]) {
        assert.equal(feed.generatedAt,frame.timestamp)
        assert.ok(feed.events.every(e=>e.time<=frame.timestamp && (!e.endedAt || e.endedAt<=frame.timestamp)))
        for (const item of feed.sensors || feed.cameras) {
          assert.equal(item.time,frame.timestamp)
          assert.ok(feed.channels.some(c=>c.gatewayId===item.gatewayId && c.lastAt===frame.timestamp))
        }
      }
      assert.ok(video.cameras.every(c=>!c.detector && !c.classes.length))
      assert.ok(video.events.every(e=>!('score' in e)))
      const control = await request('station-control',frame)
      assert.equal(control.canControl,false)
      assert.equal(control.points.length,['enterprise','power'].includes(site)?3:0)
      for (const p of control.points) {
        assert.ok(p.blocked)
        assert.equal(p.value,frame.points.find(row=>row.id===p.pointId).value)
        assert.equal(p.sampleTime,frame.timestamp)
      }
    }
    const frame = frameAt(sample,cycle-dt)
    for (const camera of sample.data.cameras) {
      const report = await request('vision-monitoring',frame,{camera:camera.id})
      assert.equal(report.track.camera,camera.id)
      assert.equal(report.track.frames,camera.frames)
      assert.ok(existsSync(new URL('../../public/patrol/'+camera.id+'.mp4',import.meta.url)))
      for (const id of camera.devices)
        assert.ok(frame.points.some(p=>p.id.startsWith(id+'.') && (!p.gatewayId || p.gatewayId===camera.gatewayId)))
    }
    for (const minutes of [30,360,1440]) {
      const report = await request('fire-monitoring',frame,{point:'pump.pressure',minutes})
      const samples = report.trend.samples
      const point = report.sensors.find(p=>p.id===report.trend.id)
      assert.deepEqual(samples.at(-1),[frame.timestamp,point.value,point.state])
      assert.ok(samples.every(([t],i)=>t>=frame.timestamp-minutes*60000 && (!i || t>samples[i-1][0])))
    }
    await request('fire-monitoring',frame,{point:'unknown'},404)
    await request('vision-monitoring',frame,{camera:'unknown'},404)
    await request('vision-monitoring',frame,{camera:'pump',at:frame.timestamp+1},410)
    await request('equipment-monitoring',{...frame,timestamp:frame.timestamp+1},{},503)
    assert.equal(await request('not-a-monitoring-route',frame),undefined)
  })
}
