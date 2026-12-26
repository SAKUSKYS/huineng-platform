import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const vite = await createServer({ root: 'projects/enterprise-demo', publicDir: '../../public',
  configFile: false, plugins: [vue()], cacheDir: '../../node_modules/.vite-solar-energy',
  server: { fs: { allow: [process.cwd()] }, host: '127.0.0.1', port: 0, hmr: false, watch: { ignored: ['**/.qa/**'] } } })
await vite.listen()
const origin = new URL(vite.resolvedUrls.local[0]).origin
const browser = await chromium.launch({ channel: 'msedge' })
const clock = new Date('2026-12-17T04:00:00Z')
const errors = []
const screenshots = process.env.HUINENG_TEST_SCREENSHOTS
const sample = { mode: 'demo', canSetup: true, user: null }
const formal = { mode: 'authenticated', canSetup: false, user: { id: 'solar-tester', username: 'solar-tester', name: '回归值班员', administrator: false,
  permissions: ['monitor.view', 'analysis.view', 'devices.view'], mustChangePassword: false, siteScope: ['@current-station'] } }
const formalAsset = { id: 'formal-inverter', code: 'PV-T01', name: '东侧逆变器', category: '光伏逆变器', siteId: '@current-station',
  owner: '运维组', deviceId: 'in1', status: 'active', commissionedOn: '2024-01-07' }
const button = (page, name) => page.getByRole('button', { name, exact: true })
const link = (page, name) => page.getByRole('link', { name, exact: true })
const heading = (page, name) => page.getByRole('heading', { name, exact: true })
const pageMain = page => page.locator('main.solar-workspace')
const visible = (page, text) => pageMain(page).getByText(text, { exact: typeof text === 'string' }).first().waitFor()

async function context({ session = sample, width = 1366, mode = 'dark', shape = 'flat' } = {}) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error.stack || error.message))
  await page.clock.setFixedTime(clock)
  await page.addInitScript(appearance => localStorage.setItem('huineng.appearance.v1', JSON.stringify(appearance)), { mode, accent: 'blue', shape })
  const requests = []
  await page.route('**/api/**', request => {
    const url = new URL(request.request().url())
    requests.push(url.pathname)
    if (url.pathname === '/api/session') return request.fulfill({ json: session })
    if (url.pathname === '/api/telemetry') return request.fulfill({ json: { scenario: 'normal', timestamp: clock.getTime(), points: [
      { id: 'in1.p', name: '进线有功', device: '主进线', unit: 'kW', value: 9876, quality: 'good', time: clock.getTime() },
    ] } })
    if (url.pathname === '/api/assets') return request.fulfill({ json: { assets: [formalAsset], positions: [], areas: [], devices: [{ id: 'in1', name: '主进线' }] } })
    if (url.pathname === '/api/site-weather') return request.fulfill({ json: { status: 'ok', weather: { condition: '晴', temperature: 17.5,
      humidity: .48, wind: { direction: 90, scale: 2, speed: 3.1 }, attributions: [], validTime: clock.toISOString() } } })
    return request.fulfill({ json: { status: 'unconfigured' } })
  })
  return { page, requests }
}

async function screenshot(page, file) {
  if (screenshots) await page.screenshot({ path: join(screenshots, file) })
}

