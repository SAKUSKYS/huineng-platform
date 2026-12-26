import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { calendarFeed, calendarReport } = await vite.ssrLoadModule('/src/calendarReport.ts')
await vite.close()

const minute = 60000, hour = 60 * minute, day = 24 * hour
const midnight = Date.parse('2024-03-01T00:00:00+08:00')
const now = midnight + 2 * hour
const raw = samples => ({ point: 'ess1.p', unit: 'kW', source: 'ingest', stepMs: 300000, samples })
const history = entries => calendarFeed(raw(entries.map(([minutes, value]) => ({ time: midnight + minutes * minute, value }))), 'ess1.p', 'kW', now)
const daily = (feed, metric) => calendarReport(feed, 'day', '2024-03-01', metric)

test('natural days and months use Beijing time and full calendar lengths including leap February', () => {
  const data = history([[-1, 5], [0, 3], [60, -4]])
  const today = daily(data, 'max')
  assert.equal(today.rows.length, 24)
  assert.equal(today.rows[0].start, midnight)
  assert.equal(today.rows[0].value, 3)
  assert.equal(today.rows[1].value, -4)
  assert.match(today.rows.at(-1).label, /24:00$/)
  const february = calendarReport(data, 'month', '2024-02', 'max')
  assert.equal(february.rows.length, 29)
  assert.equal(february.rows.at(-1).value, 5)
  assert.equal(february.rows[0].range, null)
  assert.equal(february.rows[0].status, '超出 7 天')
  assert.match(february.rows[22].status, /部分超期/)
  assert.equal(february.total.range.start, now - 7 * day)
  assert.equal(february.total.range.end, midnight)
  assert.equal(calendarReport(data, 'month', '2025-02', 'min').rows.length, 28)
  assert.equal(calendarReport(data, 'day', '2024-02-30', 'min'), undefined)
  assert.equal(calendarReport(data, 'month', '', 'min'), undefined)
})

test('deduplicate samples, preserve zero and negative readings, and do not fill gaps or count future readings', () => {
  const data = history([[15, 4], [10, 3], [0, 0], [5, -3], [10, null], [55, 4], [56, '12'], [121, 100]])
  const result = daily(data, 'max')
  const row = result.rows[0]
  assert.equal(row.value, 4)
  assert.equal(row.at, midnight + 15 * minute)
  assert.equal(row.count, 4)
  assert.equal(row.coverage, 5 / 60)
  assert.equal(row.status, '部分覆盖')
  assert.equal(daily(data, 'min').total.value, -3)
  assert.equal(daily(data, 'average').total.value, 1.25)
  assert.equal(daily(data, 'last').rows[0].value, 4)
  assert.equal(daily(data, 'difference').rows[0].value, 4)
  assert.equal(result.rows[1].status, '缺测')
  assert.equal(result.rows[1].count, 0)
  assert.equal(result.rows[1].value, null)
  assert.equal(result.rows[2].status, '未来时段')
  assert.equal(result.rows[2].count, null)
  assert.equal(result.rows[2].coverage, null)
  assert.equal(result.rows[2].value, null)
})

test('endpoint values require readings at the relevant edges, not the next hour or a carried value', () => {
  const data = history([[0, 0], [54, 13], [60, 12]])
  assert.equal(daily(data, 'last').rows[0].value, null)
  assert.equal(daily(data, 'difference').rows[0].value, null)
  assert.equal(daily(history([[55, 0]]), 'last').rows[0].value, 0)
  assert.equal(daily(history([[55, 0]]), 'difference').rows[0].value, null)
  const full = history(Array.from({ length: 13 }, (_, i) => [5 * i, i]))
  assert.equal(daily(full, 'average').rows[0].value, 5.5)
  assert.equal(daily(full, 'last').rows[0].value, 11)
  assert.equal(daily(full, 'max').rows[0].coverage, 1)
  assert.throws(() => calendarFeed(raw([]), 'pv1.p', 'kW', now))
  assert.throws(() => calendarFeed(raw([]), 'ess1.p', 'A', now))
  assert.throws(() => calendarFeed({ ...raw([]), stepMs: 1 }, 'ess1.p', 'kW', now))
})
