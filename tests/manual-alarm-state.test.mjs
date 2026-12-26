import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
})
// The operations module initializes its current route when imported.
globalThis.window = { location: { hash: '#/alarms', origin: 'https://example.invalid' }, addEventListener() {} }
const [{ createEventNoticeTracker }, { recentInbox }, { deviceJournal, filterJournal },
  { alarmState, alarmStateLabel }] = await Promise.all(
  ['eventNoticeTracker', 'inbox', 'deviceJournal', 'alarmLevels'].map(name => vite.ssrLoadModule('/src/' + name + '.ts'))
).finally(async () => {
  delete globalThis.window
  await vite.close()
})

const now = 1_800_000_000_000
const open = { id: 'simulation-12', device: '1号进线', pointId: 'in1.ia', message: '电流高限',
  level: 2, start: now - 3000, end: null, acknowledgedAt: null }
const manual = { ...open, end: now - 1000, closedManually: true }
const recovered = { ...open, id: 'simulation-13', end: now - 500 }

test('manual closure is silent and remains terminal after an old response or reload', () => {
  const map = new Map()
  const storage = { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value) }
  const tracker = createEventNoticeTracker(storage)
  tracker.observeAlarms([], now - 4000)
  assert.equal(tracker.observeAlarms([open], now - 2000)[0].kind, 'alarm')
  assert.deepEqual(tracker.observeAlarms([manual], now), [])
  const reloaded = createEventNoticeTracker(storage)
  assert.deepEqual(reloaded.observeAlarms([open], now + 1000), [])
  assert.deepEqual(reloaded.observeAlarms([{ ...open, end: manual.end }], now + 2000), [])
  assert.deepEqual(reloaded.observeAlarms([manual], now + 3000), [])
})

test('manual closures between polls do not suppress genuine recoveries or raise initial alerts', () => {
  const tracker = createEventNoticeTracker()
  tracker.observeAlarms([], now - 5000)
  const notices = tracker.observeAlarms([manual, recovered], now)
  assert.deepEqual(notices.map(item => [item.alarmId, item.kind]), [[recovered.id, 'recovery']])
  assert.deepEqual(createEventNoticeTracker().observeAlarms([manual, recovered], now), [])
})

test('inbox separates operator closure, recovery and existing open read markers', () => {
  const ongoing = { ...open, id: 'simulation-14' }
  const events = [manual, recovered, ongoing]
  assert.deepEqual(events.map(alarmState), ['manual', 'recovered', 'active'])
  assert.deepEqual(events.map(alarmStateLabel), ['人工结束', '已恢复', '未恢复'])
  const messages = recentInbox([...events, manual], [], [], now)
  assert.deepEqual(messages.map(m => [m.id, m.state, m.time]), [
    ['alarm:simulation-13:recovered', '已恢复', recovered.end],
    ['alarm:simulation-12:manual', '人工结束', manual.end],
    ['alarm:simulation-14:open', '未恢复', open.start],
  ])
})

test('the journal records the end time without simulating recovery or acknowledgment', () => {
  const events = deviceJournal(open.device, true, [manual, recovered], [], [], [])
  const manualRows = events.filter(e => e.alarm.id === manual.id)
  assert.equal(manualRows.length, 2)
  assert.equal(manualRows[0].time, manual.end)
  assert.equal(manualRows[0].action, '人工结束告警')
  assert.ok(manualRows.every(row => row.pending && row.state === '人工结束 · 待确认'))
  assert.equal(events.filter(e => e.action === '告警恢复').length, 1)
  assert.deepEqual(filterJournal(events, 'alarm', 'active', '', '', ''), [])
  const acknowledged = { ...manual, acknowledgedAt: now }
  const [entry] = deviceJournal(open.device, false, [acknowledged], [], [], [])
  assert.equal(entry.state, '人工结束 · 已确认')
  assert.equal(entry.pending, false)
})
