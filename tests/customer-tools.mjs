import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chooseField, selectField } from './select-fields.mjs'

const localOrigin = 'http://127.0.0.1:18731'
const providerOrigin = 'http://127.0.0.1:18732'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const admin = { username: 'tools.admin', name: '工具回归管理员', password: 'Tool-Admin-Verify-271' }
const viewer = { username: 'tools.viewer', name: '工具查看员', password: 'Tool-Viewer-First-271' }

export async function openTemporarySite(context, url) {
  const backendOrigin = new URL(url).origin
  const dist = process.env.HUINENG_TEST_DIST ? path.resolve(process.env.HUINENG_TEST_DIST) : fileURLToPath(new URL('../dist/', import.meta.url))
  await context.route(`${localOrigin}/**`, async route => {
    const request = route.request()
    const address = new URL(request.url())
    if (request.method() === 'GET' && !address.pathname.startsWith('/api/')) {
      const target = path.resolve(dist, address.pathname === '/' ? 'index.html' : '.' + address.pathname)
      const relative = path.relative(dist, target)
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative) && await stat(target).then(info => info.isFile(), () => false)) {
        return route.fulfill({ path: target })
      }
    }
    const headers = await request.allHeaders()
    delete headers.host
    if (headers.origin === localOrigin) headers.origin = backendOrigin
    const response = await route.fetch({ url: `${backendOrigin}${address.pathname}${address.search}`, headers })
    await route.fulfill({ response })
  })
}

export async function command(context, url, path, data, session) {
  const response = await context.request.post(new URL(path, url).href, {
    data, headers: { Origin: new URL(url).origin, ...(session && { 'X-CSRF-Token': session.csrfToken }) },
  })
  assert.ok(response.ok(), await response.text())
  return response.json()
}

async function sendProviderUpdate(page, trigger, confirm, message) {
  await button(page, trigger).click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  if (trigger === '分派') await chooseField(dialog, '处理人', { index: 0 })
  if (message) await dialog.locator('textarea[name="message"]').fill(message)
  await button(dialog, confirm).click()
  await dialog.waitFor({ state: 'hidden' })
}

async function panel(page) {
  const element = page.locator('iframe[title="汇能服务工单"]')
  await element.waitFor({ state: 'visible' })
  return page.frameLocator('iframe[title="汇能服务工单"]')
}

export function rememberProviderRequests(page, collection) {
  page.on('request', request => {
    if (new URL(request.url()).origin === providerOrigin) collection.push(request.allHeaders().then(headers => ({ url: request.url(), headers })))
  })
}

export async function verifyCookieBoundary(requests) {
  for (const { url, headers } of await Promise.all(requests)) {
    assert.equal(headers.cookie, undefined, `演示服务资源收到登录凭据 ${url}`)
    assert.ok(!headers.referer?.startsWith(localOrigin), `演示服务资源收到宿主页面地址 ${url}`)
  }
}

