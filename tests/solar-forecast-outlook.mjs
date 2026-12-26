import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'

const output = new URL('../.qa/solar-forecast-outlook/', import.meta.url)
await mkdir(output, { recursive: true })
const server = await createServer({ configFile: false, plugins: [vue()],
  cacheDir: fileURLToPath(new URL('cache/', output)), server: { host: '127.0.0.1', port: 0, hmr: false },
})
await server.listen()
const url = server.resolvedUrls.local[0]
const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
  ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
const errors = []
const quarter = 15 * 60_000
const start = Date.parse('2026-12-16T15:30:00Z')
const values = [[100, 80], [100, 0], [0, null], [200, 300], [null, null], [500, 900], [600, 1000], [0, 0]]
const valid = values.map(([ghi, poa], index) => ({ time: start + quarter * index, ghi, poa }))
const reading = valid.filter((_, index) => index !== 4).map(item => ({
  forecastTime: new Date(item.time).toISOString(), ghi: item.ghi, poa: item.poa,
}))
const plant = { installedKwp: 100, ratedKw: 50, efficiency: .8 }
const day = (page, date) => page.locator(`[data-solar-forecast-day="${date}"]`)
const plot = page => page.getByRole('img', { name: '太阳辐射预报曲线', exact: true })
const screenshot = (page, name) => page.screenshot({ path: fileURLToPath(new URL(name, output)), animations: 'disabled' })

async function fixture(width, query) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
  const page = await context.newPage()
  page.setDefaultTimeout(8500)
  page.on('pageerror', error => errors.push(error.stack))
  const requests = []
  await page.route('**/api/site-solar?**', route => {
    const params = new URL(route.request().url()).searchParams
    requests.push(params)
    return route.fulfill({ json: { status: 'ok', forecast: { forecasts: params.get('siteId') === 'next-site' ? [] : reading,
      attributions: ['视图验收夹具'] } } })
  })
  await page.goto(url + 'tests/fixtures/site-solar.html?expanded&' + query)
  await plot(page).waitFor()
  return { context, page, requests }
}

try {
  const { buildSolarForecastOutlook } = await server.ssrLoadModule('/src/solarForecastOutlook.ts')
  const slots = Array.from({ length: 96 }, (_, index) => valid[index] ?? { time: start + index * quarter, ghi: null, poa: null })
  const model = buildSolarForecastOutlook(slots, 'poa', plant)
  assert.deepEqual(model.peak, { time: Date.parse('2026-12-16T16:45:00Z'), value: 50 })
  assert.equal(model.covered, 6)
  assert.equal(model.total, 32.6)
  assert.ok(Math.abs(model.days.reduce((sum, day) => sum + (day.amount ?? 0), 0) - model.total) < 1e-10)
  assert.ok(Math.abs(model.days.reduce((sum, day) => sum + (day.share ?? 0), 0) - 1) < 1e-10)
  assert.deepEqual(model.days.map(day => [day.date, day.expected, day.covered, day.effectiveMinutes]), [
    ['2026-12-16', 2, 2, 0], ['2026-12-17', 94, 4, 45],
  ])
  assert.equal(buildSolarForecastOutlook([{ time: start, ghi: null, poa: null }], 'ghi').total, null)
  const zero = buildSolarForecastOutlook([{ time: start, ghi: 0, poa: null }], 'ghi')
  assert.equal(zero.total, 0)
  assert.equal(zero.days[0].share, null)
  assert.equal(zero.days[0].windows.length, 0)

  const formal = await fixture(390, 'theme=light')
  const toggle = formal.page.getByRole('button', { name: /分日辐照与有效时段/ })
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await day(formal.page, '2026-12-16').isVisible(), false)
  assert.equal(await formal.page.locator('.solar-estimated-peak').count(), 0)
  assert.equal(formal.requests[0].get('hours'), '24')
  await toggle.press('Enter')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  assert.match(await toggle.innerText(), /覆盖 7.3% · 7\/96 点/)
  assert.match(await day(formal.page, '2026-12-16').innerText(), /0.05 kWh\/m²[\s\S]*23:30–24:00[\s\S]*2\/2 点/)
  assert.match(await day(formal.page, '2026-12-17').innerText(), /0.33 kWh\/m²[\s\S]*00:15–00:30[\s\S]*00:45–01:15[\s\S]*5\/94 点/)
  await formal.page.getByText(/GHI ≥ 100 W\/m² 计入有效时段/).waitFor()
  await formal.page.getByText(/暂无可用于估算的装机参数/).waitFor()
  assert.equal(await formal.page.evaluate(() => document.documentElement.scrollWidth), 390)
  await screenshot(formal.page, 'radiation-390.png')
  await formal.page.evaluate(() => window.solarFixture.switchSite())
  await formal.page.getByText('预报返回了空数据或全部缺测。', { exact: true }).waitFor()
  assert.equal(await formal.page.locator('[data-solar-forecast-day]').count(), 0)
  await formal.context.close()

  const generation = await fixture(1366, 'plant')
  assert.equal(generation.requests[0].get('tilt'), '25')
  const outputToggle = generation.page.getByRole('button', { name: /分日出力与有效时段/ })
  await outputToggle.click()
  assert.match(await generation.page.locator('.solar-estimated-peak').innerText(), /50 kW[\s\S]*12\/17 00:45/)
  assert.match(await day(generation.page, '2026-12-17').innerText(), /31 kWh[\s\S]*00:15–00:30[\s\S]*00:45–01:15/)
  await generation.page.getByText(/POA ≥ 100 W\/m² 计入有效时段/).waitFor()
  await generation.page.getByRole('link', { name: '和风天气', exact: true }).waitFor()
  await generation.page.getByText('视图验收夹具', { exact: true }).waitFor()
  await generation.page.getByRole('button', { name: '未来 72 小时', exact: true }).click()
  await plot(generation.page).waitFor()
  await outputToggle.click()
  assert.equal(await generation.page.locator('[data-solar-forecast-day]').count(), 4)
  assert.match(await day(generation.page, '2026-12-18').innerText(), /缺测[\s\S]*0\/96 点/)
  assert.match(await day(generation.page, '2026-12-19').innerText(), /缺测[\s\S]*0\/94 点/)
  await screenshot(generation.page, 'generation-1366.png')
  await generation.context.close()
  assert.deepEqual(errors, [])
  console.log('Solar forecast outlook passed: Beijing partial days, separate basis, clipping ties, split windows, missing coverage and responsive details')
} finally {
  await browser.close()
  await server.close()
}
