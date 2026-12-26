import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const customers = [
  ['overview', '运行总览'], ['points', '实时测点'], ['twin', '三维看板'], ['my-dashboard', '我的看板'],
  ['compare', '曲线对比'], ['load-analysis', '负荷分析'], ['history', '历史趋势'],
  ['energy', '用能分析'], ['reports', '运行报表'], ['daily', '用电日报'], ['tariffs', '分时电费'],
  ['alarms', '告警中心'], ['notifications', '设置'], ['settings', '设置'], ['automation', '联动规则'],
  ['workorders', '工单中心'], ['workorders?new=1', '工单中心'],
  ['inspections', '巡检计划'], ['inspection-records', '巡检记录'],
  ['devices', '设备台账'], ['device?device=out1', '动力回路'], ['device?device=missing', '设备详情'],
  ['sites', '站点总览'], ['asset-management', '资产管理'], ['product-models', '产品模型'], ['power-quality', '电能质量'],
  ['device-groups', '设备分组'], ['screen', '汇能智能 · 配电监控大屏'],
  ['solar-monitoring', '光伏监控'], ['solar-analysis', '光伏分析'],
  ['storage', '储能监控'], ['storage-analysis', '储能分析'], ['microgrid', '微电网'], ['microgrid-analysis', '微网分析'],
  ['data-query', '数据查询'], ['carbon-analysis', '能碳分析'], ['defects', '缺陷管理'], ['shift-handover', '交接班管理'],
  ['workload', '工作量统计'], ['device-topology', '设备拓扑'], ['spare-parts', '备品备件'],
  ['station-monitoring', '站房监测'], ['metering', '用能计量'],
  ['live'], ['editor'], ['example'], ['accounts', '账号管理'], ['permission-groups', '账号管理'], ['organization', '账号管理'], ['audit-records', '审计日志'],
  ['account-setup', '启用账号管理'], ['platform-authorization', '平台授权'], ['invalid-layout-route', '找不到页面'],
]
const analytics = ['compare', 'load-analysis', 'history', 'energy', 'reports', 'daily', 'tariffs']
export const accounts = [['accounts', '账号管理'], ['permission-groups', '账号管理'], ['organization', '账号管理'], ['audit-records', '审计日志'], ['account', '个人账号'], ['platform-authorization', '平台授权']]
const providerPages = [
  ...['overview', 'customers', 'authorization', 'plans', 'inventory', 'product-models', 'assistance', 'tickets', 'sla', 'knowledge', 'records'].map(route => `#/${route}`),
  'customer.html?customer=HN-2401', 'tickets.html?customer=LOCAL-PARK', 'help.html',
]
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const asset = /\/assets\/[^/?]+\.(?:css|js)$/

