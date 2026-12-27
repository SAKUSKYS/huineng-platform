import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const server = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { prepareCircuits } = await server.ssrLoadModule('/src/energyFlow.ts')
const { consumption, budgetUsage, completeDays, observedDays, compareProject, decodeEfficiency } =
  await server.ssrLoadModule('/src/energyEfficiency.ts')
await server.close()

const end = Date.parse('2026-12-21T10:00:00+08:00')
const startToday = Date.parse('2026-12-21T00:00:00+08:00')
const step = 300_000, hour = 3_600_000, day = 24 * hour
const project = { id: 'pump', name: '冷却泵改造', before: '2026-12-19', after: '2026-12-20', price: .7 }
const near = (a, b) => assert.ok(Math.abs(a-b) < 1e-7, a + ' != ' + b)
function readings(fn) {
  const samples = Array.from({length:2017}, (_, i) => {
    const time = end - 7 * day + i * step
    return { time, value: time < startToday - day ? 10 : 8, ...fn?.(time, i) }
  })
  return consumption(prepareCircuits([{ id: 'in1.p', name: '总表' }], new Map([['in1.p', { samples }]]))[0])
}
test('complete Beijing days and observed daily totals use one history feed', () => {
  const trace = readings()
  assert.deepEqual(completeDays(end), ['2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19','2026-12-20'])
  const summary = observedDays(trace, end)
  near(summary.at(-1).energy, 192)
  near(summary.at(-2).energy, 240 - 1/12)
  const check = compareProject(trace, end, project)
  near(check.saving, 48 - 1/12)
  near(check.amount, check.saving * .7)
  near(check.rate, check.saving / check.base)
  assert.equal(check.periods.length, 24)
  assert.equal(check.periods[0].hour, '00:00')
  assert.equal(check.coverage, 1)
  assert.equal(compareProject(trace, end, {...project, price:null}).amount, null)
})
test('one missing hour removes the exact same time from both days, never an estimated saving', () => {
  const input = readings(t => t > startToday - day && t <= startToday - day + hour
    ? { breakBefore: true } : t === startToday - 2 * day ? {backfilled: true} : {})
  const check = compareProject(input, end, project)
  near(check.coverage, 23/24)
  near(check.base, 230 - 1/12)
  near(check.actual, 184)
  assert.equal(check.periods[0].delta, null)
  assert.equal(check.replay, true)
  const incomplete = readings(t => t > startToday - day && t < startToday - 18 * hour ? {value:null} : {})
  assert.equal(compareProject(incomplete, end, project).saving, null)
  assert.equal(compareProject(input, end, { ...project, before:'2026-12-14' }).outside, true)
  const zero = compareProject(readings(() => ({value:0})), end, project)
  assert.equal(zero.saving, 0)
  assert.equal(zero.rate, null)
})
test('budgets handle zero crossings, missing intervals, partial overrun and null targets', () => {
  const all = readings(() => ({value:10}))
  near(budgetUsage(all, end, 24, 250).remaining, 10)
  near(budgetUsage(all, end, 168, 1500).remaining, -180)
  const partial = readings((t, i) => i === 2015 ? {value:null} : {value:10})
  assert.equal(budgetUsage(partial, end, 24, 250).remaining, null)
  assert.equal(budgetUsage(partial, end, 24, 150).state, '观测已超预算')
  assert.equal(budgetUsage(partial, end, 24, null).ratio, null)
  const split = readings((t, i) => ({ value:i % 2 ? -10 : 10 }))
  near(budgetUsage(split, end, 24, 250).energy, 60)
  assert.equal(budgetUsage(readings(() => ({value:null})), end, 24, 250).energy, null)
})
test('budget and project documents reject corrupt or duplicate rows', () => {
  const book = { daily: 23, weekly: null, projects: [project] }
  assert.deepEqual(decodeEfficiency(book), book)
  for (const patch of [{daily:0}, {daily:-2}, {weekly:Infinity}, {projects:[project, project]},
    {projects:[{...project, after:'2026-02-29'}]}, {projects:[{...project, price:-1}]}]) {
    assert.throws(() => decodeEfficiency({...book, ...patch}))
  }
})
