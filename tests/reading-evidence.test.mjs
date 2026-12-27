import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
const { isLivePoint, lastReading, readingReason, equipmentSummary, deviceHealth, invalidateFrame, nextDeadline,
  expireReadings, sourceLabel, sourceBadge } = await vite.ssrLoadModule('/src/readingEvidence.ts')
await vite.close()

const t = 1700000000000
const delivery = { connected: true, sentAt: t + 26000, staleMs: 8000, freshMs: 30000 }
const power = { id: 'in.p', device: '电表', time: t, value: 0, quality: 'good' }
const current = { ...power, id: 'in.i', time: t + 24000, value: 110.5, quality: 'alarm' }
const silent = { ...power, id: 'out.p', value: null, quality: 'stale', staleReason: 'missing',
  lastValid: { time: t + 1000, value: 12 } }
const frame = { delivery, points: [power, current, silent], energy: { loadKw: 22 } }

test('routine views omit the generation badge without discarding data origin or interruptions', () => {
  const generated = sourceLabel({ mode: 'simulation' })
  assert.equal(generated, '网关生成')
  assert.equal(sourceBadge(generated), '')
  assert.equal(sourceBadge(generated + ' · 历史读取失败'), '历史读取失败')
  assert.equal(sourceBadge(sourceLabel({ mode: 'ingest' })), '设备上报')
  for (const state of ['等待网关首次上报', '网关上报中断', '本地测算', '未绑定']) assert.equal(sourceBadge(state), state)
})

test('source timestamps and zero survive the two independent deadlines', () => {
  assert.equal(nextDeadline(frame), t + 30000)
  assert.equal(expireReadings(frame, t + 29999), frame)
  const partial = expireReadings(frame, t + 30000)
  assert.equal(partial.delivery.connected, true)
  assert.equal(partial.energy, frame.energy)
  assert.equal(partial.points[0].value, null)
  assert.deepEqual(lastReading(partial.points[0]), { time: t, value: 0 })
  assert.equal(readingReason(partial.points[0], delivery), 'sampleExpired')
  assert.equal(isLivePoint(partial.points[1]), true)
  assert.equal(partial.points[1], current)
  assert.equal(nextDeadline(partial), t + 31000)
  const second = expireReadings(partial, t + 31000)
  assert.equal(second.points[2].staleReason, 'sampleExpired')
  assert.equal(nextDeadline(second), t + 34000)
  const lost = expireReadings(second, t + 34000)
  assert.equal(lost.delivery.connected, false)
  assert.equal(lost.energy, null)
  assert.ok(lost.points.every(p => !isLivePoint(p) && p.staleReason === 'gatewayTimeout'))
  assert.deepEqual(lastReading(lost.points[1]), { time: current.time, value: current.value })
  assert.deepEqual(lastReading(lost.points[2]), silent.lastValid)
  assert.equal(nextDeadline(lost), Infinity)
  assert.equal(power.value, 0)
})

test('equipment code decides grouping, a missing frame alone cannot prove a meter stopped', () => {
  const state = equipmentSummary(frame.points, delivery)
  assert.equal(state.total, 2)
  assert.equal(state.online, 1)
  assert.equal(state.unknown, 1)
  const partial = expireReadings(frame, t + 31000)
  const result = equipmentSummary(partial.points, delivery)
  assert.equal(result.health.get('in'), 'partial')
  assert.equal(result.health.get('out'), 'offline')
  assert.equal(deviceHealth([{ ...silent, staleReason: 'deviceOffline' }], delivery), 'offline')
  assert.equal(deviceHealth([], delivery), 'unknown')
})

test('browser failure, gateway timeout, clock skew and empty frames stay distinct', () => {
  const failed = invalidateFrame(invalidateFrame(frame, 'requestFailed'), 'requestFailed')
  assert.equal(deviceHealth(failed.points, failed.delivery), 'unknown')
  assert.equal(readingReason(failed.points[0], failed.delivery), 'requestFailed')
  assert.deepEqual(lastReading(failed.points[0]), { time: t, value: 0 })
  const link = { ...delivery, connected: false }
  assert.equal(readingReason({ ...silent, staleReason: 'clockSkew' }, link), 'clockSkew')
  assert.equal(readingReason(silent, { ...link, sentAt: null }), 'waiting')
  assert.equal(deviceHealth([silent], link), 'disconnected')
  assert.equal(lastReading({ ...silent, lastValid: null }), null)
  assert.equal(lastReading({ ...silent, lastValid: { time: 0, value: 0 } }), null)
  assert.equal(nextDeadline({ ...frame, delivery: { ...delivery, freshMs: undefined } }), t + 34000)
})

test('individual gateway clocks, first contact and timeouts stay independent', () => {
  const a = { ...power, gatewayId:'a' }
  const b = { ...current, gatewayId:'b' }
  const channels = [
    { ...delivery, gatewayId:'a', freshMs:27000 },
    { ...delivery, gatewayId:'b', freshMs:9000 },
    { ...delivery, gatewayId:'c', sentAt:null, connected:false },
  ]
  const multi = { ...delivery, freshMs:1000, channels }
  const input = { delivery:multi, points:[a,b] }
  assert.equal(nextDeadline(input), t+27000)
  const expired = expireReadings(input, t+27000)
  assert.equal(expired.points[0].staleReason,'sampleExpired')
  assert.equal(expired.points[1],b)
  assert.equal(nextDeadline(expired),t+33000)
  const stopped = { ...multi, channels:channels.map(c=>({...c,connected:false})) }
  assert.equal(readingReason({ ...a, gatewayId:'c' }, stopped), 'waiting')
  assert.equal(readingReason(a, stopped), 'gatewayTimeout')
  assert.equal(deviceHealth([a], stopped), 'disconnected')
  assert.equal(deviceHealth([{ ...a, gatewayId:'c' }], stopped), 'unknown')
  assert.equal(readingReason({ ...a, gatewayId:'other' }, multi),'unknown')
})