function installProbe() {
  const rounds = []
  let current
  function scan() {
    if (!current) return
    current.frames++
    for (const svg of document.querySelectorAll('svg')) {
      if (svg.ownerSVGElement) continue
      const view = svg.viewBox.baseVal
      const width = Number(svg.getAttribute('width'))
      const height = Number(svg.getAttribute('height'))
      const artwork = Boolean(svg.closest('.diagram-panel, .run-ring, .donut, .board-trend, .load-chart, .comparison-plot, .load-plot'))
      const lucide = svg.classList.contains('lucide') || svg.hasAttribute('data-lucide')
      const iconView = view.width > 0 && view.height > 0 && view.width <= 48 && view.height <= 48
      const declaredIcon = width > 0 && height > 0 && width <= 48 && height <= 48
      const icon = lucide || iconView || declaredIcon
      if (artwork && !icon) { current.artwork++; continue }
      if (!icon) continue
      const bounds = svg.getBoundingClientRect()
      if (bounds.width <= 0 || bounds.height <= 0 || bounds.bottom <= 0 || bounds.right <= 0 || bounds.top >= innerHeight || bounds.left >= innerWidth) continue
      if (getComputedStyle(svg).visibility !== 'visible') continue
      current.icons++
      const largest = Math.max(bounds.width, bounds.height)
      current.maxIcon = Math.max(current.maxIcon, Math.round(largest))
      const nominal = Math.max(width || 0, height || 0, view.width || 0, view.height || 0, 24)
      if (largest < 64 || largest < nominal * 1.6) continue
      const kind = svg.getAttribute('class') || 'inline-svg'
      const parent = (svg.parentElement?.getAttribute('class') || svg.parentElement?.tagName || '').slice(0, 100)
      const heading = document.querySelector('main h1, h1')?.textContent?.trim() || ''
      const key = `${kind}|${parent}|${heading}`
      if (current.violations.some(item => item.key === key)) continue
      current.violations.push({ key, route: location.hash, kind, parent, heading, width: Math.round(bounds.width), height: Math.round(bounds.height) })
    }
  }
  window.svgLayout = {
    begin(label) { current = { label, frames: 0, icons: 0, artwork: 0, maxIcon: 0, violations: [] }; rounds.push(current) },
    latest() { return current },
    end() { scan(); current = undefined; return rounds },
  }
  function paint() { scan(); requestAnimationFrame(paint) }
  requestAnimationFrame(paint)
}

async function take(page, shots, label) {
  await page.screenshot({ path: path.join(shots, `svg-layout-${label}.png`) })
}

async function visit(page, entry, label, shots) {
  const [route, title] = entry
  await page.evaluate(({ route, label }) => { window.svgLayout.begin(label); location.hash = `/${route}` }, { route, label })
  if (title) await page.getByRole('heading', { name: title, exact: true, level: 1 }).waitFor()
  else await page.locator('.drawing-shell').waitFor()
  await delay(70)
  if (route === 'load-analysis' && label.startsWith('desktop')) await take(page, shots, 'load-pending-desktop')
  if (await page.evaluate(() => window.svgLayout.latest().violations.length)) await take(page, shots, label.replace(/[^a-z0-9-]+/gi, '-'))
  await delay(420)
  if (route === 'load-analysis' && label.startsWith('empty')) await take(page, shots, 'load-empty-mobile')
  return (await page.evaluate(() => window.svgLayout.end())).at(-1)
}

async function monitor(context, url, mode) {
  const origin = new URL(url).origin
  await context.route(asset, async route => {
    if (new URL(route.request().url()).origin === origin) await delay(95)
    await route.continue()
  })
  await context.route(`${origin}/api/**`, async route => {
    const request = route.request()
    const resource = new URL(request.url()).pathname
    if (request.method() !== 'GET' || resource === '/api/session') return route.continue()
    await delay(370)
    if (mode === 'error' && resource === '/api/history') return route.fulfill({ status: 503, json: { error: '测试历史接口暂不可用' } })
    if (mode !== 'empty' || !['/api/history', '/api/alarms', '/api/telemetry'].includes(resource)) return route.continue()
    const response = await route.fetch()
    const payload = await response.json()
    const key = { '/api/history': 'samples', '/api/alarms': 'events', '/api/telemetry': 'points' }[resource]
    await route.fulfill({ response, json: { ...payload, [key]: [] } })
  })
}

