import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
})
const { demandBranchShares, demandDates, demandDays } = await vite.ssrLoadModule('/src/demandAnalysis.ts')
const { siteDayStart } = await vite.ssrLoadModule('/src/energyCalendar.ts')
await vite.close()

const minute = 60_000
const date = '2026-12-17'
const midnight = siteDayStart(date)
const readings = values => values.map((value, index) => ({ value, time: midnight + index * 5 * minute }))

test('calculates complete quarter-hour demand and preserves zero and gaps', () => {
  const [day] = demandDays(readings([0, 0, 0, 0, 9, 9, 9, null, 9, 9, 9]), [date], 0, 60, midnight + 53 * minute)
  assert.deepEqual(day.slots.map(slot => slot.demand), [0, 7.5, null])
  assert.equal(day.peak.start, midnight + 15 * minute)
  assert.equal(day.validWindows, 2)
  assert.equal(day.slots[2].coverage, 1 / 3)
  assert.ok(Math.abs(day.coverage - 7 / 9) < 1e-10)
})

test('does not calculate quarter-hour demand across sparsely sampled history', () => {
  const samples = [{ time: midnight, value: 6 }, { time: midnight + 15 * minute, value: 8 }]
  const [day] = demandDays(samples, [date], 0, 15, midnight + 15 * minute)
  assert.equal(day.peak, null)
  assert.equal(day.coverage, 0)
})

test('compares branches over the same complete window and withholds partial proportions', () => {
  const window = { start: midnight, end: midnight + 15 * minute }
  const full = demandBranchShares([readings([10, 10, 10, 10]), readings([30, 30, 30, 30])], window)
  assert.deepEqual(full, { demand: [10, 30], shares: [0.25, 0.75], coverage: 1 })
  const partial = demandBranchShares([readings([10, 10, 10, 10]), readings([30, null, 30, 30])], window)
  assert.deepEqual(partial, { demand: [null, null], shares: [null, null], coverage: 1 / 3 })
})

test('fills seven-day and monthly calendars in Beijing time without adding future dates', () => {
  const latest = siteDayStart('2026-12-18') + minute
  assert.deepEqual(demandDates(date, 'day', latest), [date])
  assert.deepEqual(demandDates(date, 'week', latest), Array.from({ length: 7 }, (_, index) => `2026-12-${index + 11}`))
  const month = demandDates(date, 'month', latest)
  assert.equal(month.length, 18)
  assert.equal(month[0], '2026-12-01')
  assert.equal(month.at(-1), '2026-12-18')
})
