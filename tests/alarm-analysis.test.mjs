import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { alarmBins, alarmType, analyseAlarm, alarmTimeline, medianRestoration, readingsAround, replayRequestEnd, replaySamples, replayWindow } =
  await vite.ssrLoadModule('/src/alarmAnalysis.ts')
await vite.close()

const minute = 60_000
const now = Date.parse('2026-12-17T04:00:00Z')
const occurrence = now - 2 * 60 * minute
const current = { id: 'simulation-2', device: '进线', pointId: 'in1.i', message: '电流高于上限', level: 2,
  start: occurrence, end: occurrence + 8 * minute, acknowledgedAt: occurrence + 2 * minute }
const repeated = { ...current, id: 'simulation-1', start: occurrence - 40 * minute, end: occurrence - 30 * minute }
const nearby = { ...current, id: 'simulation-3', device: '空调', pointId: 'out3.i', start: occurrence + 4 * minute }
const unrelated = { ...current, id: 'simulation-4', device: '站点', pointId: null, message: '站级通信中断', start: occurrence + 58 * minute, end: null }

test('replay accepts uneven push timestamps, but preserves a short explicit outage', () => {
  const data = [0, 12, 24, 31, 37, 61].map((t,i) => ({time: occurrence + t * 1000, value: i === 3 ? null : i}))
  const range = { start: occurrence, end: occurrence + 65_000 }
  const push = replaySamples(data, range, 1, { transport: 'push' })
  assert.equal(push.gaps, 2)
  assert.equal(push.valid, 5)
  assert.equal(push.display[3].time, occurrence + 31000)
  assert.equal(push.display[3].value, null)
  assert.equal(replaySamples(data, range, 1).gaps, 4)
})

test('manual closure must not count as recovery or distort restoration time', () => {
  const manual = { ...current, end: current.start + minute, closedManually: true }
  assert.equal(medianRestoration([manual]), null)
  assert.equal(medianRestoration([manual, current]), 8 * minute)
  const entries = alarmTimeline(manual, { records: [], stationRule: { reason: '仪表退役', closedBy: '值长' } })
  assert.ok(!entries.some(e => e.type === 'recovery'))
  assert.equal(entries.find(e => e.type === 'manual')?.text, '仪表退役')
})

test('classifies recorded messages and keeps time association separate from repetition', () => {
  assert.equal(alarmType(current), 'threshold')
  assert.equal(alarmType(unrelated), 'communication')
  assert.equal(alarmType({ ...unrelated, message: '未知内容' }), 'other')
  const events = [current, repeated, nearby, unrelated]
  const fact = analyseAlarm(current, events, now)
  assert.deepEqual(fact.nearby.map(item => item.id), [nearby.id])
  assert.deepEqual(fact.repeated.map(item => item.id), [repeated.id])
  assert.deepEqual(fact.associatedDevices, [{ key: '空调', label: '空调', count: 1 }])
  assert.equal(fact.overlap, 1)
  assert.equal(fact.duration, 8 * minute)
  assert.equal(medianRestoration(events), 8 * minute)
  assert.equal(alarmBins(events, occurrence - 40 * minute, now).reduce((sum, item) => sum + item.count, 0), events.length)
  assert.ok(alarmBins(events, occurrence - 40 * minute, now).every(item => item.end > item.start))
})

test('range request preserves the retained interval and gaps split the plot', () => {
  const range = replayWindow(occurrence, 1)
  assert.equal(replayRequestEnd(range, 1, now), occurrence + 30 * minute)
  assert.equal(replayRequestEnd(replayWindow(now - 8 * 24 * 60 * minute, 1), 1, now), undefined)
  const values = [
    { time: occurrence - 10_000, value: 0 }, { time: occurrence, value: null }, { time: occurrence + 10_000, value: 5 },
    { time: occurrence + 100_000, value: 7 }, { time: range.end + 1, value: 10 },
  ]
  const reading = replaySamples(values, range, 1)
  assert.equal(reading.valid, 3)
  assert.equal(reading.gaps, 2)
  assert.equal(reading.display.length, 5)
  assert.deepEqual(readingsAround(reading.samples, occurrence, 1).map(row => row.value), [0, null])
})

test('orders available alarm and work records by their real timestamps', () => {
  const timeline = alarmTimeline(current, { records: [{ kind: 'acknowledge', actor: '值班员', message: '已查看', time: current.acknowledgedAt }] },
    { title: '检修工单', createdAt: occurrence + minute, records: [{ kind: 'status', actor: '检修员', message: '已处理', time: occurrence + 6 * minute }] })
  assert.deepEqual(timeline.map(item => item.type), ['start', 'order-create', 'acknowledge', 'order-status', 'recovery'])
  assert.equal(timeline.filter(item => item.type === 'acknowledge').length, 1)
})
