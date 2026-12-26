import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
})
const { analyzeLoad, loadCsvRows, offsetClock, readPower } = await vite.ssrLoadModule('/src/loadAnalysis.ts')
await vite.close()
const minute = 60_000
const day = 24 * 60 * minute
const start = Date.parse('2026-12-16T00:00:00+08:00')
const sample = (origin, mins, value) => ({ time: origin + mins * minute, value })
const approximate = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9)

test('clips current and previous day to the same China site clock window and compares matched valid intervals', () => {
  const previous = [0, 20, 80, 40].map((kw, index) => sample(start - day, index * 20, kw))
  const today = [0, 10, null, 0].map((kw, index) => sample(start, index * 20, kw))
  const result = analyzeLoad([...previous, ...today], 168, '2026-12-16', { start: start - day, end: start + 60 * minute })
  assert.equal(result.previousDate, '2026-12-15')
  assert.equal(result.duration, 60 * minute)
  assert.equal(result.currentReading.coverage, 1 / 3)
  assert.equal(result.previousReading.coverage, 1)
  assert.equal(result.overlap, 1 / 3)
  approximate(result.currentReading.average, 5)
  approximate(result.previousReading.average, 40)
  approximate(result.difference, -5)
  assert.deepEqual(result.currentReading.peak, { value: 10, time: 20 * minute })
  assert.deepEqual(result.currentReading.minimum, { value: 0, time: 0 })
  approximate(result.currentReading.factor, 0.5)
  assert.equal(readPower(result.current, 45 * minute), null)
})

test('true zero stays visible while a zero-peak load factor and missing buckets remain undefined', () => {
  const previous = [0, 0, 0, 0].map((kw, index) => sample(start - day, index * 20, kw))
  const today = [0, 0, null, null].map((kw, index) => sample(start, index * 20, kw))
  const result = analyzeLoad([...previous, ...today], 168, '2026-12-16', { start: start - day, end: start + 60 * minute })
  assert.equal(result.currentReading.peak.value, 0)
  assert.equal(result.currentReading.factor, null)
  assert.equal(readPower(result.current, 12 * minute), 0)
  assert.equal(readPower(result.current, 30 * minute), null)
  assert.deepEqual(loadCsvRows(result).slice(1), [['00:00–00:30', 0, 66.667, 0, 100], ['00:30–01:00', null, 0, 0, 100]])
})

test('clipping interpolates boundary power and leaves older missing intervals empty', () => {
  const samples = [sample(start, -10, 0), sample(start, 10, 20), sample(start, 30, 40)]
  const profile = analyzeLoad(samples, 168, '2026-12-16', { start: start - 10 * minute, end: start + 20 * minute })
  approximate(profile.currentReading.average, 20)
  assert.deepEqual(profile.currentReading.peak, { value: 30, time: 20 * minute })
  assert.equal(profile.previousReading.average, null)
  assert.equal(profile.difference, null)
  assert.equal(analyzeLoad(samples, 168, '2026-02-30', { start: start - day, end: start }), undefined)
  assert.equal(offsetClock(day), '24:00')
})
