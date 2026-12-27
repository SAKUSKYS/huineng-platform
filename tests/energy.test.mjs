import assert from 'node:assert/strict'
import test from 'node:test'
import { HOUR, calculateEnergy, compareBranches, energyBuckets, powerIntervals, reportCsv } from '../src/energy.ts'

const minute = 60_000
const sample = (minutes, value) => ({ time: minutes * minute, value })
const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, actual + ' ≠ ' + expected)

test('uses elapsed time and clips a linear sample interval at the report edge', () => {
  const samples = [sample(0, 0), sample(4, 24), sample(8, 24)]
  const window = { start: minute, end: 8 * minute }
  const reading = calculateEnergy(powerIntervals(samples, 24), window, samples)
  closeTo(reading.energy, (6 + 24) / 2 * 3 / 60 + 24 * 4 / 60)
  closeTo(reading.average, reading.energy / (7 / 60))
  assert.equal(reading.coverage, 1)
  assert.deepEqual(reading.peak, { time: 4 * minute, value: 24 })
})

test('does not bill across a declared break and keeps the next continuous interval', () => {
  const samples = [sample(0, 300), { ...sample(1, 12), breakBefore: true }, sample(2, 12)]
  for (const hours of [24, 168]) {
    const reading = calculateEnergy(powerIntervals(samples, hours), { start: 0, end: 2 * minute })
    assert.equal(reading.coverage, .5)
    closeTo(reading.energy, .2)
    assert.deepEqual(powerIntervals([sample(0, 12), sample(NaN, 12)], hours), [])
  }
})

test('excludes null endpoints and missed cadence, preserving measured zero', () => {
  const samples = [sample(0, 30), sample(4, null), sample(8, 20), sample(16, 0), sample(20, 0)]
  const reading = calculateEnergy(powerIntervals(samples, 24), { start: 0, end: 20 * minute }, samples)
  assert.equal(reading.energy, 0)
  assert.equal(reading.average, 0)
  assert.equal(reading.coverage, 0.2)
  assert.deepEqual(reading.peak, { time: 0, value: 30 })
  const missing = [sample(0, null), sample(4, null)]
  assert.deepEqual(calculateEnergy(powerIntervals(missing, 24), { start: 0, end: 4 * minute }, missing), {
    energy: null, average: null, coverage: 0, peak: null,
  })
})

test('hourly and daily bins use local boundaries and conserve integrated energy', () => {
  const midnight = new Date(2026, 0, 10).getTime()
  const samples = [{ time: midnight - minute, value: 12 }, { time: midnight + 3 * minute, value: 12 }]
  const window = { start: midnight - minute, end: midnight + 3 * minute }
  for (const period of [24, 168]) {
    const buckets = energyBuckets(samples, period, window)
    assert.equal(buckets.length, 2)
    assert.equal(buckets[0].end, midnight)
    assert.equal(buckets[1].start, midnight)
    closeTo(buckets[0].energy, 0.2)
    closeTo(buckets[1].energy, 0.6)
    closeTo(buckets.reduce((total, bucket) => total + bucket.energy, 0), 0.8)
  }
})

test('compares only time windows with simultaneous coverage across all branches', () => {
  const first = powerIntervals([sample(0, 12), sample(4, 12), sample(8, null), sample(12, 12)], 24)
  const second = powerIntervals([sample(0, null), sample(2, 24), sample(6, 24), sample(10, 24)], 24)
  const window = { start: 0, end: 12 * minute }
  const result = compareBranches([first, second], window)
  closeTo(result.energy[0], 0.4)
  closeTo(result.energy[1], 0.8)
  closeTo(result.shares[0], 1 / 3)
  closeTo(result.shares[1], 2 / 3)
  closeTo(result.coverage, 1 / 6)
  assert.deepEqual(compareBranches([first, []], window), {
    energy: [null, null], shares: [null, null], coverage: 0,
  })
  const zero = powerIntervals([sample(0, 0), sample(4, 0)], 24)
  assert.deepEqual(compareBranches([zero, zero], { start: 0, end: 4 * minute }).shares, [null, null])
  const reverse = powerIntervals([sample(0, -6), sample(4, -6)], 24)
  assert.deepEqual(compareBranches([first, reverse], window).shares, [null, null])
})

test('a single valid sample can report a peak without inventing kWh', () => {
  const samples = [sample(0, null), sample(4, 6), sample(8, null)]
  const result = calculateEnergy(powerIntervals(samples, 24), { start: 0, end: HOUR }, samples)
  assert.deepEqual(result, { energy: null, average: null, coverage: 0, peak: { value: 6, time: 4 * minute } })
})

test('exports UTF-8 BOM, CRLF, quoted text, numeric zeros and empty missing values', () => {
  assert.equal(reportCsv([['照明,"A"', null, 0, -1.25, '=1+1']]), '\uFEFF"照明,""A""",,0,-1.25,"\'=1+1"\r\n')
})
