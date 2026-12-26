import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const server = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { defaultPolicy, shiftAnalysis, shiftWindows, policyError, prioritizeHours, shiftDay, energyView } =
  await server.ssrLoadModule('/src/energyShifts.ts')
await server.close()

const day = '2026-12-20'
const start = Date.parse(day + 'T06:00:00+08:00')
const minute = 60_000
const hour = 60 * minute
const end = start + 24 * hour
const series = (at, power, count = 12) => Array.from({ length: count + 1 }, (_, i) =>
  ({ time: at + 5 * minute * i, value: typeof power === 'function' ? power(i) : power }))
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' ≠ ' + expected)
const first = (data, overrides = {}, now = end) => shiftAnalysis(data, day, { ...defaultPolicy(), ...overrides }, now).shifts[0].hours[0]

test('deep links, production dates and arbitrary minute boundaries follow Beijing time', () => {
  assert.equal(energyView(new URLSearchParams('tab=diagnosis')), 'diagnosis')
  assert.equal(energyView(new URLSearchParams('view=benchmark')), 'benchmark')
  assert.equal(energyView(new URLSearchParams('tab=invalid')), 'circuits')
  const policy = defaultPolicy()
  policy.shifts[1].begin = '14:17'
  assert.equal(shiftDay(end - 1, policy.shifts), day)
  assert.equal(shiftDay(end, policy.shifts), '2026-12-21')
  const slots = shiftWindows(day, policy.shifts)
  assert.equal(slots[2].end, end)
  const rows = shiftAnalysis(series(start, 60, 288), day, policy, end).shifts
  near(rows[0].energy, 497)
  near(rows[1].energy, 463)
  near(rows[2].energy, 480)
  near(rows.flatMap(row => row.hours).reduce((sum, row) => sum + row.energy, 0), 1440)
})

test('common intervals exclude different gaps on each side and suppress low-coverage flags', () => {
  const previous = series(start - 24 * hour, i => i === 3 ? null : 10)
  const current = series(start, i => i === 8 ? null : 20)
  const row = first([...current.reverse(), ...previous])
  near(row.coverage, 10 / 12)
  near(row.common, 8 / 12)
  near(row.baseline, 10 * 8 / 12)
  near(row.observed, 20 * 8 / 12)
  near(row.rate, 100)
  assert.equal(row.state, '覆盖不足')
  assert.equal(first(series(start, 1)).state, '缺基准')
  assert.equal(first([]).state, '缺测')
  const sparse = first([{ time: start, value: 20 }, { time: start + 6 * minute, value: 20 }])
  assert.equal(sparse.energy, null)
})

test('strict threshold, nonpositive baseline and unfinished hours', () => {
  const current = series(start, 21)
  const target = { basis: 'target', target: 20 }
  assert.equal(first(current, target).state, '未超阈值')
  assert.equal(first(current, { ...target, threshold: 4 }).state, '超耗')
  assert.equal(first(current, { ...target, threshold: 1 }, start + 55 * minute).state, '进行中')
  assert.equal(first(current, target, start).state, '未开始')
  for (const value of [0, -4]) {
    const row = first([...current, ...series(start - 24 * hour, value)])
    assert.equal(row.state, '基准非正')
    assert.equal(row.rate, null)
  }
  near(first(series(start, 0), target).rate, -100)
})

test('hour comparison, 15 minute breakdown and excess-first ordering use measured data', () => {
  const samples = series(start - hour, i => i <= 12 ? 10 : 20, 36)
  const report = shiftAnalysis(samples, day, { ...defaultPolicy(), basis: 'hour' }, end)
  const [firstHour, second] = report.shifts[0].hours
  near(firstHour.baseline, 10)
  near(second.baseline, firstHour.energy)
  near(report.quarters(firstHour).reduce((sum, row) => sum + row.difference, 0), firstHour.difference)
  assert.equal(prioritizeHours([second, firstHour])[0].start, start)
  assert.equal(report.shifts[0].excess, 1)
  assert.equal(report.shifts[0].valid, 2)
})

test('invalid assignments and thresholds cannot enter the calculation', () => {
  const policy = defaultPolicy()
  assert.equal(policyError(policy), '')
  assert.ok(policyError({ ...policy, basis: 'target', target: 0 }))
  assert.ok(policyError({ ...policy, threshold: -1 }))
  policy.shifts[2].begin = '14:00'
  assert.ok(policyError(policy))
  assert.ok(policyError({ shifts: [] }))
})
