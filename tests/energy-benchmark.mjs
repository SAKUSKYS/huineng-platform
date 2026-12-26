import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const vite = await createServer({ configFile: false, plugins: [vue()], cacheDir: 'node_modules/.vite-energy-benchmark',
  server: { host: '127.0.0.1', port: 18770, hmr: false } })
await vite.listen()
const origin = new URL(vite.resolvedUrls.local[0]).origin
const browser = await chromium.launch({ channel: 'msedge' })
const screenshots = process.env.HUINENG_TEST_SCREENSHOTS
const now = Date.parse('2026-12-17T12:00:00+08:00')
const hour = 3_600_000
const minute = 60_000
const errors = []
const exact = name => ({ name, exact: true })
const button = (scope, name) => scope.getByRole('button', exact(name))
const dialog = (page, name) => page.getByRole('dialog', exact(name))
const main = page => page.locator('.energy-benchmark')
const formal = { mode: 'authenticated', user: { id: 'benchmark-fixture', username: 'benchmark-fixture', name: '能效查看员', permissions: ['analysis.view'],
  siteScope: ['@current-station'], administrator: false, mustChangePassword: false } }
const points = [['in1.p', '1号进线'], ['out1.p', '动力回路'], ['out2.p', '包装回路']].map(([id, device]) => ({ id, device, name: '有功功率', unit: 'kW', value: 25,
  time: now, quality: 'good' }))

async function visit({ width = 1366, theme = 'dark', session = { mode: 'demo' } } = {}) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
  page.setDefaultTimeout(7500)
  page.on('pageerror', error => errors.push(error.stack || error.message))
  await page.clock.setFixedTime(now)
  await page.addInitScript(mode => localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode, shape: 'flat', accent: 'blue' })), theme)
  const queries = []
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/session') return route.fulfill({ json: session })
    if (url.pathname === '/api/telemetry') return route.fulfill({ json: { timestamp: now, scenario: 'normal', points } })
    if (url.pathname !== '/api/history') return route.fulfill({ json: {} })
    const point = url.searchParams.get('point')
    const end = Number(url.searchParams.get('end') || now)
    const hours = Number(url.searchParams.get('hours'))
    queries.push({ point, end, hours })
    const step = hours === 168 ? 24 * minute : 4 * minute
    const start = end - hours * hour
    const times = new Set([start, end])
    for (let time = (Math.floor(start / step) + 1) * step; time < end; time += step) times.add(time)
    const samples = [...times].map(time => ({ time, value: point === 'out2.p' && time > now - 25 * hour && time < now - 24 * hour ? null : point === 'out1.p' ? 25 : 19 }))
    return route.fulfill({ json: { source: 'simulation', point, unit: 'kW', samples } })
  })
  await page.goto(`${origin}/#/energy?view=benchmark`)
  return { page, queries }
}

async function capture(page, file) { if (screenshots) await page.screenshot({ path: join(screenshots, file) }) }