export async function testServiceTickets(browser, url, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  await openTemporarySite(context, url)
  await context.route(`${providerOrigin}/**`, async route => {
    const response = await route.fetch()
    await route.fulfill({ response })
  })
  const customer = await context.newPage()
  const provider = await context.newPage()
  const requests = []
  const errors = []
  for (const page of [customer, provider]) {
    page.setDefaultTimeout(8500)
    page.on('pageerror', error => errors.push(error.message))
  }
  rememberProviderRequests(customer, requests)
  try {
    await customer.goto(`${localOrigin}/#/workorders?status=pending&q=回归条件`)
    const start = customer.getByRole('link', { name: '向汇能提单', exact: true })
    await start.waitFor()
    const ticketRequests = async () => (await Promise.all(requests)).filter(request => new URL(request.url).pathname === '/tickets.html')
    assert.equal((await ticketRequests()).length, 0, '首次工单页不加载服务台')
    assert.equal(await customer.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'),
      `frame-src ${providerOrigin}/tickets.html ${providerOrigin}/inventory-bridge.html ${providerOrigin}/authorization-bridge.html`)
    await start.click()
    const frame = await panel(customer)
    const host = customer.locator('iframe[title="汇能服务工单"]')
    assert.equal(await host.getAttribute('sandbox'), 'allow-forms allow-same-origin allow-scripts')
    assert.match(await host.getAttribute('src'), /customer=LOCAL-PARK.*new=1/)
    assert.ok(!(await host.getAttribute('src')).includes('回归条件'))
    const title = '回归演示：配电站问题咨询'
    await frame.getByLabel('标题', { exact: true }).fill(title)
    await chooseField(frame, '对应站点', 'LOCAL-PARK-01')
    await chooseField(frame, '问题分类', 'other')
    await chooseField(frame, '紧急程度', '1')
    await frame.locator('textarea[name="description"]').fill('本机演示内容：需要协助核对站点采集状态。')
    await screenshot(customer, 'support-ticket-entry.png')
    await button(frame, '提交工单').click()
    await frame.getByRole('heading', { name: title, exact: true }).waitFor()
    assert.equal((await ticketRequests())[0].headers.cookie, undefined)

    await provider.goto(`${providerOrigin}/#/tickets`)
    const row = provider.locator('[data-ticket-id]').filter({ hasText: title })
    await row.waitFor()
    await row.getByRole('link', { name: title, exact: true }).click()
    await sendProviderUpdate(provider, '接单', '确认接单')
    await sendProviderUpdate(provider, '分派', '分派工单')
    await sendProviderUpdate(provider, '回复', '发送处理回复', '已收到，将核对演示站的运行记录。')
    await frame.getByText('已收到，将核对演示站的运行记录。', { exact: true }).waitFor()
    await sendProviderUpdate(provider, '提交解决方案', '交给客户确认', '演示站已核对，采集流水恢复正常。')
    await frame.getByText('演示站已核对，采集流水恢复正常。', { exact: true }).waitFor()
    await button(frame, '确认解决').click()
    await button(frame, '确认关闭工单').click()
    await frame.locator('.ticket-detail-panel').getByText('已关闭', { exact: true }).first().waitFor()
    await provider.locator('[data-ticket-detail]').getByText('已关闭', { exact: true }).first().waitFor()

    const height = await host.evaluate(element => element.style.height)
    await customer.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
      origin: 'http://127.0.0.1:18732', source: window, data: { type: 'huineng:customer-ticket-height', height: 1777 },
    })))
    assert.equal(await host.evaluate(element => element.style.height), height)
    await customer.evaluate(() => window.huinengAppearance.write({ mode: 'light' }))
    await frame.locator('html[data-ticket-theme="light"]').waitFor()
    await customer.setViewportSize({ width: 390, height: 844 })
    assert.equal(await customer.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(customer, 'support-ticket-mobile.png')

    await customer.getByRole('link', { name: '内部工单', exact: true }).click()
    assert.equal(await customer.getByRole('searchbox', { name: '搜索工单' }).inputValue(), '回归条件')
    assert.equal(await selectField(customer, '状态筛选').inputValue(), 'pending')
    assert.equal(await host.count(), 0)
    const unavailable = `${providerOrigin}/tickets.html?*`
    await customer.route(unavailable, route => route.abort())
    await customer.getByRole('link', { name: '汇能服务工单', exact: true }).click()
    await customer.getByText('暂时无法打开本机汇能服务台，请重试。').waitFor()
    await customer.unroute(unavailable)
    await button(customer, '重试').click()
    await (await panel(customer)).getByText(title).waitFor()

    const setup = await command(context, url, '/api/session/setup', admin)
    const scoped = (await context.cookies(`${localOrigin}/api/session`)).find(cookie => cookie.name === 'huineng_session_api')
    assert.equal(scoped.path, '/api')
    await context.clearCookies({ name: 'huineng_session_api' })
    await context.addCookies([{ ...scoped, name: 'huineng_session', path: '/' }])
    await customer.reload()
    await (await panel(customer)).getByText(title).waitFor()
    assert.equal((await context.cookies()).some(cookie => cookie.name === 'huineng_session'), false)
    assert.equal((await context.cookies()).find(cookie => cookie.name === 'huineng_session_api').path, '/api')
    await verifyCookieBoundary(requests)

    await command(context, url, '/api/accounts', { ...viewer, groupId: 'viewer', grants: [], denials: [] }, setup)
    await button(customer, '退出').click()
    await customer.getByRole('heading', { name: '登录汇能智能' }).waitFor()
    assert.equal((await context.cookies()).some(cookie => cookie.name.startsWith('huineng_session')), false)
    const signedIn = await command(context, url, '/api/session/login', viewer)
    await command(context, url, '/api/session/password', { currentPassword: viewer.password, newPassword: 'Tool-Viewer-Changed-271' }, signedIn)
    await customer.goto(`${localOrigin}/#/workorders?tab=service&serviceNew=1`)
    await customer.reload()
    const reader = await panel(customer)
    assert.match(await host.getAttribute('src'), /readonly=1/)
    assert.ok(!(await host.getAttribute('src')).includes('new=1'))
    assert.equal(await reader.getByRole('button', { name: '新建服务工单' }).count(), 0)
    await reader.getByText(title).click()
    assert.equal(await reader.getByRole('button', { name: '补充说明' }).count(), 0)
    await customer.getByRole('link', { name: '内部工单', exact: true }).click()
    assert.equal(await start.count(), 0)
    assert.deepEqual(errors, [])
  } finally {
    await customer.unrouteAll({ behavior: 'wait' })
    await provider.unrouteAll({ behavior: 'wait' })
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
}

