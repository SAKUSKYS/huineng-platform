import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const vite = await createServer({
  root: fileURLToPath(new URL('../../', import.meta.url)),
  configFile: false, appType: 'custom',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
})
const { prepareBills } = await vite.ssrLoadModule('/experience/bills.mjs')
const { calculateBill, decodeBill, errorsForBill } = await vite.ssrLoadModule('/src/electricityBill.ts')
const { annualReview, decodeYear } = await vite.ssrLoadModule('/src/electricityYear.ts')
await vite.close()

const newYear = Date.parse('2026-01-01T00:00:00+08:00')

test('closed Beijing months survive JSON round-trip and annual review', () => {
  const rows = JSON.parse(JSON.stringify(prepareBills('in1.p', newYear)))
  assert.equal(rows.length, 12)
  assert.equal(rows[0].date, '2025-01')
  assert.equal(rows.at(-1).date, '2025-12')
  const decoded = decodeYear(rows, '2025')
  const summary = annualReview(decoded)
  assert.equal(summary.reconciled.length, 12)
  assert.equal(summary.comparable.length, 12)
  assert.equal(summary.absDelta, 5110n)
  assert.deepEqual(summary.differences.map(row => row.date), ['2025-04', '2025-09'])
  assert.equal(new Set(decoded.map(row => row.result.energy)).size, 12)
})

test('all five supported circuits have independent worksheets across years', () => {
  for (const point of ['in1.p', 'out1.p', 'out2.p', 'out3.p', 'out4.p']) {
    const rows = prepareBills(point, newYear - 1)
    assert.equal(rows.at(-1).date, '2025-11')
    assert.equal(decodeYear(rows.slice(0, 1), '2024').length, 1)
    assert.equal(decodeYear(rows.slice(1), '2025').length, 11)
    for (const { value } of rows) {
      assert.deepEqual(errorsForBill(decodeBill(value)), [])
      assert.equal(calculateBill(value).energy === 0n, point === 'out4.p')
    }
    rows[0].value.bands[0].price = ''
    assert.ok(prepareBills(point, newYear - 1)[0].value.bands[0].price)
  }
  assert.deepEqual(prepareBills('missing.p', newYear), [])
})

test('whole leap month integrates across changing gateway intervals, partial data never extrapolated', () => {
  const start = Date.parse('2024-02-01T00:00:00+08:00')
  const end = Date.parse('2024-03-01T00:00:00+08:00')
  const hour = 3600000
  const curve = Array((end - start) / hour).fill(10)
  const history = { source: 'simulation', segments: [
    { start, end, stepMs: hour, points: { 'in1.p': curve } },
    { start: end, end: end + hour, stepMs: hour / 12, points: { 'in1.p': Array(12).fill(10) } },
  ] }
  const latest = sample => prepareBills('in1.p', end, sample).at(-1).value
  const bill = latest(history)
  assert.equal(bill.peak, '10.00')
  assert.equal(calculateBill(decodeBill(bill)).energy, 6960000n)
  assert.deepEqual(bill.bands.slice(0, 5).map(b => Number(b.kwh)), [580, 2030, 2030, 1160, 1160])
  const fallback = latest()
  assert.deepEqual(latest({ ...history, source: 'other' }), fallback)
  assert.deepEqual(latest({ ...history, segments: history.segments.slice(0, 1) }), fallback)
  curve[99] = null
  assert.deepEqual(latest(history), fallback)
})