async function customerRounds(browser, url, shots, test) {
  const context = await browser.newContext({ viewport: test.viewport })
  try {
    await context.addInitScript(installProbe)
    await monitor(context, url, test.mode)
    const page = await context.newPage()
    page.setDefaultTimeout(6500)
    await page.goto(`${url}#/overview`)
    const overview = page.getByRole('heading', { name: '运行总览', exact: true, level: 1 })
    await overview.waitFor()
    if (test.viewport.width < 500) await page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
    const report = []
    for (const entry of test.routes) report.push(await visit(page, entry, `${test.label}-${entry[0]}`, shots))
    if (test.accounts) {
      const setup = await context.request.post(new URL('/api/session/setup', url).href, {
        headers: { Origin: new URL(url).origin },
        data: { username: 'svg.layout', name: '图标回归', password: 'Svg-Layout-Test-Only_01' },
      })
      assert.ok(setup.ok(), await setup.text())
      await page.goto(`${url}#/overview`)
      await page.reload()
      await overview.waitFor()
      for (const entry of accounts) report.push(await visit(page, entry, `${test.label}-${entry[0]}`, shots))
      await context.request.post(new URL('/api/session/logout', url).href, {
        headers: { Origin: new URL(url).origin, 'X-CSRF-Token': (await setup.json()).csrfToken }, data: {},
      })
      await page.goto(`${url}#/overview`)
      await page.reload()
      await page.getByRole('heading', { name: '登录汇能智能', exact: true, level: 1 }).waitFor()
      await page.evaluate(() => window.svgLayout.begin('desktop-login'))
      await delay(100)
      report.push((await page.evaluate(() => window.svgLayout.end())).at(-1))
    }
    return report
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
}

async function providerRounds(browser, shots) {
  const url = process.env.HUINENG_PROVIDER_URL || 'http://127.0.0.1:18732/'
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  try {
    await context.addInitScript(installProbe)
    await context.route('**/*', route => ['GET', 'HEAD'].includes(route.request().method()) ? route.continue() : route.abort())
    const page = await context.newPage()
    await page.goto(url)
    const report = []
    for (const route of providerPages) {
      if (!route.startsWith('#')) await page.goto(new URL(route, url).href)
      await page.evaluate(({ route }) => {
        window.svgLayout.begin(`provider-${route}`)
        if (route.startsWith('#')) location.hash = route
      }, { route })
      await delay(120)
      await page.getByRole('heading', { level: 1 }).first().waitFor()
      const result = (await page.evaluate(() => window.svgLayout.end())).at(-1)
      if (result.violations.length) await take(page, shots, `provider-${route.replace(/[^a-z0-9-]+/gi, '-')}`)
      report.push(result)
    }
    return report
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
}

export async function testSvgLayout(browser, url, shots) {
  await mkdir(shots, { recursive: true })
  const mobile = { width: 390, height: 844 }
  const emptyRoutes = customers.filter(([id]) => analytics.includes(id) || ['overview', 'twin', 'my-dashboard', 'alarms', 'points', 'devices', 'workorders'].includes(id))
  const group = [
    { label: 'mobile', viewport: mobile, routes: customers },
    { label: 'empty', mode: 'empty', viewport: mobile, routes: emptyRoutes },
    { label: 'error', mode: 'error', viewport: { width: 1366, height: 768 }, routes: emptyRoutes.filter(([id]) => analytics.includes(id)) },
  ]
  const [mobileChecks, emptyChecks, errorChecks, providerChecks] = await Promise.all([
    ...group.map(test => customerRounds(browser, url, shots, test)), providerRounds(browser, shots),
  ])
  const desktop = await customerRounds(browser, url, shots, { label: 'desktop', viewport: { width: 1366, height: 768 }, routes: customers, accounts: true })
  const checks = [...desktop, ...mobileChecks, ...emptyChecks, ...errorChecks, ...providerChecks]
  await writeFile(path.join(shots, 'svg-layout-report.json'), JSON.stringify(checks, null, 2))
  assert.ok(checks.every(check => check.frames >= 3), '所有路由检查都应采集多个渲染帧')
  assert.ok(desktop.some(check => check.artwork > 0), '应识别合法图表或组态图元')
  console.log(`Edge SVG 巡检 ${checks.length} 个页面状态、${checks.reduce((count, check) => count + check.frames, 0)} 帧。`)
  assert.deepEqual(checks.filter(check => check.violations.length).map(check => ({ label: check.label, anomalies: check.violations })), [], '发现尺寸异常的 UI SVG')
}
