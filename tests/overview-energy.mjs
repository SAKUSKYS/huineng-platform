import assert from 'node:assert/strict'
import { command, openTemporarySite } from './customer-tools.mjs'

const local = 'http://127.0.0.1:18731'
const day = new Date('2026-06-20T12:30:00+08:00')
const night = new Date('2026-06-20T00:15:00+08:00')
const main = local + '/#/overview'
const sampleSite = 'LOCAL-PARK-01'
const organizer = { username: 'run.energy.admin', name: '总览回归管理员', password: 'Run-energy_Local1!' }
const configureMenus = (page, routes) => page.evaluate(routes => {
  const key = 'huineng.menu-visibility.v1.demo'
  localStorage.setItem(key, JSON.stringify(routes))
  window.dispatchEvent(new StorageEvent('storage', { key }))
}, routes)

const firstNumber = raw => Number(raw.trim().match(/^-?\d[\d,.]*/)?.[0].replaceAll(',', ''))

export async function testOverviewEnergy(browser, server, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 960 }, reducedMotion: 'reduce' })
  const errors = []
  const requests = []
  try {
    await openTemporarySite(context, server)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => requests.push(new URL(request.url()).pathname))
    await page.goto(main)
    const strip = page.getByRole('region', { name: '光储运行', exact: true })
    await strip.waitFor()
    const overview = page.getByRole('main', { name: '运行总览', exact: true })
    const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })
    const runTime = overview.locator('.run-load .run-chart-foot time')
    await runTime.waitFor()
    const liveDate = localDate.format(new Date(await runTime.getAttribute('datetime')))
    const solarDate = localDate.format(new Date(await strip.locator('time').getAttribute('datetime')))
    assert.equal(solarDate, liveDate, 'normal system clock must keep distribution and renewables on the same Beijing day')
    const coverage = overview.locator('.run-kpi').filter({ hasText: '今日用电量' }).getByText(/估算 · 覆盖/)
    await coverage.waitFor()
    assert.notEqual(await coverage.innerText(), '估算 · 覆盖 0.5%')
    await strip.scrollIntoViewIfNeeded()
    await screenshot(page, 'overview-renewables-current-1366.png')
    await page.clock.setFixedTime(day)
    await page.reload()
    await strip.waitFor()
    assert.equal(await strip.locator('[data-renewable-panel]').count(), 3)
    assert.equal(await strip.getByRole('link').count(), 0)
    assert.equal(await strip.locator('path.run-energy-trend-line').count(), 2)
    assert.ok(await overview.evaluate(element => {
      const load = element.querySelector('.run-load')
      const alarms = element.querySelector('#run-alarms-title')
      const strip = element.querySelector('.run-energy-strip')
      return Boolean(load.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        Boolean(alarms.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING)
    }))
    assert.equal(requests.some(path => ['/api/assets', '/api/site-solar', '/api/site-weather'].includes(path)), false)
    const raw = await strip.locator('[data-renewable-value]').allTextContents()
    const shared = raw.map(firstNumber)
    assert.ok(shared[0] > 0 && shared[1] > 0 && shared[2] > 20)
    assert.match(await strip.locator('.run-energy-source').first().innerText(), /06\/20 12:30/)
    await strip.scrollIntoViewIfNeeded()
    await screenshot(strip, 'overview-renewables-1366.png')
    await strip.getByLabel('近 24 小时光伏功率曲线', { exact: true }).press('ArrowLeft')
    await strip.getByRole('status').getByText(/kW/).waitFor()

    await page.goto(local + '/#/solar-monitoring?site=' + sampleSite)
    const solar = page.getByRole('definition').and(page.locator('.solar-metrics dd'))
    await solar.first().waitFor()
    const solarNumbers = await page.locator('.solar-metrics dd strong').allTextContents()
    assert.deepEqual(solarNumbers.slice(0, 2).map(firstNumber), shared.slice(0, 2))
    await page.goto(local + '/#/storage?site=' + sampleSite)
    const storage = page.getByRole('region', { name: '储能指标', exact: true })
    await storage.waitFor()
    assert.deepEqual((await storage.locator('article strong').allTextContents()).slice(0, 2).map(firstNumber), shared.slice(2, 4))
    await page.goto(local + '/#/microgrid?site=' + sampleSite)
    const grid = page.getByRole('group', { name: '光伏、储能、电网和负荷之间的能量流' })
    await grid.waitFor()
    assert.equal(firstNumber(await grid.locator('[data-source="grid"] strong').innerText()), shared[4])

    await page.goto(main)
    await strip.waitFor()
    await configureMenus(page, ['solar-monitoring', 'storage'])
    const onlyGrid = page.getByRole('region', { name: '园区并网', exact: true })
    await onlyGrid.waitFor()
    assert.equal(await onlyGrid.locator('[data-renewable-panel]').count(), 1)
    assert.equal(await onlyGrid.locator('[data-panels="1"]').count(), 1)
    await configureMenus(page, ['solar-monitoring', 'storage', 'microgrid'])
    await onlyGrid.waitFor({ state: 'detached' })
    assert.equal(await page.locator('.run-energy-strip').count(), 0)
    await overview.getByRole('heading', { name: '负荷曲线', exact: true }).waitFor()
    await page.goto(local + '/#/solar-monitoring?site=' + sampleSite)
    await page.getByRole('heading', { level: 1, name: '光伏监控', exact: true }).waitFor()
    await configureMenus(page, [])

    await page.clock.setFixedTime(night)
    await page.goto(main)
    await strip.waitFor()
    assert.equal(firstNumber(await strip.locator('[data-renewable-value="solar"]').innerText()), 0)
    await strip.getByText('待机功率', { exact: true }).waitFor()
    await strip.getByText('购电功率', { exact: true }).waitFor()
    await strip.getByText('近 24 小时 · 06/19 00:15 至 06/20 00:15', { exact: true }).waitFor()
    const nightPath = await strip.locator('[data-trend="solar"] .run-energy-trend-line').getAttribute('d')
    assert.ok((nightPath.match(/L/g) ?? []).length > 90, 'night view retains the prior daylight curve')
    await strip.scrollIntoViewIfNeeded()
    await screenshot(strip, 'overview-renewables-night-1366.png')
    await page.setViewportSize({ width: 390, height: 844 })
    for (const [mode, shape] of [['light', 'round'], ['dark', 'square'], ['dark', 'flat']]) {
      await page.evaluate(({ mode, shape }) => window.huinengAppearance.write({ mode, shape }), { mode, shape })
      await page.locator(`html[data-theme="${mode}"][data-shape="${shape}"]`).waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
      await strip.scrollIntoViewIfNeeded()
      await screenshot(strip, `overview-renewables-${mode}-${shape}-390.png`)
    }

    await page.goto(main + '?site=LOCAL-PARK-02')
    await overview.getByRole('heading', { name: '运行总览', exact: true }).waitFor()
    assert.equal(await page.locator('.run-energy-strip').count(), 0)
    await command(context, server, '/api/session/setup', organizer)
    await page.goto(main)
    await page.reload()
    await overview.getByRole('heading', { name: '负荷曲线', exact: true }).waitFor()
    assert.equal(await page.locator('.run-energy-strip').count(), 0)
    assert.deepEqual(errors, [])
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
}
