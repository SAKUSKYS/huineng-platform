import assert from 'node:assert/strict'
import test from 'node:test'
import { createEventNoticeTracker } from '../src/eventNoticeTracker.ts'

const now = 1_800_000_000_000
const event = (id, changes = {}) => ({
  id, pointId: 'out1.ia', device: '动力回路', message: '电流高于 140 A 上限',
  level: 2, start: now, end: null, ...changes,
})

function session() {
  const entries = new Map()
  return { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value) }
}

test('first sync leaves history silent and summarizes active alarms only once per tab', () => {
  const storage = session()
  const historical = event('past', { start: now - 20_000, end: now - 10_000 })
  const normal = event('active-a', { level: 1 })
  const urgent = event('active-b', { level: 3, device: '进线回路' })
  const alarms = [historical, normal, urgent]
  const first = createEventNoticeTracker(storage)
  assert.deepEqual(first.observeAlarms([historical], now), [])

  const newStorage = session()
  const newTab = createEventNoticeTracker(newStorage)
  const [summary] = newTab.observeAlarms(alarms, now)
  assert.equal(summary.kind, 'initial')
  assert.equal(summary.level, 3)
  assert.match(summary.title, /2 条/)
  assert.match(summary.message, /进线回路/)
  assert.deepEqual(newTab.observeAlarms(alarms, now + 500), [])
  assert.deepEqual(createEventNoticeTracker(newStorage).observeAlarms(alarms, now + 1_000), [])
})

test('reports a new event and explicit recovery once despite gaps, acknowledgment, stale reads and refresh', () => {
  const storage = session()
  const tracker = createEventNoticeTracker(storage)
  const alarm = event('alarm', { start: now + 500 })
  tracker.observeAlarms([], now)
  const [opened] = tracker.observeAlarms([alarm], now + 1_000, () => 'A 相电流')
  assert.equal(opened.kind, 'alarm')
  assert.equal(opened.alarmId, alarm.id)
  assert.equal(opened.title, alarm.device)
  assert.match(opened.message, /^A 相电流/)
  assert.deepEqual(tracker.observeAlarms([], now + 2_000), [])
  assert.deepEqual(tracker.observeAlarms([{ ...alarm, acknowledgedAt: now + 1_500 }], now + 3_000), [])

  const reloaded = createEventNoticeTracker(storage)
  const done = { ...alarm, end: now + 4_000 }
  const [closed] = reloaded.observeAlarms([done], now + 5_000)
  assert.equal(closed.kind, 'recovery')
  assert.equal(closed.id, opened.id)
  assert.equal(closed.time, done.end)
  assert.deepEqual(reloaded.observeAlarms([alarm], now + 6_000), [])
  assert.deepEqual(reloaded.observeAlarms([done], now + 7_000), [])
  const [again] = reloaded.observeAlarms([{ ...alarm, start: now + 7_500 }], now + 8_000)
  assert.equal(again.kind, 'alarm')
  assert.notEqual(again.id, opened.id)
})

test('reports a completed event between polls and ignores older history added to the response', () => {
  const tracker = createEventNoticeTracker()
  const earlier = event('historical', { start: now - 3_000, end: now - 1_000 })
  const quick = event('quick', { start: now + 1_000, end: now + 2_000 })
  tracker.observeAlarms([], now)
  const notices = tracker.observeAlarms([earlier, quick], now + 3_000)
  assert.deepEqual(notices.map(({ kind, alarmId }) => [kind, alarmId]), [['recovery', quick.id]])
})

test('station communication notices use the alarm lifecycle and original ID', () => {
  const tracker = createEventNoticeTracker()
  const station = event('station', { pointId: null, device: '园区示例站', message: '站级通信中断，测点停止更新', level: 3 })
  tracker.observeAlarms([], now - 1_000)
  assert.deepEqual(tracker.observeTelemetry({ connected: true, time: now }), [])
  const [down] = tracker.observeAlarms([station], now + 1_000)
  assert.equal(down.kind, 'communication-lost')
  assert.equal(down.alarmId, station.id)
  assert.equal(down.title, '站级通信中断')
  assert.equal(down.message, '园区示例站 · 测点停止更新')
  assert.deepEqual(tracker.observeTelemetry({ connected: true, time: now + 2_000 }), [])
  const [up] = tracker.observeAlarms([{ ...station, end: now + 3_000 }], now + 4_000)
  assert.equal(up.kind, 'communication-restored')
  assert.equal(up.id, down.id)
  assert.equal(up.alarmId, station.id)
  assert.equal(up.title, '站级通信恢复')
  assert.equal(up.message, '园区示例站 · 测点已恢复采集')
})

test('requires consecutive transport checks, preserves alarm lifecycles, and remembers outages across reload', () => {
  const storage = session()
  const tracker = createEventNoticeTracker(storage)
  tracker.observeAlarms([event('pending')], now)
  assert.deepEqual(tracker.observeTelemetry({ connected: false, time: now + 1_000 }), [])
  assert.deepEqual(tracker.observeTelemetry({ connected: true, time: now + 2_000 }), [])
  assert.deepEqual(tracker.observeTelemetry({ connected: false, time: now + 3_000 }), [])
  const [down] = tracker.observeTelemetry({ connected: false, time: now + 4_000 })
  assert.equal(down.kind, 'communication-lost')
  assert.equal(down.alarmId, undefined)
  assert.deepEqual(tracker.observeTelemetry({ connected: false, time: now + 5_000 }), [])
  assert.deepEqual(tracker.observeTelemetry({ connected: true, time: now + 6_000 }), [])
  assert.deepEqual(tracker.observeTelemetry({ connected: false, time: now + 7_000 }), [])

  const reloaded = createEventNoticeTracker(storage)
  assert.deepEqual(reloaded.observeTelemetry({ connected: true, time: now + 8_000 }), [])
  const [up] = reloaded.observeTelemetry({ connected: true, time: now + 9_000 })
  assert.equal(up.kind, 'communication-restored')
  assert.equal(up.id, down.id)
  assert.deepEqual(reloaded.observeAlarms([event('pending')], now + 10_000), [])
  assert.equal(reloaded.observeAlarms([event('pending', { end: now + 11_000 })], now + 12_000)[0].kind, 'recovery')
})

test('continues live deduplication when session storage throws', () => {
  const unavailable = () => { throw new Error('storage disabled') }
  const tracker = createEventNoticeTracker({ getItem: unavailable, setItem: unavailable })
  tracker.observeAlarms([], now)
  const recent = event('recent', { start: now + 1_000 })
  assert.equal(tracker.observeAlarms([recent], now + 2_000).length, 1)
  assert.deepEqual(tracker.observeAlarms([recent], now + 3_000), [])
})
