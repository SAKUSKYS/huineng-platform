import assert from 'node:assert/strict'
import { command, openTemporarySite } from './customer-tools.mjs'

const customer = 'http://127.0.0.1:18731/#/'
const station = '@current-station'
const heading = (page, name, level = 1) => page.getByRole('heading', { name, level, exact: true })
const link = (scope, name) => scope.getByRole('link', { name, exact: true })
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const auditPath = '/api/audit'
const administrator = { username: 'scope.admin', name: '范围回归管理员', password: 'Scope-Admin_92!' }
const operator = { username: 'scope.reader', name: '站点值班员', password: 'Scope-Read_271!', groupId: 'viewer', grants: ['notifications.manage'], denials: [] }
const replacement = 'Scope-Read_After1!'

async function previewSites(page, screenshot) {
  await page.goto(customer + 'accounts')
  const account = page.locator('[data-customer-account="demo.viewer"]')
  await button(account, '查看权限').click()
  await link(page.getByRole('dialog'), '预览站点范围').click()
  await heading(page, '站点总览').waitFor()
  await page.getByText('示例 · 值班查看', { exact: true }).waitFor()
  await page.getByText('主平台档案已同步', { exact: true }).waitFor()
  const onlyAllowed = page.locator('[data-inventory-site="LOCAL-PARK-01"]')
  await onlyAllowed.waitFor()
  assert.equal(await button(page, '西区配电站').count(), 0)
  const entrance = page.locator('[data-site-device="LOCAL-PARK-DEV-IN1"]')
  await button(entrance, '主进线测控装置').click()
  await heading(page, '主进线测控装置', 2).waitFor()
  assert.equal(await link(page, '查看设备详情').count(), 0)
  const previewId = new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('demoAccount')
  const outsideScope = new URLSearchParams({ site: 'LOCAL-PARK-02', demoAccount: previewId })
  await page.goto(customer + 'sites?' + outsideScope)
  await heading(page, '暂无站点可显示', 2).waitFor()
  assert.equal(await page.locator('[data-inventory-site], [data-site-device]').count(), 0)
  await button(page, '园区示例站').click()
  await onlyAllowed.waitFor()
  await screenshot(page, 'organization-demo-station-scope.png')
  await link(page, '退出预览').click()
  await heading(page, '账号管理').waitFor()
  await page.goto(customer + 'sites')
  await button(page, '西区配电站').waitFor()
}

async function apiPut(context, url, path, data, session) {
  const response = await context.request.put(new URL(path, url).href, {
    data, headers: { Origin: new URL(url).origin, 'X-CSRF-Token': session.csrfToken },
  })
  assert.ok(response.ok(), await response.text())
  return response.json()
}

