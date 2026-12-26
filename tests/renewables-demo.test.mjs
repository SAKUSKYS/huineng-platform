import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const demo = await vite.ssrLoadModule('/src/renewablesDemo.ts')
const solar = await vite.ssrLoadModule('/src/solarEnergy.ts')
const weather = await vite.ssrLoadModule('/src/demoWeather.ts')
const grid = await vite.ssrLoadModule('/src/microgridAnalysis.ts')
await vite.close()

const { beijingDayStart, demoInverterPower, renewablesDemoBatteryEfficiency, renewablesDemoBatteryKwh, renewablesDemoFrame,
  renewablesDemoHistory, renewablesDemoInverters, renewablesDemoStep } = demo
const { demoSolarBuckets, solarPeriodStart, solarWindow } = solar
const midnight = Date.parse('2026-12-16T16:00:00Z')
const hour = 3_600_000
const day = 24 * hour
function close(actual, expected, tolerance = 1e-8) { assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`) }

test('short gateway outages break both energy curves and exclude unsampled time', () => {
  const reading = { solarKw: 30, loadKw: 100, gridKw: 70, batteryKw: 0, soc: 28 }
  const frames = [0, 60, 72, 132].map((seconds, i) => ({ ...reading, timestamp: midnight + seconds * 1000, gapBefore: i === 2 }))
  const totals = grid.microgridTotals(frames, true)
  close(totals.imported, 70 / 30)
  close(totals.solar, 1)
  close(solar.demoSolarTotals(frames).generated, 1)
  for (const key of ['solarKw', 'gridKw']) {
    const samples = grid.energySamples(frames, key)
    assert.equal(samples.length, 5)
    assert.equal(samples[2].value, null)
    assert.ok(samples[1].time < samples[2].time && samples[2].time < samples[3].time)
  }
})

test('the three applications share Beijing samples and a balanced microgrid', () => {
  assert.equal(beijingDayStart(midnight + 12 * hour), midnight)
  const samples = renewablesDemoHistory({ start: midnight, end: midnight + day })
  assert.equal(samples.length, 97)
  assert.equal(samples[1].timestamp - samples[0].timestamp, renewablesDemoStep)
  assert.equal(samples[0].solarKw, 0)
  assert.ok(samples[48].solarKw > 200)
  assert.equal(samples[96].solarKw, 0)
  for (const sample of samples) {
    close(sample.solarKw + sample.batteryKw + sample.gridKw, sample.loadKw)
    close(renewablesDemoInverters.reduce((total, device) => total + demoInverterPower(sample, device.id), 0), sample.solarKw, .002)
    assert.ok(sample.soc >= 0 && sample.soc <= 100)
  }
  const later = renewablesDemoFrame(midnight + 14 * hour)
  const initial = renewablesDemoFrame(midnight + 10 * hour)
  assert.ok(initial.batteryKw < 0)
  close(later.soc - initial.soc, -initial.batteryKw * 4 * renewablesDemoBatteryEfficiency / renewablesDemoBatteryKwh * 100, .002)
  assert.equal(samples[0].soc, samples[96].soc)
})

test('solar reports preserve Beijing calendar boundaries and conserve generated energy', () => {
  assert.equal(solarPeriodStart('day', '2026-12-17'), midnight)
  assert.equal(solarPeriodStart('day', '2026-02-29'), null)
  const dayWindow = solarWindow('day', '2026-12-17', midnight + 11.5 * hour)
  assert.equal(dayWindow.end, midnight + 11.5 * hour)
  assert.equal(demoSolarBuckets('day', dayWindow).length, 12)
  const leap = solarWindow('month', '2024-02', midnight)
  assert.equal(leap.end - leap.start, 29 * day)
  const annual = demoSolarBuckets('year', solarWindow('year', '2024', midnight))
  assert.deepEqual(annual.map(row => (row.end - row.start) / day), [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31])
  for (const row of annual) {
    assert.ok(row.generated > 0 && row.selfUsed > 0 && row.exported > 0)
    close(row.selfUsed + row.exported, row.generated, .0001)
  }
  const fullDay = { start: midnight, end: midnight + day }
  const site = demoSolarBuckets('day', fullDay).reduce((sum, row) => sum + row.generated, 0)
  const inverters = renewablesDemoInverters.reduce((total, device) => total +
    demoSolarBuckets('day', fullDay, device.id).reduce((sum, row) => sum + row.generated, 0), 0)
  close(site, inverters, .04)
})

test('weather, solar radiation and simulated AC power share site coordinates and the quarter-hour grid', () => {
  const { demoSolarForecast, demoWeather, demoWeatherLocation, estimatePvPower } = weather
  const site = demoWeatherLocation('LOCAL-PARK-01')
  const remote = demoWeatherLocation('alternate-site', { latitude: 35.1, longitude: 121.4 })
  const today = demoSolarForecast(midnight, site, 24, demo.renewablesDemoPlane)
  const future = demoSolarForecast(midnight, site, 72, demo.renewablesDemoPlane)
  assert.equal(today.length, 96)
  assert.equal(future.length, 288)
  assert.deepEqual(future.slice(0, today.length), today)
  assert.equal(today[0].ghi, 0)
  assert.ok(today[48].ghi > 200)
  assert.equal(today[95].poa, 0)
  assert.ok(today.every(row => row.ghi >= 0 && row.poa >= 0))
  assert.notDeepEqual(demoWeather(midnight + 12 * hour, site), demoWeather(midnight + 12 * hour, remote))
  const flat = demoSolarForecast(midnight, site, 24, { tilt: 0, azimuth: 180 })
  assert.ok(flat.every(row => row.ghi === row.poa))
  const noon = today[48]
  close(renewablesDemoFrame(noon.time, site).solarKw, estimatePvPower(noon.poa, demo.renewablesDemoPlant), .001)
})