export async function testMyDashboard(browser, url, { navigate, screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  await openTemporarySite(context, url)
  const page = await context.newPage()
  page.setDefaultTimeout(8500)
  try {
    await page.goto(`${localOrigin}/#/overview`)
    await page.getByRole('heading', { name: '运行总览', exact: true }).waitFor()
    await navigate(page, '我的看板', '实时监测')
    const points = page.locator('[data-board-point]')
    await button(page, '常用测点').click()
    await points.locator('.board-quality[data-quality="good"]').first().waitFor()
    assert.equal(await points.count(), 6)
    await button(page, '新建看板').click()
    await page.getByLabel('看板名称').fill('本机演示配置')
    await button(page, '创建看板').click()
    await page.getByLabel('搜索测点').fill('out1.s')
    await chooseField(page, '选择测点', 'out1.s')
    await button(page, '添加测点').click()
    await page.getByLabel('搜索测点').fill('in1.p')
    await chooseField(page, '选择测点', 'in1.p')
    await button(page, '添加测点').click()
    await button(page, '上移 in1.p').click()
    assert.deepEqual(await points.evaluateAll(items => items.map(item => item.dataset.boardPoint)), ['in1.p', 'out1.s'])
    await button(page, '移除 out1.s').click()
    await button(page, '重命名').click()
    await page.getByLabel('看板名称').fill('园区进线值班')
    await button(page, '保存名称').click()
    await page.reload()
    await points.first().waitFor()
    assert.equal(await button(page, '园区进线值班').getAttribute('aria-pressed'), 'true')
    assert.deepEqual(await points.evaluateAll(items => items.map(item => item.dataset.boardPoint)), ['in1.p'])
    assert.equal(await points.getByRole('link').count(), 0, '看板组件直接展示数据')
    await page.waitForFunction(() => Number(document.querySelector('[data-board-point] .board-trend')?.dataset.trendCount) >= 2)

    const scenario = await context.request.post(new URL('/api/scenario', url).href, {
      headers: { 'X-Role': 'editor' }, data: { scenario: 'offline' },
    })
    assert.equal(scenario.status(), 200)
    await points.first().getByText('离线', { exact: true }).waitFor()
    assert.equal(await points.first().locator('.board-reading').textContent(), '—')
    await context.request.post(new URL('/api/scenario', url).href, { headers: { 'X-Role': 'editor' }, data: { scenario: 'normal' } })
    await points.first().getByText('正常', { exact: true }).waitFor()
    assert.ok((await points.first().locator('.board-trend path').getAttribute('d')).split('M').length >= 3, '离线期间应保留折线间断')
    const restored = page.locator('[data-notice-kind="communication-restored"] [data-notice-close]').first()
    await restored.click()
    await restored.waitFor({ state: 'hidden' })
    await button(page, '常用测点').click()
    const columns = () => page.locator('.board-grid').evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length)
    assert.equal(await columns(), 3)
    await screenshot(page, 'my-dashboard-desktop.png')
    await page.setViewportSize({ width: 2136, height: 1033 })
    assert.equal(await columns(), 6)
    await screenshot(page, 'my-dashboard-wide.png')
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await columns(), 1)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(page, 'my-dashboard-mobile.png')

    const setup = await command(context, url, '/api/session/setup', admin)
    await page.reload()
    await points.first().waitFor()
    assert.equal(await button(page, '园区进线值班').count(), 0, '管理员看板与演示档案隔离')
    await button(page, '新建看板').click()
    await page.getByLabel('看板名称').fill('仅管理员值班看板')
    await button(page, '创建看板').click()
    await button(page, '保存布局').click()
    await button(page, '编辑看板').waitFor()
    await page.reload()
    await button(page, '仅管理员值班看板').waitFor()
    await command(context, url, '/api/accounts', { ...viewer, groupId: 'viewer', grants: [], denials: ['devices.view', 'analysis.view'] }, setup)
    await button(page, '退出').click()
    const signedIn = await command(context, url, '/api/session/login', viewer)
    await command(context, url, '/api/session/password', { currentPassword: viewer.password, newPassword: 'Tool-Viewer-Changed-271' }, signedIn)
    await page.goto(`${localOrigin}/#/my-dashboard`)
    await page.reload()
    await points.first().waitFor()
    assert.equal(await button(page, '仅管理员值班看板').count(), 0)
    await button(page, '展开导航').click()
    const nav = page.getByRole('navigation', { name: '业务导航' })
    assert.equal(await nav.getByRole('link', { name: '三维看板', exact: true }).count(), 1)
    assert.equal(await nav.getByRole('link', { name: '我的看板', exact: true }).count(), 1)
    assert.equal(await nav.getByRole('link', { name: '历史趋势', exact: true }).count(), 0)
    assert.equal(await nav.getByRole('link', { name: '负荷分析', exact: true }).count(), 0)
    assert.equal(await nav.getByRole('link', { name: '设备分组', exact: true }).count(), 0)
  } finally {
    await context.close()
  }
}

