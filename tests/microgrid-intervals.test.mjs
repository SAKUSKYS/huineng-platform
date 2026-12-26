import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { estimatedGridCosts } = await vite.ssrLoadModule('/src/storageAnalytics.ts')
const { microgridTotals } = await vite.ssrLoadModule('/src/microgridAnalysis.ts')
await vite.close()

const start = Date.parse('2026-12-16T09:55:00+08:00')
const minute = 60_000
const reading = (offset, gapBefore = false) => ({
  timestamp: start + offset * minute, gapBefore, loadKw: 90, solarKw: 30, batteryKw: 12, gridKw: 48, soc: 50,
})
const span = (first, last) => ({ start: start + first * minute, end: start + last * minute })
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' ≠ ' + expected)

test('irregular samples cross the 10:00 Beijing tariff boundary and split at a report boundary', () => {
  const readings = [reading(0), reading(8), reading(11)]
  const costs = estimatedGridCosts(readings, span(0, 11))
  close(costs.savings, 12 * (5 * .74 + 6 * 1.16) / 60)
  close(costs.savings, estimatedGridCosts(readings, span(0, 7)).savings + estimatedGridCosts(readings, span(7, 11)).savings)
  close(microgridTotals(readings, true, span(1, 10)).imported, 48 * 9 / 60)
})

test('short outage, long unsampled interval and last frame add no cost or duration', () => {
  const readings = [reading(0), reading(2, true), reading(5), reading(28), reading(30)]
  const range = span(0, 50)
  const totals = microgridTotals(readings, true, range)
  assert.equal(totals.duration, 5 * minute)
  close(totals.solar, 30 * 5 / 60)
  close(estimatedGridCosts(readings, range).savings, 12 * (3 * .74 + 2 * 1.16) / 60)
  assert.equal(microgridTotals(readings, true, span(10, 14)).duration, 0)
  assert.equal(estimatedGridCosts(readings, span(10, 14)).savings, 0)
})

test('negative exchange is valued at export price and demo intervals retain quarter-hour settlement', () => {
  const readingWithExport = { ...reading(0), solarKw: 100, gridKw: -22 }
  close(estimatedGridCosts([readingWithExport]).savings, 12 * .32 * .25)
  close(estimatedGridCosts([readingWithExport, reading(1)], span(0, 1)).savings, 12 * .32 / 60)
})
