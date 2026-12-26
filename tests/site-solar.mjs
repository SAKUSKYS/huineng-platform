import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'

const vite = await createServer({ configFile: false, plugins: [vue()], cacheDir: 'node_modules/.vite-site-solar',
  server: { host: '127.0.0.1', port: 18762, hmr: false } })
await vite.listen()
const origin = new URL(vite.resolvedUrls.local[0]).origin
const browser = await chromium.launch({ channel: 'msedge' })
const requests = []
const errors = []
const exact = name => ({ name, exact: true })
const button = (page, name) => page.getByRole('button', exact(name))
const plot = page => page.getByRole('img', exact('太阳辐射预报曲线'))
const slider = page => page.getByRole('slider', exact('预报时刻'))
const screenshots = process.env.HUINENG_TEST_SCREENSHOTS
const originLink = 'https://developer.qweather.com/attribution.html'

try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(7000)
  let releaseForecast
  const delayedForecast = new Promise(resolve => { releaseForecast = resolve })
  await page.route('**/api/site-solar?**', async route => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams)
    requests.push(query)
    if (requests.length === 1) return route.fulfill({ json: { status: 'unconfigured' } })
    if (query.siteId === 'next-site') return route.fulfill({ json: { status: 'ok', forecast: { forecasts: [] } } })
    if (requests.length === 3) await delayedForecast
    return route.fulfill({ json: { status: 'ok', forecast: { attributions: [originLink, '回归样例数据'], forecasts: [
      { forecastTime: '2026-12-16T16:00:00Z', ghi: 0, poa: 0 },
      { forecastTime: '2026-12-16T16:15:00Z', ghi: 250, poa: 300 },
      { forecastTime: '2026-12-16T16:45:00Z', ghi: null, poa: 155 },
    ] } } }).catch(() => {})
  })
  await page.goto(origin + '/tests/fixtures/site-solar.html')
  assert.deepEqual(requests, [])
  assert.equal(await page.getByRole('button', exact('查看演示样例')).count(), 0)
  await page.evaluate(() => window.solarFixture.open())
  await button(page, '查询预报').waitFor()
  assert.deepEqual(requests, [])
  await button(page, '查询预报').click()
  await page.getByText('正式太阳辐射预报尚未配置。', { exact: true }).waitFor()
  await button(page, '未来 72 小时').click()
  await page.getByRole('checkbox', exact('阵列平面 POA')).check()
  await page.getByRole('spinbutton', exact('倾角（°）')).fill('0')
  await page.getByRole('spinbutton', exact('方位角（°）')).fill('180')
  await button(page, '查询预报').click()
  await plot(page).waitFor()
  assert.deepEqual(requests, [
    { siteId: 'solar-test', hours: '24' }, { siteId: 'solar-test', hours: '72', tilt: '0', azimuth: '180' },
  ])
  await page.getByText('峰值 300 W/m² · 12/17 00:15').waitFor()
  assert.equal(await page.getByRole('link', exact('数据归因')).getAttribute('href'), originLink)
  await page.getByText('回归样例数据', { exact: true }).waitFor()
  assert.equal(await slider(page).getAttribute('max'), '287')
  await slider(page).press('Home')
  await page.getByText('水平面 GHI 0 W/m²', { exact: true }).waitFor()
  await slider(page).press('ArrowRight')
  await slider(page).press('ArrowRight')
  await page.getByText('水平面 GHI 缺测', { exact: true }).waitFor()
  await page.getByText('阵列平面 POA 缺测', { exact: true }).waitFor()
  await slider(page).press('ArrowRight')
  await page.getByText('阵列平面 POA 155 W/m²', { exact: true }).waitFor()
  assert.equal(await plot(page).locator('circle.solar-poa').count(), 2)

  const pending = page.waitForRequest('**/api/site-solar?**')
  await button(page, '查询预报').click()
  await pending
  const aborted = page.waitForEvent('requestfailed', request => new URL(request.url()).searchParams.get('siteId') === 'solar-test')
  await page.evaluate(() => window.solarFixture.switchSite())
  await aborted
  // The first site's held response must never replace the new site's empty result.
  await button(page, '查询预报').click()
  await page.getByText('预报返回了空数据或全部缺测。', { exact: true }).waitFor()
  releaseForecast()
  assert.equal(await plot(page).count(), 0)
  assert.equal(requests.at(-1).siteId, 'next-site')

  for (const [width, height, colorScheme] of [[390, 844, 'light'], [1366, 900, 'dark']]) {
    const demo = await browser.newPage({ viewport: { width, height }, timezoneId: 'America/Los_Angeles', colorScheme, reducedMotion: 'reduce' })
    demo.setDefaultTimeout(7000)
    demo.on('pageerror', error => errors.push(error.message))
    await demo.clock.setFixedTime(new Date('2026-12-16T16:00:00Z'))
    await demo.addInitScript(mode => localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode, accent: 'blue', shape: 'square' })), colorScheme)
    const demoQueries = []
    await demo.route('**/api/**', route => {
      const pathname = new URL(route.request().url()).pathname
      if (pathname === '/api/session') return route.fulfill({ json: { mode: 'demo', canSetup: true, user: null } })
      if (pathname === '/api/telemetry') return route.fulfill({ json: { scenario: 'normal', timestamp: Date.now(), points: [] } })
      if (pathname === '/api/alarms') return route.fulfill({ json: { source: 'simulation', events: [] } })
      if (pathname === '/api/site-solar') demoQueries.push(route.request().url())
      return route.fulfill({ json: { status: 'unconfigured' } })
    })
    await demo.route('http://127.0.0.1:18732/**', route => route.abort())
    await demo.goto(origin + '/#/asset-management?tab=map&site=LOCAL-PARK-01&focus=solar')
    await demo.getByText('辐照估算', { exact: true }).waitFor()
    const weather = demo.getByRole('region', { name: '站点天气', exact: true })
    await weather.getByText('气象参考值', { exact: true }).waitFor()
    const parkConditions = await weather.locator('.asset-site-weather-data').innerText()
    assert.equal(await weather.getByRole('link', { name: '和风天气' }).count(), 0)
    const peak = await demo.locator('.solar-summary [data-series="ghi"]').innerText()
    assert.ok(Number(peak.match(/峰值 (\d+)/)?.[1]) > 200, peak)
    assert.equal(await button(demo, '查看演示样例').count(), 0)
    assert.equal((await plot(demo).locator('path.solar-ghi').getAttribute('d')).match(/M/g)?.length, 1)
    assert.equal(await demo.locator('html').getAttribute('data-theme'), colorScheme)
    assert.equal(await slider(demo).getAttribute('max'), '95')
    const label = await plot(demo).getByText('W/m²', { exact: true }).boundingBox()
    assert.ok(label.height >= 11, 'chart labels remain legible without viewport-width scaling')
    assert.equal(await demo.evaluate(() => document.documentElement.scrollWidth), width)
    const selectedKw = demo.locator('.solar-estimated-power strong')
    assert.ok(Number((await selectedKw.textContent()).match(/[\d.]+/)[0]) > 0)
    await slider(demo).press('Home')
    await demo.getByText('水平面 GHI 0 W/m²', { exact: true }).waitFor()
    assert.equal(await selectedKw.textContent(), '0 kW')
    await plot(demo).click({ position: { x: Math.round((await plot(demo).boundingBox()).width / 2), y: 74 } })
    assert.notEqual(await slider(demo).inputValue(), '0')
    if (screenshots) await demo.screenshot({ path: join(screenshots, `assets-solar-24-${width}.png`) })
    const withPoa = demo.waitForRequest(req => {
      const params = new URL(req.url()).searchParams
      return params.get('hours') === '72' && params.get('tilt') === '25' && params.get('azimuth') === '180'
    })
    await button(demo, '未来 72 小时').click()
    await withPoa
    const poa = await demo.locator('.solar-summary [data-series="poa"]').innerText()
    assert.ok(Number(poa.match(/峰值 (\d+)/)?.[1]) > 200, poa)
    assert.equal(await slider(demo).getAttribute('max'), '287')
    assert.ok(demoQueries.some(url => new URL(url).searchParams.get('hours') === '24'))
    if (screenshots) {
      const path = join(screenshots, `assets-solar-72-${width}.png`)
      if (width === 390) await demo.locator('.solar-panel').screenshot({ path })
      else await demo.screenshot({ path })
    }
    await demo.locator('.asset-map-site[data-asset-map-site="LOCAL-PARK-02"]').click()
    await demo.waitForURL('**/*site=LOCAL-PARK-02')
    assert.equal(await plot(demo).count(), 0)
    assert.notEqual(await weather.locator('.asset-site-weather-data').innerText(), parkConditions)
    await demo.goto(origin + '/#/solar-analysis?site=LOCAL-PARK-01')
    await plot(demo).waitFor()
    assert.equal(await demo.getByRole('heading', { name: '太阳辐射预报', exact: true }).count(), 1)
    assert.equal(await demo.locator('.solar-panel summary').count(), 0)
    const outlook = demo.getByRole('button', { name: /分日出力与有效时段/ })
    await outlook.waitFor()
    assert.equal(await outlook.getAttribute('aria-expanded'), 'false')
    if (screenshots) {
      await demo.screenshot({ path: join(screenshots, `solar-analysis-forecast-${width}.png`) })
      await outlook.click()
      const forecast = demo.locator('.solar-panel')
      const path = join(screenshots, `solar-analysis-outlook-${width}.png`)
      if (width === 390) {
        await demo.setViewportSize({ width, height: 1060 })
        await forecast.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
        await demo.screenshot({ path, animations: 'disabled' })
      } else await forecast.screenshot({ path, animations: 'disabled' })
    }
    if (width === 1366) for (const path of ['solar-monitoring', 'microgrid', 'sites']) {
      await demo.goto(origin + `#/${path}?site=LOCAL-PARK-01`)
      await weather.getByText('气象参考值', { exact: true }).waitFor()
      assert.equal(await weather.locator('.asset-site-weather-data').innerText(), parkConditions)
    }
    await demo.close()
  }
  assert.deepEqual(errors, [])
  console.log('Solar forecast: official fetch, 72 h POA, Beijing time, zero vs missing, site switching and automatic responsive simulation passed.')
} finally {
  await browser.close()
  await vite.close()
}
