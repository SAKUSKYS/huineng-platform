import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile:false, appType:'custom',
  optimizeDeps:{ noDiscovery:true, include:[] }, server:{ middlewareMode:true, ws:false, watch:null } })
const { solarDevices, solarFrame, solarHistory, dayGeneration, plantRating } = await vite.ssrLoadModule('/src/solarFleet.ts')
const { expireReadings, nextDeadline } = await vite.ssrLoadModule('/src/readingEvidence.ts')
await vite.close()

const now = 1798000000000
const bindings = [7,12].map((id,i) => ({ deviceId:'pv' + id, name:'逆变器 ' + id, gatewayId:'gateway-' + id, address:'1',
  model:'solar-inverter', dcKwp:i ? 120 : 80, ratedKw:i ? 110 : 70 }))
const channels = bindings.map((b,i) => ({ gatewayId:b.gatewayId, mode:'simulation', sentAt:now - i*3000, staleMs:8000,
  connected:true, devices:[b.deviceId] }))
const points = bindings.flatMap((b,i) => Object.entries({ p:i ? 63 : 0, irr:i ? 800 : 200 }).map(([key,value]) => ({
  id:b.deviceId + '.' + key, device:b.name, gatewayId:b.gatewayId, unit:key === 'p' ? 'kW' : 'W/m²',
  time:channels[i].sentAt, value, quality:'good' })))
const frame = { timestamp:now, delivery:{ ...channels[0],channels }, points, site:{ bindings }, scenario:'normal' }
const devices = solarDevices(frame)

test('dynamic IDs and capacity-weighted irradiance use channel timestamps and preserve valid zero', () => {
  assert.deepEqual(devices.map(d => d.code),['pv7','pv12'])
  assert.equal(plantRating(devices).dc,200)
  assert.equal(plantRating(devices).ac,180)
  assert.equal(solarFrame(devices).points.get('p').value,63)
  assert.equal(solarFrame(devices).points.get('irr').value,560)
  const wrong = solarDevices({ ...frame, points:points.map(p => p.id === 'pv7.p' ? { ...p,gatewayId:'gateway-12' } : p) })
  assert.equal(solarFrame(wrong).points.has('p'),false)
})

test('each channel expires independently and no other value replaces missing station output', () => {
  assert.equal(nextDeadline(frame),now + 5000)
  const partial = expireReadings(frame,now + 5000)
  assert.equal(partial.delivery.connected,true)
  assert.equal(partial.delivery.channels[1].connected,false)
  assert.equal(partial.points[2].staleReason,'gatewayTimeout')
  assert.deepEqual(partial.points[2].lastValid,{ time:now-3000,value:63 })
  assert.equal(solarDevices(partial)[0].points.get('p').value,0)
  assert.equal(solarFrame(solarDevices(partial)).points.has('p'),false)
  assert.equal(nextDeadline(partial),now + 8000)
  assert.equal(expireReadings(partial,now + 8000).delivery.connected,false)
})

test('align only valid intervals and keep backfill evidence separate from missing values', () => {
  const samples = entries => entries.map(([time,value,backfilled]) => ({ time,value,backfilled }))
  const backfillRanges = [{ start:1000,end:1200,receivedAt:5000,count:2 }]
  const history = new Map([
    ['pv7.p',{ samples:samples([[0,5],[2000,15],[3000,null],[4000,0],[500000,5]]),backfillRanges }],
    ['pv12.p',{ samples:samples([[1000,10,true],[2000,10],[3500,20],[4000,0],[6000,12]]) }],
  ])
  const curve = solarHistory(devices,history,'p')
  assert.deepEqual(curve.samples.map(s => s.value),[null,20,25,null,null,0,null,null])
  assert.equal(curve.samples[1].backfilled,true)
  assert.deepEqual(curve.backfillRanges,backfillRanges)
  assert.equal(solarHistory([devices[0]],history,'p').samples,history.get('pv7.p').samples)
})

test('day totals use original energy and mean coverage, including partial and missing reports', () => {
  const history = new Map([
    ['pv7.p',{ today:{ energyKwh:0,coverage:.25 },yesterday:{ energyKwh:null,coverage:0 } }],
    ['pv12.p',{ today:{ energyKwh:50,coverage:.75 },yesterday:{ energyKwh:30,coverage:1 } }],
  ])
  assert.deepEqual(dayGeneration(devices,history,'today'),{ energy:50,coverage:.5,partial:false })
  assert.deepEqual(dayGeneration(devices,history,'yesterday'),{ energy:30,coverage:.5,partial:true })
  assert.equal(dayGeneration([devices[0]],history,'yesterday').energy,null)
})
