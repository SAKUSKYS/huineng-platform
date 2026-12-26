import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
})
const { DAY, defaultPlan, siteDate, siteDayStart, siteHourLabels, sumTariffSlices, tariffSlices, validateTariffPlan } =
  await vite.ssrLoadModule('/src/energyCalendar.ts')
await vite.close()

const minute = 60_000
const midnight = siteDayStart('2026-12-14')
const fixed = (time, value) => ({ time, value })
const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, actual + ' ≠ ' + expected)

test('daily data uses 24 China Standard Time buckets and rejects invalid dates', () => {
  assert.equal(midnight, Date.parse('2026-12-13T16:00:00Z'))
  assert.equal(siteDate(midnight - 1), '2026-12-13')
  assert.equal(siteDayStart('2026-02-30'), null)
  assert.equal(siteDayStart('2026-12-4'), null)
  const hours = siteHourLabels('2026-12-14')
  assert.equal(hours.length, 24)
  assert.equal(hours[0].start, midnight)
  assert.equal(hours.at(-1).end, midnight + DAY)
  assert.equal(hours.at(-1).hour, '23:00')
})

test('requires ordered contiguous full-day tariff coverage and valid rates', () => {
  assert.equal(validateTariffPlan(defaultPlan).error, '')
  assert.equal(validateTariffPlan({ ...defaultPlan, bands: defaultPlan.bands.slice().reverse() }).error, '')
  const altered = end => ({ ...defaultPlan, bands: [{ start: '00:00', end, kind: '谷' }, ...defaultPlan.bands.slice(1)] })
  assert.match(validateTariffPlan(altered('06:59')).error, /空档/)
  assert.match(validateTariffPlan(altered('07:01')).error, /重叠/)
  assert.match(validateTariffPlan(altered('24:30')).error, /时间不正确/)
  assert.match(validateTariffPlan({ ...defaultPlan, bands: defaultPlan.bands.slice(0, -1) }).error, /24:00/)
  assert.match(validateTariffPlan({ ...defaultPlan, rates: { ...defaultPlan.rates, 峰: -0.1 } }).error, /非负/)
})

test('splits one trapezoid at an arbitrary minute change before charging', () => {
  const boundary = midnight + 10 * 60 * minute
  const samples = [fixed(boundary - 2 * minute, 12), fixed(boundary + 2 * minute, 36)]
  const rows = tariffSlices(samples, 24, { start: samples[0].time, end: samples[1].time }, defaultPlan)
  assert.deepEqual(rows.map(row => row.kind), ['平', '峰'])
  closeTo(rows[0].energy, 0.6)
  closeTo(rows[1].energy, 1)
  closeTo(sumTariffSlices(rows).cost, 0.6 * 0.58 + 0.86)
  assert.equal(sumTariffSlices(rows).coverage, 1)
})

test('midnight splits across local days and excludes disconnected and missing samples', () => {
  const samples = [
    fixed(midnight - 2 * minute, 0), fixed(midnight + 2 * minute, 0),
    fixed(midnight + 6 * minute, null), fixed(midnight + 10 * minute, 30),
  ]
  const range = { start: samples[0].time, end: samples.at(-1).time }
  const rows = tariffSlices(samples, 24, range, defaultPlan)
  assert.deepEqual(rows.map(row => row.start), [range.start, midnight])
  assert.deepEqual(rows.map(row => row.energy), [0, 0])
  assert.equal(sumTariffSlices(rows).cost, 0)
  closeTo(sumTariffSlices(rows).coverage, 1 / 3)
  const missing = tariffSlices(samples.map(sample => ({ ...sample, value: null })), 24, range, defaultPlan)
  assert.deepEqual(sumTariffSlices(missing), { cost: null, energy: null, coverage: 0 })
})

test('keeps signed net energy and zero example price', () => {
  const samples = [fixed(midnight, -24), fixed(midnight + 4 * minute, -24)]
  const window = { start: samples[0].time, end: samples[1].time }
  const plan = { ...defaultPlan, rates: { ...defaultPlan.rates, 谷: 0 } }
  const result = sumTariffSlices(tariffSlices(samples, 24, window, plan))
  closeTo(result.energy, -1.6)
  assert.equal(Math.abs(result.cost), 0)
})