export async function testDashboardWidgets(browser, url, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(8000)
  try {
    await context.addInitScript(() => {
      const dashboards = 'huineng.my-dashboards.v1.demo'
      const groups = 'huineng.device-groups.v1.park-example:demo'
      if (!localStorage.getItem(dashboards)) localStorage.setItem(dashboards, JSON.stringify({ selected: 'older', boards: [
        { id: 'older', name: '原值班板', points: ['in1.p', 'out2.i'] },
      ] }))
      if (!localStorage.getItem(groups)) localStorage.setItem(groups, JSON.stringify({ revision: 1, groups: [
        { id: 'outgoing', name: '照明分组', kind: 'area', members: ['out2'] },
      ] }))
    })
    await page.goto(new URL('/#/my-dashboard', url).href)
    const widgets = page.locator('[data-board-point]')
    await widgets.first().waitFor()
    assert.deepEqual(await widgets.evaluateAll(items => items.map(item => item.dataset.boardPoint)), ['in1.p', 'out2.i'])
    await button(page, '添加值班模板').click()
    const history = page.locator('[data-widget="history"]')
    const gauge = page.locator('[data-widget="gauge"]')
    const ranking = page.locator('[data-widget="ranking"]')
    await history.locator('svg .trace').first().waitFor()
    await gauge.locator('.widget-gauge-track i').waitFor()
    assert.equal(await ranking.locator('li').count(), 4)
    assert.equal(await button(page, '原值班板').count(), 1)
    assert.deepEqual(await widgets.evaluateAll(items => [...new Set(items.map(item => item.dataset.widget))]), ['value', 'gauge', 'history', 'ranking'])
    await page.waitForFunction(() => Number(document.querySelector('.board-trend')?.dataset.trendCount) >= 2)
    await screenshot(page, 'my-dashboard-widgets-1366.png')
    await page.evaluate(() => window.huinengAppearance.write({ mode: 'light' }))
    await page.locator('html[data-theme="light"]').waitFor()
    await screenshot(page, 'my-dashboard-widgets-light-1366.png')
    await page.evaluate(() => window.huinengAppearance.write({ mode: 'dark' }))

    await button(page, '编辑看板').click()
    await button(gauge, '编辑组件 主进线电流').click()
    const editor = page.getByRole('dialog', { name: '编辑看板组件' })
    await editor.getByLabel('组件标题').fill('主进线电流量程')
    await chooseField(editor, '组件宽度', 'full')
    await editor.getByLabel('量程上限').fill('0')
    await button(editor, '保存组件').click()
    await editor.getByRole('alert').waitFor()
    await editor.getByLabel('量程上限').fill('300')
    await button(editor, '保存组件').click()
    await gauge.getByRole('heading', { name: '主进线电流量程' }).waitFor()
    assert.equal(await gauge.getAttribute('data-width'), 'full')
    await button(gauge, '上移 主进线电流量程').click()
    assert.equal(await widgets.first().getAttribute('data-widget'), 'gauge')
    await page.reload()
    await gauge.getByRole('heading', { name: '主进线电流量程' }).waitFor()
    assert.equal(await widgets.first().getAttribute('data-widget'), 'gauge')
    assert.equal(await gauge.getAttribute('data-width'), 'full')
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(page, 'my-dashboard-widgets-390.png')

    await page.goto(new URL('/#/device-groups?group=outgoing', url).href)
    const choosePoints = page.getByRole('link', { name: '看板选点', exact: true })
    await choosePoints.first().click()
    await page.getByRole('heading', { name: '我的看板', exact: true }).waitFor()
    assert.equal(await selectField(page, '设备分组').inputValue(), 'outgoing')
    const available = await selectField(page, '选择测点').locator('option').evaluateAll(options => options.map(option => option.value).filter(Boolean))
    assert.ok(available.length && available.every(id => id.startsWith('out2.')))
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