try {
  const { page, queries } = await visit()
  await page.getByRole('heading', exact('用能分析')).waitFor()
  await main(page).getByText('电耗 · 网关历史', exact('电耗 · 网关历史')).first().waitFor()
  assert.deepEqual(queries.map(row => row.point).sort(), ['out1.p', 'out2.p'])
  const rows = page.getByRole('region', exact('同日产品对标表')).locator('tbody tr')
  const units = rows.filter({ hasText: '结构件' })
  const packs = rows.filter({ hasText: '装配组件' })
  assert.match(await units.innerText(), /600.*kWh\/件/s)
  assert.match(await units.innerText(), /产值 · 预设产量/)
  assert.match(await packs.innerText(), /电耗覆盖不足/)
  await page.locator('.energy-benchmark .comparison-plot').waitFor()
  const dates = await page.locator('.energy-benchmark .comparison-canvas text').allTextContents()
  assert.deepEqual(dates.filter(label => /^\d{2}\/\d{2}$/.test(label)), ['12/12', '12/13', '12/14', '12/15', '12/16'])
  assert.equal(await button(units, '结构件').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)')
  await capture(page, 'energy-benchmark-1366.png')

  await button(page, '产量产值').click()
  await button(page, '编辑 2026-12-16 结构件').click()
  const output = dialog(page, '录入产量产值')
  await output.getByLabel('产量（件）', exact('产量（件）')).fill('0')
  await output.getByLabel('产值（元）', exact('产值（元）')).fill('0')
  await button(output, '保存').click()
  await main(page).getByText('产量产值已保存。', exact('产量产值已保存。')).waitFor()
  await button(page, '指标对标').click()
  await units.getByText('零产量及零产值', exact('零产量及零产值')).waitFor()
  await units.getByText('产值 · 手工录入', exact('产值 · 手工录入')).waitFor()
  assert.equal(queries.length, 2, 'editing output must not reload unchanged history')

  await button(page, '产品与工序').click()
  await button(page, '新增工序').click()
  const process = dialog(page, '新增工序')
  await process.getByRole('textbox', exact('工序名称')).fill('成品检验')
  await chooseField(process, '关联用电回路', 'in1.p')
  await button(process, '保存').click()
  await main(page).getByText('工序已保存。', exact('工序已保存。')).waitFor()
  await button(page, '新增产品').click()
  const product = dialog(page, '新增产品')
  await product.getByRole('textbox', exact('产品名称')).fill('质检批次')
  await chooseField(product, '产量单位', 'kg')
  await chooseField(product, '关联工序', { label: '成品检验' })
  await product.getByRole('textbox', exact('单耗目标（kWh/kg）')).fill('1.2')
  await product.getByRole('textbox', exact('万元目标（kWh/万元）')).fill('450')
  await button(product, '保存').click()
  await main(page).getByText('产品与目标已保存。', exact('产品与目标已保存。')).waitFor()
  await button(page, '指标对标').click()
  await rows.filter({ hasText: '质检批次' }).getByText('缺产量产值', exact('缺产量产值')).waitFor()
  const captureCsv = page.waitForEvent('download')
  await button(page, '导出 CSV').click()
  const csv = await readFile(await (await captureCsv).path(), 'utf8')
  assert.match(csv, /用电量\(kWh\).*万元产值电耗/s)
  assert.match(csv, /零产量及零产值/)
  assert.match(csv, /网关历史/)

  const beforeSwitch = queries.length
  await chooseField(main(page), '站点', 'LOCAL-PARK-02')
  await main(page).getByText('先在产品与工序中登记产品和计量回路。', exact('先在产品与工序中登记产品和计量回路。')).waitFor()
  assert.equal(queries.length, beforeSwitch)
  await chooseField(main(page), '站点', 'LOCAL-PARK-01')
  await units.getByText('零产量及零产值', exact('零产量及零产值')).waitFor()

  const { page: mobile } = await visit({ width: 390, theme: 'light' })
  await mobile.locator('.energy-benchmark .comparison-plot').waitFor()
  assert.equal(await main(mobile).evaluate(element => element.scrollWidth), await main(mobile).evaluate(element => element.clientWidth))
  await capture(mobile, 'energy-benchmark-390.png')

  const { page: official, queries: officialCalls } = await visit({ session: formal })
  await main(official).getByText('本站尚未接入实际产量与产值台账。', exact('本站尚未接入实际产量与产值台账。')).waitFor()
  assert.deepEqual(officialCalls, [])
  const { page: foreign, queries: foreignCalls } = await visit({ session: { ...formal, user: { ...formal.user, siteScope: ['other-site'] } } })
  await foreign.getByRole('heading', exact('当前账号没有可访问的站点')).waitFor()
  assert.deepEqual(foreignCalls, [])
  assert.deepEqual(errors, [])
  console.log('Energy benchmark: bound circuits, production value, honest intensity, unit/coverage handling, isolation, CSV and 390px passed.')
} finally {
  await browser.close()
  await vite.close()
}