try {
  const { page: desktop } = await context()
  await desktop.goto(origin + '/#/solar-monitoring')
  await heading(desktop, '光伏监控').waitFor()
  await visible(desktop, '17.5 °C')
  await visible(desktop, '运行')
  await visible(desktop, '并网电能质量')
  assert.ok(Number(await desktop.locator('.solar-metrics strong').first().innerText()) > 200)
  await screenshot(desktop, 'solar-monitoring-1366.png')

  await link(desktop, '2 号光伏逆变器').click()
  await heading(desktop, '2 号光伏逆变器').waitFor()
  await chooseField(desktop, '运行参数', 'frequency')
  assert.match(desktop.url(), /metric=frequency/)
  assert.equal(await desktop.locator('.comparison-canvas text').first().textContent(), 'Hz')
  await screenshot(desktop, 'solar-inverter-1366.png')
  await link(pageMain(desktop), '发电分析').click()
  await heading(desktop, '光伏分析').waitFor()
  assert.match(desktop.url(), /inverter=pv-inv-02/)
  await visible(desktop, '单位装机发电')
  assert.ok((await button(desktop, '发电绩效').boundingBox()).y < 320)
  assert.ok((await heading(desktop, '太阳辐射预报').boundingBox()).y < 520)
  const todayRows = desktop.locator('.solar-analysis-scroll tbody tr')
  assert.equal(await todayRows.count(), 12)
  await button(desktop, '功率分析').click()
  await heading(desktop, '有功功率趋势').waitFor()
  await button(desktop, '月').click()
  await heading(desktop, '每日峰值功率').waitFor()
  assert.equal(await todayRows.count(), 17)
  await button(desktop, '年').click()
  await heading(desktop, '每月峰值功率').waitFor()
  assert.equal(await todayRows.count(), 12)

  await button(desktop, '收益报表').click()
  await button(desktop, '日').click()
  const defaultRevenue = await desktop.locator('.solar-metrics strong').first().innerText()
  await desktop.getByRole('spinbutton', { name: '自用电价（元/kWh）' }).fill('1.2')
  assert.notEqual(await desktop.locator('.solar-metrics strong').first().innerText(), defaultRevenue)
  await desktop.getByRole('spinbutton', { name: '上网电价（元/kWh）' }).fill('-1')
  assert.equal(await button(desktop, '导出 CSV').isDisabled(), true)
  await desktop.getByRole('spinbutton', { name: '上网电价（元/kWh）' }).fill('0.3')
  const download = desktop.waitForEvent('download')
  await button(desktop, '导出 CSV').click()
  const file = await download
  assert.equal(file.suggestedFilename(), '光伏收益明细-2026-12-17.csv')
  const csv = await readFile(await file.path(), 'utf8')
  assert.match(csv, /演示仿真/u)
  assert.match(csv, /2026-12-17 00:00/u)
  await screenshot(desktop, 'solar-revenue-1366.png')

  await desktop.goto(origin + '/#/solar-analysis?view=performance&date=2026-12-17')
  await heading(desktop, '上期等时段对比').waitFor()
  await visible(desktop, /本期 2026-12-17 00:00 – 2026-12-17 12:00.*上期 2026-12-16 00:00 – 2026-12-16 12:00/)
  await visible(desktop, '仿真性能比')
  await heading(desktop, '逆变器发电对比').waitFor()
  const performanceDownload = desktop.waitForEvent('download')
  await button(desktop, '导出绩效 CSV').click()
  const performanceCsv = await readFile(await (await performanceDownload).path(), 'utf8')
  assert.match(performanceCsv, /绩效汇总.*历史仿真/u)
  assert.match(performanceCsv, /2026-12-16 12:00/u)
  assert.match(performanceCsv, /逆变器对比/u)
  await screenshot(desktop, 'solar-performance-1366.png')
  await chooseField(desktop, '逆变器', 'pv-inv-02')
  assert.equal(await heading(desktop, '逆变器发电对比').count(), 0)
  assert.equal(await pageMain(desktop).getByText('直接供负荷占比', { exact: true }).count(), 0)
  await button(desktop, '方案测算').click()
  await heading(desktop, '发电量对比').waitFor()
  const estimate = pageMain(desktop).getByRole('term').filter({ hasText: '估算发电量差' }).locator('xpath=following-sibling::dd[1]/strong')
  assert.equal(await estimate.innerText(), '0')
  await desktop.getByRole('spinbutton', { name: '交流额定（kW）', exact: true }).fill('80')
  assert.equal(await button(desktop, '导出测算 CSV').isDisabled(), true)
  await button(desktop, '计算方案').click()
  assert.notEqual(await estimate.innerText(), '0')
  const scenarioDownload = desktop.waitForEvent('download')
  await button(desktop, '导出测算 CSV').click()
  const scenarioCsv = await readFile(await (await scenarioDownload).path(), 'utf8')
  assert.match(scenarioCsv, /历史仿真辐照 · 方案估算/u)
  assert.match(scenarioCsv, /410,80,14,25,180/u)
  await screenshot(desktop, 'solar-scheme-1366.png')

  const { page: mobile } = await context({ width: 390, mode: 'light' })
  await mobile.goto(origin + '/#/solar-analysis?period=month')
  await visible(mobile, '发电量构成')
  assert.equal(await mobile.locator('html').getAttribute('data-theme'), 'light')
  assert.equal(await pageMain(mobile).evaluate(node => node.scrollWidth), await pageMain(mobile).evaluate(node => node.clientWidth))
  await screenshot(mobile, 'solar-analysis-390.png')
  await button(mobile, '发电绩效').click()
  await heading(mobile, '发电绩效').waitFor()
  assert.equal(await pageMain(mobile).evaluate(node => node.scrollWidth), await pageMain(mobile).evaluate(node => node.clientWidth))
  await screenshot(mobile, 'solar-performance-390.png')
  await button(mobile, '方案测算').click()
  await heading(mobile, '发电量对比').waitFor()
  assert.equal(await pageMain(mobile).evaluate(node => node.scrollWidth), await pageMain(mobile).evaluate(node => node.clientWidth))
  await screenshot(mobile, 'solar-scheme-390.png')
  await chooseField(mobile, '站点', 'LOCAL-PARK-02')
  await visible(mobile, '此演示站没有光伏发电样本。')
  assert.equal(await mobile.locator('.solar-metrics').count(), 0)

  const { page: glass } = await context({ width: 390, mode: 'light', shape: 'glass-v2' })
  await glass.goto(origin + '/#/solar-analysis?view=performance&period=month')
  await heading(glass, '发电绩效').waitFor()
  assert.equal(await pageMain(glass).evaluate(node => node.scrollWidth), await pageMain(glass).evaluate(node => node.clientWidth))
  const sticky = glass.getByRole('table').locator('thead')
  await sticky.waitFor()
  assert.notEqual(await sticky.evaluate(element => getComputedStyle(element).backdropFilter), 'none')
  await screenshot(glass, 'solar-performance-glass-v2-390.png')

  const { page: operator, requests } = await context({ session: formal })
  await operator.goto(origin + '/#/solar-monitoring')
  await visible(operator, '本站尚未接入光伏实测数据。')
  await link(operator, '东侧逆变器').click()
  await heading(operator, '东侧逆变器').waitFor()
  await visible(operator, '主进线')
  assert.equal(await pageMain(operator).getByText(/9,876/).count(), 0)
  assert.ok(!requests.includes('/api/history'))
  await operator.goto(origin + '/#/solar-analysis?view=revenue')
  await visible(operator, '本站尚未接入光伏实测数据，暂无可用发电或收益记录。')
  assert.equal(await button(operator, '导出 CSV').count(), 0)
  await operator.goto(origin + '/#/solar-analysis?view=scheme')
  await visible(operator, '本站尚未接入光伏实测数据，暂无可用发电或收益记录。')
  assert.equal(await button(operator, '导出测算 CSV').count(), 0)
  await operator.goto(origin + '/#/solar-monitoring?site=LOCAL-PARK-01')
  await visible(operator, '当前范围没有该站点，请选择可访问的站点。')

  const restricted = { ...formal, user: { ...formal.user, permissions: ['monitor.view'] } }
  const { page: viewer, requests: viewerRequests } = await context({ session: restricted })
  await viewer.goto(origin + '/#/solar-monitoring')
  await visible(viewer, '当前账号没有逆变器档案查看权限。')
  assert.ok(!viewerRequests.includes('/api/assets') && !viewerRequests.includes('/api/site-weather'))

  const { page: projectPage } = await context()
  await projectPage.route('http://127.0.0.1:18731/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname.startsWith('/api/')) return route.fallback()
    await route.fulfill({ response: await route.fetch({ url: origin + url.pathname + url.search }) })
  })
  const inventory = { type: 'huineng:inventory-snapshot', version: 1, customerId: 'LOCAL-PARK', revision: 4, catalogVersion: 1,
    projects: [{ id: 'PARK', name: '示例园区项目' }, { id: 'WEST', name: '示例西区项目' }], sites: [
      { id: 'LOCAL-PARK-01', name: '项目屋顶站', projectId: 'PARK', areas: [], devices: [] },
      { id: 'OTHER-ROOF', name: '项目第二屋顶站', projectId: 'PARK', areas: [], devices: [] },
      { id: 'LOCAL-PARK-02', name: '项目西区站', projectId: 'WEST', areas: [], devices: [] },
    ] }
  await projectPage.route('http://127.0.0.1:18732/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<script>addEventListener("message", event => { if (event.data?.type === "huineng:inventory-request") parent.postMessage(' +
      JSON.stringify(inventory) + ', event.origin) })</script>' }))
  const withPlantChoices = 'http://127.0.0.1:18731/#/solar-monitoring?pvArea=grid&pvChart=irradiance&pvDays=7'
  await projectPage.goto(withPlantChoices)
  await link(projectPage, '1 号光伏逆变器').waitFor()
  assert.doesNotMatch(await pageMain(projectPage).getByRole('link',{name:'发电分析'}).getAttribute('href'), /pvArea|pvChart|pvDays/)
  await chooseField(projectPage, '站点', 'OTHER-ROOF')
  assert.match(projectPage.url(), /site=OTHER-ROOF/)
  assert.doesNotMatch(projectPage.url(), /pvArea|pvChart|pvDays/)
  await projectPage.goto(withPlantChoices)
  await chooseField(projectPage, '项目', 'WEST')
  assert.doesNotMatch(projectPage.url(), /pvArea|pvChart|pvDays/)
  await projectPage.locator('.solar-title p').filter({ hasText: '项目西区站' }).waitFor().catch(async error => {
    throw new Error(`${projectPage.url()} ${await pageMain(projectPage).innerText()}`, { cause: error })
  })
  await visible(projectPage, '此演示站没有光伏采集样本。')
  assert.match(projectPage.url(), /project=WEST&site=LOCAL-PARK-02/)
  await chooseField(projectPage, '项目', 'PARK')
  await link(projectPage, '1 号光伏逆变器').waitFor()
  assert.deepEqual(errors, [])
  console.log('Solar energy: monitoring, weather, device drilldown, day/month/year reports, priced CSV, source boundaries and responsive layout passed.')
} finally {
  await browser.close()
  await vite.close()
}
