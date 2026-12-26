import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'
const vite = await createServer({
  configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
})
const { assessResponse, readCases, responseError, responseStatistics, responseReadings } = await vite.ssrLoadModule('/src/demandResponse.ts')
await vite.close()

const date = '2026-12-21'
const prior = '2026-12-20'
const start = Date.parse(date + 'T00:00:00+08:00')
const input = { date, from: 0, to: 2, target: 10, price: 1.5, basis: 'mean', compare: prior }
const readings = Array.from({ length: 48 }, () => ({ actual: 70, baseline: 90, samples: 5, complete: true, coverage: 1 }))
const withFirst = patch => [{ ...readings[0], ...patch }, ...readings.slice(1)]
const event = { ...input, name: '试算一', savedAt: start, capturedAt: start, readings }

test('response uses signed net energy including increased use and caps payouts at target', () => {
  const r = assessResponse(input, readings)
  assert.equal(r.average, 20)
  assert.equal(r.achievement, 200)
  assert.equal(r.payout, 15)
  const high = assessResponse(input, withFirst({ actual: 105 }))
  assert.equal(high.net, 2.5)
  assert.equal(high.achievement, 25)
  assert.equal(high.payout, 0)
  assert.equal(assessResponse(input, withFirst({ actual: -20 })).net, 55)
  assert.equal(assessResponse(input, withFirst({ actual: 0 })).net, 55)
})

test('incomplete periods, missing actuals and invalid baselines never qualify or pay', () => {
  for (const patch of [{ actual: null }, { coverage: .98 }, { complete: false }, { samples: 1 },
    { baseline: null }, { baseline: 0 }, { baseline: -1 }]) {
    const r = assessResponse(input, withFirst(patch))
    assert.equal(r.met, false)
    assert.equal(r.net, null)
    assert.equal(r.achievement, null)
    assert.equal(r.payout, null)
  }
  for (const patch of [{ price: -1 }, { target: 0 }, { to: 0 }, { basis: 'date', compare: date }]) {
    assert.ok(responseError({ ...input, ...patch }))
  }
})

test('uses actual half hour samples for selected historical reference dates', () => {
  const history = [2, 1, 0].flatMap(d => Array.from({ length: 7 }, (_, i) => ({ time: start - d * 86400000 + i * 300000, value: 30 + 15 * d })))
  const end = start + 1800000
  assert.equal(responseReadings(history, end, date, 'date', '2026-12-19')[0].baseline, 60)
  assert.equal(responseReadings(history, end, date, 'prior', prior)[0].baseline, 45)
  assert.equal(responseReadings(history, end, date, 'mean', prior)[0].baseline, null)
})

test('saved snapshots retain prior values and aggregate newest valid non-overlapping scenarios only', () => {
  const cases = readCases(JSON.stringify([event, { ...event, savedAt: start + 10, to: 3 },
    { ...event, savedAt: start + 20, readings: withFirst({ baseline: 0 }) }, { ...event, from: 3, to: 5 }]))
  const stats = responseStatistics(cases)
  assert.equal(stats.rows.length, 4)
  assert.equal(stats.counted.length, 2)
  assert.equal(stats.net, 50)
  assert.equal(stats.payout, 37.5)
  assert.equal(stats.rows.filter(row => row.overlap).length, 1)
  assert.throws(() => readCases(JSON.stringify([{ ...event, readings: [] }])))
})
