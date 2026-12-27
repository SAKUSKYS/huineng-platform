import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { exchangeRows, sumExchange, exchangeDays, exchangeCsv, parseSalePrice } = await vite.ssrLoadModule('/src/tariffExchange.ts')
const { defaultPlan, siteDayStart } = await vite.ssrLoadModule('/src/energyCalendar.ts')
const { fromStation, compareTariffs, summarize } = await vite.ssrLoadModule('/src/tariffComparison.ts')
const { reportCsv } = await vite.ssrLoadModule('/src/energy.ts')
await vite.close()

const day = siteDayStart('2026-12-18')
const minute = 60000
const flat = fromStation(defaultPlan, '平价', true)
const book = { current: [fromStation(defaultPlan, '现行')], alternative: [flat] }
const sample = (min, value, extra) => ({ time: day + min * minute, value, ...extra })
const span = (start, end) => ({ start: day + start * minute, end: day + end * minute })
const close = (v, expected) => assert.ok(Number.isFinite(v) && Math.abs(v - expected) < 1e-9, v + ' != ' + expected)

test('asymmetric zero crossing uses separate triangular areas and preserves net cost for both books', () => {
  const samples = [sample(0, 30), sample(4, -90)]
  const rows = exchangeRows(samples, 24, span(0, 4), book, 1)
  const q = sumExchange(rows, .2)
  close(q.purchased, .25)
  close(q.sent, 2.25)
  close(q.energy, -2)
  close(q.revenue, .45)
  close(q.current.net, .25 * .31 - .45)
  close(q.current.average, .31)
  close(q.current.difference, 2.25 * (.31 - .2))
  close(q.current.breakEven, .25 * .31 / 2.25)
  close(q.alternative.equivalent, .58)
  const net = summarize(compareTariffs(samples, 24, span(0, 4), book))
  close(q.current.samePrice, net.cost)
  close(q.alternative.samePrice, net.other)
  const reverse = sumExchange(exchangeRows(samples, 24, span(0, 4), book, -1), .2)
  close(reverse.purchased, q.sent)
  close(reverse.sent, q.purchased)
  const clipped = sumExchange(exchangeRows(samples, 24, span(.5, 2), book, 1), .2)
  close(clipped.purchased, .0625)
  close(clipped.sent, .25)
})

test('date overrides and minute cuts crossing midnight use Beijing time even with reversed direction', () => {
  const date = { ...structuredClone(flat), flat: false, name: '调价', scope: 'date', from: '2026-12-18',
    bands: [{ kind: '深谷', start: '00:00', end: '00:01' }, { kind: '峰', start: '00:01', end: '24:00' }] }
  date.rates.深谷 = 0
  const revised = { ...book, alternative: [flat, date] }
  const rows = exchangeRows([sample(-2, 60), sample(2, -60)], 24, span(-2, 2), revised, -1)
  assert.deepEqual(rows.map(r => r.alternative.kind), ['单一', '深谷', '峰'])
  assert.deepEqual(exchangeDays(rows).map(d => d.date), ['2026-12-17', '2026-12-18'])
  const q = sumExchange(rows, 0)
  close(q.sent, 1)
  close(q.purchased, 1)
  close(q.alternative.expense, .75 * .86)
  close(q.alternative.samePrice, .75 * .86 - .58)
  close(q.alternative.equivalent, .58)
  close(q.current.net, .31)
})

test('missing export rate does not mean zero, while no reverse flow needs no export rate', () => {
  const rows = exchangeRows([sample(0, -30), sample(2, -30)], 24, span(0, 2), book, 1)
  assert.equal(sumExchange(rows, null).current.net, null)
  assert.equal(sumExchange(rows, NaN).revenue, null)
  assert.equal(sumExchange(rows, null).current.difference, null)
  close(sumExchange(rows, null).current.samePrice, -.31)
  close(sumExchange(rows, 0).current.net, 0)
  close(sumExchange(rows, -.05).current.net, .05)
  const forward = sumExchange(exchangeRows([sample(0, 30), sample(2, 30)], 24, span(0, 2), book, 1), null)
  close(forward.revenue, 0)
  close(forward.current.net, .31)
  assert.equal(forward.current.breakEven, null)
  assert.equal(parseSalePrice('  '), null)
  assert.equal(parseSalePrice('0'), 0)
  assert.equal(parseSalePrice('-.05'), -.05)
  for (const invalid of ['1e5', 'NaN', '.', '-.', '0.001000001', '100000', ' 0.2 元']) {
    assert.ok(Number.isNaN(parseSalePrice(invalid)))
  }
})

test('zero measurements, missing intervals, gap marks, cadence, duplicate and reversed timestamps are distinct', () => {
  const samples = [sample(0, 60), sample(2, 0, { breakBefore: true }), sample(3, 0), sample(4, null), sample(5, 60), sample(10, 60)]
  const q = sumExchange(exchangeRows(samples, 24, span(0, 10), book, 1), null)
  close(q.coverage, .1)
  close(q.purchased, 0)
  close(q.current.net, 0)
  const week = sumExchange(exchangeRows(samples, 168, span(0, 10), book, 1), .1)
  close(week.coverage, .6)
  close(week.purchased, 5)
  for (const bad of [[], [sample(0, 60), sample(5, 60)], [sample(0, null), sample(2, 60)],
    [sample(0, 60), sample(1, 60), sample(1, -90)], [sample(1, 60), sample(0, 60)]]) {
    const gap = sumExchange(exchangeRows(bad, 24, span(0, 10), book, 1), 0)
    assert.equal(gap.coverage, 0)
    for (const v of [gap.revenue, gap.purchased, gap.sent, gap.current.net, gap.current.expense, gap.alternative.samePrice]) {
      assert.equal(v, null)
    }
  }
})

test('daily roll-ups reconcile to unrounded totals and export safely retains unknowns, scope and units', () => {
  const samples = Array.from({ length: 421 }, (_, i) => sample(-80 + i * 24, i % 41 === 1 ? null : 90 * Math.sin(i / 5)))
  const rows = exchangeRows(samples, 168, span(-80, 10000), book, 1)
  const q = sumExchange(rows, .28)
  const days = exchangeDays(rows).map(day => sumExchange(day.rows, .28))
  assert.equal(days.length, 8)
  for (const field of ['purchased', 'sent', 'revenue', 'covered']) close(days.reduce((a, d) => a + d[field], 0), q[field])
  close(days.reduce((a, d) => a + d.current.net, 0), q.current.net)
  const csv = reportCsv(exchangeCsv(rows, null, 1, '=表计'))
  assert.match(csv, /"'=表计"/)
  assert.match(csv, /未填/)
  assert.match(csv, /2026-12-17 22:40:00\.000/)
  assert.match(csv, /当前净费用 元/)
  assert.doesNotMatch(csv, /NaN|Infinity|undefined/)
})
