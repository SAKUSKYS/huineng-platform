import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { dashboardSnapshot: update, dashboardTrend: plot } = await vite.ssrLoadModule('/src/dashboardSamples.ts')
await vite.close()

const start = 1_700_000_000_000
function frame(time, value, gateway = 'first', intervalMs = 1000) {
  return {
    timestamp: start + 60000, delivery: { channels: [{ gatewayId: gateway, intervalMs, connected: true }] },
    points: [{ id:'meter.p', gatewayId: gateway, quality:'good', time: start + time, value }],
  }
}
const rows = result => result.get('meter.p')

test('each point follows its own clock, including zero and repeated gateway heartbeats', () => {
  const first = update(new Map(), frame(0,0), false)
  const heartbeat = update(first, { ...frame(0,0), timestamp: start + 63000 }, false)
  assert.equal(rows(first), rows(heartbeat))
  assert.equal(rows(first)[0].time, start)
  assert.equal(rows(first)[0].value, 0)
  const newer = update(heartbeat, frame(1000, 6), false)
  assert.equal(plot(rows(newer)).count, 2)
  assert.equal(rows(update(newer, frame(-500, 9), false)),rows(newer))
})

test('dropouts append a single gap and never replace a device timestamp with the poll clock', () => {
  let state = update(new Map(), frame(0,1), false)
  for (let i=0; i<35; i++) state = update(state,frame(1000,9), true)
  assert.deepEqual(rows(state).map(r=>r.time), [start,start])
  assert.equal(plot(rows(state)).last,null)
  state = update(state,frame(0,1),false)
  assert.equal(plot(rows(state)).count,1)
  state = update(state,frame(1000,4),false)
  assert.equal(plot(rows(state)).path.match(/M/g).length,2)
  const missing = frame(2000,9)
  missing.delivery.channels[0].connected=false
  assert.equal(plot(rows(update(state,missing,false))).last,null)
})

test('changes of channel, long pauses and slow devices are distinguished', () => {
  let state = update(new Map(), frame(0,1),false)
  state = update(state,frame(20000,2),false)
  assert.equal(plot(rows(state)).path.match(/M/g).length,2)
  state = update(state, frame(0,3,'second',10000),false)
  assert.equal(plot(rows(state)).count,1)
  state = update(state,frame(10000,4,'second',10000),false)
  assert.equal(plot(rows(state)).path.match(/M/g).length,1)
  for (let i=2; i<25; i++) state=update(state,frame(i*10000,i,'second',10000),false)
  assert.equal(rows(state).length,20)
  assert.equal(update(state,{ points:[] },false).size,0)
})
