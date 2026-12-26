import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { normalizeQuerySamples, parseQueryTime, queryBuckets, queryHours, queryLocalTime, queryStatistics, referenceWindow, samplesIn, switchChanges,
  rangeIssue, rangeDistribution, defaultRanges } =
  await vite.ssrLoadModule('/src/dataQuery.ts')
await vite.close()

const start = parseQueryTime('2026-12-17T06:00')
const step = 60_000
const sample = (offset, value) => ({ time: start + offset * step, value })

test('query controls and comparison boundaries are explicit Beijing time', () => {
  assert.equal(start, Date.parse('2026-12-16T22:00:00Z'))
  assert.equal(parseQueryTime('2026-02-30T01:00'), null)
  assert.equal(parseQueryTime('2026-12-17T24:00'), null)
  assert.equal(queryLocalTime(start), '2026-12-17T06:00')
  const window = { start, end: start + 10 * step }
  assert.deepEqual(referenceWindow(window), { start: start - 10 * step, end: start })
  assert.equal(queryLocalTime(referenceWindow({ start: parseQueryTime('2024-02-29T23:00'), end: parseQueryTime('2024-03-01T01:00') }, true).start), '2023-02-28T23:00')
  const span = { start, end: start + 6 * 60 * step }
  assert.equal(queryHours(span, span.end), 6)
  assert.equal(queryHours(span, span.end, true), 24)
})

test('counts measured zero, preserves missing gaps, retains extrema times and excludes the end', () => {
  const history = normalizeQuerySamples([sample(7, 32), sample(0, 0), sample(1, -3), sample(2, 12), sample(5, 0), sample(3, null), sample(4, 12), sample(6, false)])
  const window = { start, end: start + 7 * step }
  const stats = queryStatistics(history, window, step)
  assert.equal(stats.valid, 5)
  assert.equal(stats.missing, 2)
  assert.equal(stats.average, 4.2)
  assert.deepEqual(stats.min, sample(1, -3))
  assert.deepEqual(stats.max, sample(2, 12))
  assert.equal(stats.coverage, 3 / 7)
  assert.equal(samplesIn(history, window).length, 7)
  const bucket = queryBuckets(history, { start, end: start + 130 * step }, step, false)
  assert.deepEqual(bucket.map(row => [row.end - row.start, row.valid]), [[60 * step, 6], [60 * step, 0], [10 * step, 0]])
  assert.equal(bucket[1].average, null)
})

test('switch change can only come from adjacent, uninterrupted binary readings', () => {
  const history = [sample(-1, 1), sample(0, 0), sample(1, 1), sample(2, null), sample(3, 0), sample(4, 1), sample(6, 0), sample(7, 3), sample(8, 1), sample(9, 0)]
  const events = switchChanges(history, { start, end: start + 9 * step }, step)
  assert.deepEqual(events, [{ time: sample(0).time, before: 1, after: 0 }, { time: sample(1).time, before: 0, after: 1 },
    { time: sample(4).time, before: 0, after: 1 }])
})

test('value ranges retain zeros, nulls, uncovered time and out-of-range samples without double counting', () => {
  const bands = [{ name: '负数', low: '', high: 0 }, { name: '低段', low: 0, high: 10 }, { name: '高段', low: 12, high: '' }]
  const samples = [sample(-1, 100),sample(0,-1),sample(1,0),sample(2,10),sample(3,null),sample(4,12),sample(7,13),sample(8,99)]
  const window = { start, end: start + 8 * step }
  const result = rangeDistribution(samples, window, step, bands)
  assert.deepEqual(result.map(row => row.count), [1,1,2,1,1])
  assert.deepEqual(result.map(row => row.duration / step), [1,1,1,0,5])
  assert.deepEqual(result.map(row => row.average), [-1,0,12.5,10,null])
  assert.deepEqual(result.map(row => row.sampleShare), [.2,.2,.4,.2,null])
  const stats = queryStatistics(samples, window, step)
  assert.equal(result.at(-1).timeShare, 1 - stats.coverage)
  assert.equal(rangeDistribution([sample(0,null)], window, step, bands)[0].sampleShare, null)
  assert.equal(rangeIssue(defaultRanges('℃', stats)), '')
  assert.equal(rangeIssue(defaultRanges('kW', stats)), '')
})

test('custom range presets reject overlaps, invalid numbers and duplicate labels', () => {
  const one = { name: '低', low: '', high: 0 }
  const issue = band => rangeIssue({ id: '', name: '方案', bands: [one, { name: '高', low: 0, high: '', ...band }] })
  assert.equal(issue({}), '')
  for (const change of [{ low: -1 }, { high: 0 }, { name: '低' }, { name: '缺测' }, { low: '' }, { high: NaN }, { low: Infinity }]) assert.ok(issue(change))
  assert.ok(rangeIssue({ name: '  ', bands: [one] }))
  assert.ok(rangeIssue({ name: '已有', id: '', bands: [one] }, [{ name: '已有', id: 'a', bands: [one] }]))
})
