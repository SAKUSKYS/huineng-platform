import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { activeMeter, appendMeterReading, billAmount, calculateWindow, createMeterBill, decodeMeterBook, fixedText, forMeter, meterBalance,
  metersFor, monthWindow, parseFixed, recentClosedMonth, seedMeterBook } = await vite.ssrLoadModule('/src/metering.ts')
await vite.close()

const now = Date.parse('2026-12-17T11:00:00+08:00')
const period = '2026-11'
const window = monthWindow(period)
const meter = metersFor('electricity')[0]
const record = (at, bottom, extra = {}) => ({ meterId: meter.id, at, bottom, note: '', ...extra })
const draft = { version: 1, readings: [], bills: [] }
const scale = 86_400_000

test('validates Beijing bill boundaries and precise decimal input', () => {
  assert.equal(recentClosedMonth(now), period)
  assert.equal(window.start, Date.parse('2026-10-31T16:00:00Z'))
  assert.equal(window.end, Date.parse('2026-11-30T16:00:00Z'))
  assert.equal(monthWindow('2026-13'), undefined)
  assert.equal(parseFixed('400.125', 3), 400125)
  assert.equal(parseFixed('0.785', 4), 7850)
  for (const invalid of ['-1', '6e3', '1.0009', 'Infinity', '1,300', '', '5元']) assert.equal(parseFixed(invalid, 3), null)
  assert.equal(fixedText(3500000n, 6), '3.5')
  assert.equal(billAmount(3500000n, 7850), 275n)
})

test('calculates old and new meter consumption at different multipliers, without counting a reset', () => {
  const begin = record(window.start, 1000)
  const swap = record(window.start + 12 * scale, 8000, { note: '更新电表', replacement: { closing: 1100, serial: 'E-NEW', multiplier: 2500 } })
  const end = record(window.end, 9000)
  let book = draft
  for (const row of [begin, swap, end]) {
    const outcome = appendMeterReading(book, meter, row, now)
    assert.ok(outcome.book, outcome.error)
    book = outcome.book
  }
  const ledger = forMeter(book, meter.id)
  assert.deepEqual(activeMeter(meter, ledger), { serial: 'E-NEW', multiplier: 2500 })
  assert.deepEqual(calculateWindow(meter, ledger, window), { used: 3500000n, startReading: 1000, endReading: 9000, changes: 1 })
  assert.equal(calculateWindow(meter, ledger, { ...window, end: window.end - 1 }), undefined)
  assert.equal(appendMeterReading(book, meter, record(window.start + scale, 900), now).book, undefined)
  assert.equal(appendMeterReading(book, meter, end, now).book, undefined)
  const bill = createMeterBill(book, meter, period, 7850, now)
  assert.equal(bill.usage, '3500000')
  assert.equal(bill.amount, '275')
  const archived = { ...book, bills: [bill] }
  assert.equal(createMeterBill(archived, meter, period, 9900, now), bill)
  assert.match(appendMeterReading(archived, meter, record(window.start + scale, 1010), now).error, /归档/)
})

test('high usage needs confirmation and a note; loss requires every meter at the same boundaries', () => {
  const begin = record(window.start, 1000)
  const next = record(window.start + 60_000, 5_000_000)
  const open = { ...draft, readings: [begin] }
  assert.equal(appendMeterReading(open, meter, next, now).warning, true)
  assert.equal(appendMeterReading(open, meter, next, now, true).book, undefined)
  const accepted = appendMeterReading(open, meter, { ...next, note: '已复核现场台账' }, now, true)
  assert.equal(accepted.book.readings.at(-1).flagged, true)
  assert.equal(appendMeterReading(open, meter, record(now + 1, 2_000), now).book, undefined)
  const defaultBook = seedMeterBook('LOCAL-PARK-01', now)
  const meters = metersFor('electricity')
  const balance = meterBalance(meters, defaultBook, window)
  assert.ok(balance.input > 0n && balance.difference > 0n)
  const missing = { ...defaultBook, readings: defaultBook.readings.filter(row => row.meterId !== meters[1].id || row.at !== window.end) }
  assert.equal(meterBalance(meters, missing, window), undefined)
  assert.equal(meterBalance([meters[0], metersFor('water')[1]], defaultBook, window), undefined)
  assert.notDeepEqual(seedMeterBook('LOCAL-PARK-02', now), defaultBook)
  assert.deepEqual(decodeMeterBook(JSON.parse(JSON.stringify(defaultBook))), defaultBook)
})