export async function testSiteScope(browser, url, { screenshot }) {
  const viewport = { width: 1366, height: 768 }
  const adminContext = await browser.newContext({ viewport, reducedMotion: 'reduce' })
  const viewerContext = await browser.newContext({ viewport, reducedMotion: 'reduce' })
  const errors = []
  try {
    await openTemporarySite(adminContext, url)
    await openTemporarySite(viewerContext, url)
    await adminContext.route('http://127.0.0.1:18732/**', async route => route.fulfill({ response: await route.fetch() }))
    const admin = await adminContext.newPage()
    const viewer = await viewerContext.newPage()
    for (const page of [admin, viewer]) {
      page.setDefaultTimeout(14_000)
      page.on('pageerror', error => errors.push(error.message))
    }
    await previewSites(admin, screenshot)

    const managerSession = await command(adminContext, url, '/api/session/setup', administrator)
    const department = await command(adminContext, url, '/api/departments', { name: '回归配电部', parentId: null }, managerSession)
    const position = await command(adminContext, url, '/api/positions', { name: '回归站点值班岗', departmentId: department.id }, managerSession)
    const person = await command(adminContext, url, '/api/accounts', { ...operator,
      departmentId: department.id, positionId: position.id, siteScope: [station] }, managerSession)
    const firstLogin = await command(viewerContext, url, '/api/session/login', operator)
    const viewerSession = await command(viewerContext, url, '/api/session/password', { currentPassword: operator.password, newPassword: replacement }, firstLogin)
    assert.deepEqual(viewerSession.user.siteScope, [station])
    assert.equal(viewerSession.user.departmentId, department.id)
    assert.equal(viewerSession.user.positionId, position.id)

    await viewer.goto(customer + 'sites?' + new URLSearchParams({ site: station, device: '@in1' }))
    await heading(viewer, '当前采集站', 2).waitFor()
    await link(viewer, '查看设备详情').waitFor()
    await viewer.locator('[data-site-device="@in1"] .inventory-readings').waitFor()
    await screenshot(viewer, 'organization-authorized-station.png')
    const foreign = await viewerContext.request.get(new URL('/api/telemetry?siteId=LOCAL-PARK-02', url).href)
    assert.equal(foreign.status(), 404)
    const mapProxy = '/api/_AMapService/unknown'
    const mapStatus = await viewer.evaluate(async endpoint => (await fetch(endpoint)).status, mapProxy)
    assert.ok([404, 503].includes(mapStatus), `浏览器应把当前会话发给地图代理，状态 ${mapStatus}`)

    const loss = viewer.waitForResponse(response => new URL(response.url()).pathname === '/api/telemetry' && response.status() === 403)
    const edited = await apiPut(adminContext, url, '/api/accounts', { ...person, siteScope: [] }, managerSession)
    assert.deepEqual(edited.siteScope, [])
    assert.equal((await (await loss).json()).code, 'site_scope_denied')
    await heading(viewer, '暂无站点可显示', 2).waitFor()
    assert.equal(await viewer.locator('.inventory-readings, [data-site-device]').count(), 0)
    await viewer.reload()
    await heading(viewer, '暂无站点可显示', 2).waitFor()
    assert.equal(await link(viewer, '查看设备详情').count(), 0)
    await screenshot(viewer, 'organization-revoked-station.png')

    for (const [route, expectedTitle] of [['devices', '当前账号没有可访问的站点'], ['device?device=in1', '当前账号没有可访问的站点'],
      ['asset-management?tab=map', '当前账号没有可访问的站点'],
      ...['twin', 'solar-monitoring', 'solar-analysis', 'storage', 'storage-analysis', 'microgrid', 'microgrid-analysis', 'data-query',
        'carbon-analysis', 'load-analysis?tab=demand', 'device-topology', 'spare-parts', 'defects', 'shift-handover', 'workload']
        .map(route => [route, '当前账号没有可访问的站点']),
      ['history?point=in1.p', '当前账号没有可访问的站点'], ['power-quality?mode=site', '当前账号没有可访问的站点'],
      ['organization', '没有此页面的访问权限'], ['audit-records', '没有此页面的访问权限']]) {
      await viewer.goto(customer + route)
      await heading(viewer, expectedTitle).waitFor()
    }
    await viewer.goto(customer + 'power-quality')
    await viewer.locator('[data-pq-mode="replay"]').waitFor()
    for (const endpoint of ['/api/telemetry', '/api/live', '/api/example', '/api/history?point=in1.p&hours=1', '/api/alarms', '/api/assets',
      '/api/site-weather?siteId=' + station, '/api/site-solar?siteId=' + station, '/api/map-config', mapProxy]) {
      const forbidden = await viewerContext.request.get(new URL(endpoint, url).href)
      assert.equal(forbidden.status(), 403, endpoint)
      assert.equal((await forbidden.json()).code, 'site_scope_denied', endpoint)
    }
    const adminOnly = await viewerContext.request.get(new URL(auditPath, url).href)
    assert.equal(adminOnly.status(), 403)

    await viewer.goto(customer + 'account')
    await heading(viewer, '个人账号').waitFor()
    await viewer.getByLabel('当前密码').fill(replacement)
    await viewer.getByLabel('新密码', { exact: true }).fill('Scope-Read_After2!')
    await viewer.getByLabel('确认密码').fill('Scope-Read_After2!')
    const passwordChange = viewer.waitForResponse(response => new URL(response.url()).pathname === '/api/session/password' && response.ok())
    await button(viewer, '保存新密码').click()
    await passwordChange
    assert.deepEqual((await (await viewerContext.request.get(new URL('/api/session', url).href)).json()).user.siteScope, [])

    await admin.goto(customer + 'organization')
    await heading(admin, '账号管理').waitFor()
    await admin.getByText(department.name, { exact: true }).first().waitFor()
    await screenshot(admin, 'organization-workspace.png')
    await admin.goto(customer + 'audit-records')
    await heading(admin, '审计日志').waitFor()
    const auditResponse = await adminContext.request.get(new URL(`${auditPath}?q=scope.reader`, url).href)
    assert.ok(auditResponse.ok(), await auditResponse.text())
    const audit = (await auditResponse.json()).events
    assert.ok(audit.some(event => event.action === 'account.update' && event.detail.includes('无站点权限')))
    assert.ok(audit.some(event => event.type === 'login' && event.action === 'login'))
    assert.ok(!JSON.stringify(audit).includes(operator.password))
    assert.deepEqual(errors, [])
  } finally {
    await adminContext.unrouteAll({ behavior: 'wait' })
    await viewerContext.unrouteAll({ behavior: 'wait' })
    await adminContext.close()
    await viewerContext.close()
  }
}
