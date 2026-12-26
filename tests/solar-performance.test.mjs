import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { baselineSolarScheme, inverterSolarComparison, matchedSolarWindows, relativeSolarChange, solarSchemeBuckets,
  summarizeSolarPerformance, validateSolarScheme } = await vite.ssrLoadModule('/src/solarPerformance.ts')
const { parkWeatherLocation: site } = await vite.ssrLoadModule('/src/demoWeather.ts')
const { solarWindow } = await vite.ssrLoadModule('/src/solarEnergy.ts')
await vite.close()

const hour = 3_600_000
const day = hour * 24
const date = value => Date.parse(value + '+08:00')
const start = date('2026-12-17T00:00:00')
const daySpan = { start, end: start + day }
const close = (actual, expected, tolerance = .00001) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`)

test('period comparisons align actual elapsed hours and stop at shorter prior boundaries', () => {
  const partial = matchedSolarWindows('day', { start, end: start + 12 * hour })
  assert.deepEqual(partial.previous, { start: start - day, end: start - 12 * hour })
  const march = solarWindow('month', '2026-03', date('2026-04-02T00:00:00'))
  const sameHours = matchedSolarWindows('month', march)
  assert.equal(sameHours.current.end, date('2026-03-29T00:00:00'))
  assert.equal(sameHours.previous.end, date('2026-03-01T00:00:00'))
  const partialYear = solarWindow('year', '2024', date('2024-06-08T12:15:00'))
  const matchedYear = matchedSolarWindows('year', partialYear)
  assert.equal(matchedYear.current.end - matchedYear.current.start, matchedYear.previous.end - matchedYear.previous.start)
  assert.equal(matchedYear.previous.start, date('2023-01-01T00:00:00'))
  assert.equal(relativeSolarChange(12, 0), null)
})

test('site performance conserves energy and keeps device boundaries visible', () => {
  const total = summarizeSolarPerformance(daySpan, site)
  close(total.selfUsed + total.exported, total.generated)
  close(total.selfUse + total.exportShare, 100)
  close(total.yield, total.generated / total.installedKwp)
  close(total.ratedHours, total.generated / total.ratedKw)
  close(total.capacityFactor, total.ratedHours / 24 * 100)
  close(total.performanceRatio, total.generated / (total.irradiation * total.installedKwp) * 100)
  assert.ok(total.directCoverage > 0 && total.directCoverage < 100)
  assert.ok(total.irradiation > 0 && total.horizontalIrradiation > 0)
  assert.ok(total.peakAt > start && total.peakAt < daySpan.end)
  const devices = inverterSolarComparison(daySpan, site)
  close(devices.reduce((sum, inverter) => sum + inverter.generated, 0), total.generated, .04)
  assert.equal(summarizeSolarPerformance(daySpan, site, devices[0].id).directCoverage, null)
  assert.equal(summarizeSolarPerformance(daySpan, site, 'missing'), undefined)
  const early = summarizeSolarPerformance({ start, end: start + hour }, site)
  assert.equal(early.generated, 0)
  assert.equal(early.selfUse, null)
  assert.equal(early.performanceRatio, null)
  assert.equal(early.peakAt, null)
  assert.equal(summarizeSolarPerformance({ start, end: start }, site), undefined)
})

test('scheme comparison preserves the original basis, detects clipping, and validates input', () => {
  const reference = solarSchemeBuckets('day', daySpan, site, baselineSolarScheme)
  assert.equal(reference.length, 24)
  assert.ok(reference.every(row => row.baseline === row.estimate))
  const limit = solarSchemeBuckets('day', daySpan, site, { ...baselineSolarScheme, installedKwp: 700, ratedKw: 80 })
  assert.ok(limit.some(row => row.clipping > 0))
  assert.ok(limit.every(row => row.peak <= 80 && row.clipping >= 0))
  assert.deepEqual(limit.map(row => row.baseline), reference.map(row => row.baseline))
  const early = solarSchemeBuckets('day', { start, end: start + .25 * hour }, site, baselineSolarScheme)
  assert.deepEqual(early.map(row => [row.label, row.baseline, row.estimate]), [['00:00', 0, 0]])
  assert.equal(validateSolarScheme({ ...baselineSolarScheme, installedKwp: '' }), undefined)
  assert.equal(validateSolarScheme({ ...baselineSolarScheme, ratedKw: Infinity }), undefined)
  assert.equal(validateSolarScheme({ ...baselineSolarScheme, azimuth: 370 }), undefined)
  assert.deepEqual(validateSolarScheme({ ...baselineSolarScheme, tilt: '40' }), { ...baselineSolarScheme, tilt: 40 })
})
