import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
})
const { forecastLoad, reviewLoad, adjustPlan, parsePlan, planStorageKey } = await vite.ssrLoadModule('/src/loadPlanning.ts')
const { siteDayStart, DAY } = await vite.ssrLoadModule('/src/energyCalendar.ts')
await vite.close()

const date = '2026-12-21'
const midnight = siteDayStart(date)
const interval = 300_000
const period = (days, kw) => Array.from({ length: 7 }, (_, i) =>
  ({ time: midnight - days * DAY + i * interval, value: typeof kw === 'function' ? kw(i) : kw }))
const predict = (samples, end = midnight + DAY) => forecastLoad(samples, date, end)
const edit = { from: 0, to: 48, amount: 0, mode: 'scale', threshold: 10 }

test('Beijing half-hour replay withholds target and day-ahead data, averages complete intervals', () => {
  const slots = predict([...period(3, i => i * 2), ...period(2, 14), ...period(1, 500), ...period(0, 13)])
  assert.equal(slots.length, 48)
  assert.equal(slots[0].at, Date.parse('2026-12-20T16:00:00Z'))
  assert.equal(slots[47].label, '23:30–24:00')
  assert.equal(slots[0].forecast, 10)
  assert.equal(slots[0].count, 2)
  assert.ok(Math.abs(slots[0].basis[0].value - 14) < 1e-10)
  assert.deepEqual(slots[0].basis.slice(1).map(d => d.value), [6, null, null, null])
  const report = reviewLoad(slots)
  assert.equal(report.matched, 1)
  assert.equal(report.energy, 5)
  assert.ok(Math.abs(report.actualEnergy - 6.5) < 1e-10)
  assert.ok(Math.abs(report.mae - 3) < 1e-10)
  assert.ok(Math.abs(report.wape - 3 / 13 * 100) < 1e-10)
  assert.ok(Math.abs(report.delta - 1.5) < 1e-10)
})

test('withholds partial, null, sparse and future actuals and requires two complete reference days', () => {
  const incomplete = [...period(4, i => i === 1 ? null : 8), ...period(3, 5).filter((_, i) => i !== 2), ...period(2, 0)]
  assert.equal(predict(incomplete)[0].count, 1)
  assert.equal(predict(incomplete)[0].forecast, null)
  const samples = [...period(5, 0), ...incomplete, ...period(0, i => i === 5 ? null : 0)]
  assert.equal(predict(samples)[0].forecast, 0)
  assert.equal(reviewLoad(predict(samples)).slots[0].status, '缺测')
  const future = reviewLoad(predict(samples, midnight + interval))
  assert.equal(future.slots[0].status, '待结算')
  assert.equal(future.actualEnergy, null)
  assert.equal(future.mae, null)
  assert.equal(future.wape, null)
})

test('zero actual and zero plan are distinct from missing and never divide by zero', () => {
  const baseline = Array(48).fill(0)
  const plan = adjustPlan(baseline, edit, 10)
  const full = reviewLoad(predict(period(0, 0)), plan)
  assert.equal(full.mae, 0)
  assert.equal(full.wape, null)
  assert.equal(full.exceeded, 0)
  const miss = reviewLoad(predict(period(0, 1)), plan)
  assert.equal(miss.exceeded, 1)
  assert.equal(miss.slots[0].rate, null)
  assert.equal(miss.slots[0].status, '超计划')
  assert.equal(miss.slots[1].status, '缺测')
})

test('edits affect only selected slots and retain the original forecast, inclusive threshold and strict input checks', () => {
  const baseline = Array(48).fill(20)
  baseline[1] = null
  const plan = adjustPlan(baseline, { ...edit, amount: -50, to: 2 }, 1)
  assert.deepEqual(plan.values.slice(0, 3), [10, null, 20])
  assert.equal(reviewLoad(predict(period(0, 11)), plan).exceeded, 0)
  assert.equal(reviewLoad(predict(period(0, 8)), plan).slots[0].status, '低于计划')
  const direct = adjustPlan(baseline, { ...edit, mode: 'set', from: 1, to: 2, amount: 5 }, 2, plan)
  assert.deepEqual(direct.values.slice(0, 3), [10, 5, 20])
  const restored = adjustPlan(baseline, { ...edit, mode: 'restore' }, 3, direct)
  assert.deepEqual(restored.values, baseline)
  assert.equal(restored.createdAt, 1)
  assert.equal(restored.updatedAt, 3)
  for (const invalid of [{ amount: '' }, { threshold: NaN }, { threshold: 101 }, { from: -1 }, { to: 0 }, { amount: -101 }]) {
    assert.throws(() => adjustPlan(baseline, { ...edit, ...invalid }, 4))
  }
  assert.deepEqual(parsePlan(JSON.stringify(restored)), restored)
  assert.throws(() => parsePlan(JSON.stringify({ ...restored, values: [0] })))
})

test('draft keys isolate users, sites, sources, circuits and target dates without string delimiter collisions', () => {
  const scope = ['user', 'site', 'ingest', 'in1.p', date]
  const key = planStorageKey(...scope)
  for (let i = 0; i < scope.length; i++) {
    assert.notEqual(key, planStorageKey(...scope.map((s, j) => i === j ? s + '-2' : s)))
  }
})
