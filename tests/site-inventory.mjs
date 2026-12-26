import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { command, openTemporarySite, rememberProviderRequests, verifyCookieBoundary } from './customer-tools.mjs'
import { chooseField } from './select-fields.mjs'

const customerOrigin = 'http://127.0.0.1:18731'
const providerOrigin = 'http://127.0.0.1:18732'
const bridgePath = `${providerOrigin}/inventory-bridge.html`
const bridgeTitle = '本机演示站点同步'
const heading = (page, name) => page.getByRole('heading', { name, exact: true })
const button = (page, name) => page.getByRole('button', { name, exact: true })
const link = (page, name) => page.getByRole('link', { name, exact: true })

async function addRecord(provider, kind, action, fields, configure) {
  await link(provider, action).click()
  const form = provider.locator(`[data-inventory-form="${kind}"]`)
  await form.waitFor()
  for (const [label, value] of Object.entries(fields)) await form.getByLabel(label, { exact: true }).fill(value)
  if (configure) await configure(form)
  await button(form, action).click()
  try {
    await form.waitFor({ state: 'hidden' })
  } catch (error) {
    const details = await form.evaluate(element => ({ invalid: Array.from(element.querySelectorAll(':invalid'), field => field.name),
      message: element.querySelector('[role="alert"]')?.textContent }))
    throw new Error(`${action}未完成 ${JSON.stringify(details)}`, { cause: error })
  }
}

async function verifyMessageBoundary(page) {
  const original = await page.locator('[data-inventory-site]').getAttribute('data-inventory-site')
  await page.evaluate(({ providerOrigin, bridgeTitle }) => {
    const candidate = { type: 'huineng:inventory-snapshot', version: 1, customerId: 'LOCAL-PARK', revision: Number.MAX_SAFE_INTEGER,
      catalogVersion: 1, projects: [{ id: 'foreign', name: '不应显示的项目' }], sites: [
        { id: 'foreign-site', name: '不应显示的站点', projectId: 'foreign', areas: [], devices: [] },
      ] }
    const frame = document.querySelector(`iframe[title="${bridgeTitle}"]`)
    for (const [origin, source, data] of [
      [providerOrigin, window, candidate],
      ['http://localhost:18732', frame.contentWindow, candidate],
      [providerOrigin, frame.contentWindow, { ...candidate, customerId: 'HN-2401' }],
    ]) window.dispatchEvent(new MessageEvent('message', { origin, source, data }))
  }, { providerOrigin, bridgeTitle })
  assert.equal(await page.getByText('不应显示的项目', { exact: true }).count(), 0)
  assert.equal(await page.getByText('不应显示的站点', { exact: true }).count(), 0)
  assert.equal(await page.locator('[data-inventory-site]').getAttribute('data-inventory-site'), original)
}

export async function testSiteInventory(browser, url, { screenshot }) {
  const catalogue = JSON.parse(await readFile(new URL('../provider/site/yq-catalog.json', import.meta.url), 'utf8'))
  const model = catalogue.models.find(model => model.id === 'YQK-9200B')
  assert.ok(model?.points.length)
  const point = model.points[0]
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  await openTemporarySite(context, url)
  const providerFiles = new URL('../provider/site/', import.meta.url)
  await context.route(`${providerOrigin}/**`, async route => {
    const path = new URL(route.request().url()).pathname.slice(1) || 'index.html'
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(path)) return route.abort()
    try { await route.fulfill({ path: fileURLToPath(new URL(path, providerFiles)) }) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      await route.fulfill({ status: 404, body: '' })
    }
  })
  const client = await context.newPage()
  const provider = await context.newPage()
  const requests = []
  const errors = []
  for (const page of [client, provider]) {
    page.setDefaultTimeout(12000)
    page.on('pageerror', error => errors.push(error.message))
  }
  rememberProviderRequests(client, requests)

  try {
    await client.goto(`${customerOrigin}/#/sites`)
    await heading(client, '站点总览').waitFor()
    await client.getByText('主平台档案已同步', { exact: true }).waitFor()
    const bridge = client.locator(`iframe[title="${bridgeTitle}"]`)
    assert.equal(await bridge.getAttribute('sandbox'), 'allow-scripts allow-same-origin')
    assert.equal(await bridge.getAttribute('src'), bridgePath)
    await verifyMessageBoundary(client)

    const active = client.locator('[data-inventory-site]')
    const mapped = client.locator('[data-site-device="LOCAL-PARK-DEV-IN1"]')
    await mapped.getByText('在线', { exact: true }).waitFor()
    assert.match(await mapped.locator('.inventory-readings').innerText(), /\bkW\b/)
    await button(mapped, '主进线测控装置').click()
    await heading(client, '主进线测控装置').waitFor()
    await link(client, '查看设备详情').click()
    await heading(client, '1号进线').waitFor()
    await link(client, '返回站点').click()
    await heading(client, '主进线测控装置').waitFor()
    await button(client, '关闭详情').click()
    await screenshot(client, 'sites-live-fixture-desktop.png')

    await button(client, '西区配电站').click()
    assert.equal(await active.getAttribute('data-inventory-site'), 'LOCAL-PARK-02')
    await client.locator('[data-site-device="LOCAL-PARK-DEV-02"]').getByText('待接入', { exact: true }).waitFor()
    assert.equal(await client.locator('.inventory-readings').count(), 0)
    assert.equal(await mapped.count(), 0)

    const project = '回归配电项目'
    const station = '回归变电站'
    const room = '回归低压配电房'
    const gateway = '回归逻辑网关'
    const device = '回归电能质量监测装置'
    const deviceCode = 'QA-YQ-01'
    await provider.goto(`${providerOrigin}/#/inventory?customer=LOCAL-PARK`)
    await addRecord(provider, 'project', '新增项目', { 项目名称: project })
    await addRecord(provider, 'site', '新增站点', { 站点名称: station }, form => chooseField(form, '归属项目', { label: project }))
    await addRecord(provider, 'area', '新增区域', { 区域名称: room })
    await addRecord(provider, 'device', '新增设备', { 设备名称: gateway }, async form => {
      await chooseField(form, '台账用途', 'gateway')
      await chooseField(form, '归属区域', { label: room })
      assert.equal(await form.locator('select[name="modelId"]').isDisabled(), true)
    })
    await addRecord(provider, 'device', '新增设备', { 设备名称: device, '设备编码（可选）': deviceCode },
      async form => {
        await chooseField(form, '归属区域', { label: room })
        await chooseField(form, '产品模型', model.id)
        await chooseField(form, '所属网关', { label: gateway })
      })
    const providerPoints = provider.getByRole('region', { name: '测点表格' })
    await provider.getByLabel('搜索实例测点', { exact: true }).fill(point.key)
    await providerPoints.getByRole('rowheader', { name: `${deviceCode}.${point.key}`, exact: true }).waitFor()

    await button(client, station).click()
    await heading(client, station).waitFor()
    await chooseField(client, '按项目筛选站点', { label: project })
    assert.ok(new URLSearchParams(new URL(client.url()).hash.split('?')[1]).has('project'))
    assert.equal(await button(client, '园区示例站').count(), 0)
    await heading(client, station).waitFor()
    await chooseField(client, '按项目筛选站点', { label: '全部项目' })
    await button(client, '园区示例站').waitFor()
    const gatewayRow = client.locator('[data-site-device]').filter({ hasText: gateway })
    await gatewayRow.getByText('未登记', { exact: true }).waitFor()
    assert.equal(await gatewayRow.locator('.inventory-readings').count(), 0)
    await client.getByRole('searchbox', { name: '搜索站内设备' }).fill(model.id)
    const row = client.locator('[data-site-device]').filter({ hasText: device })
    await row.getByText(room, { exact: true }).waitFor()
    await row.getByText('待接入', { exact: true }).waitFor()
    assert.equal(await row.locator('.inventory-readings').count(), 0)
    await button(row, device).click()
    await heading(client, device).waitFor()
    await client.getByRole('region', { name: device, exact: true }).getByText(gateway, { exact: true }).waitFor()
    assert.equal(await link(client, '查看设备详情').count(), 0)
    await link(client, '查看产品模型').click()
    await heading(client, '产品模型').waitFor()
    const modelPanel = client.locator(`[data-inventory-model="${model.id}"]`)
    await modelPanel.getByText(point.key, { exact: true }).waitFor()
    await client.getByRole('searchbox', { name: '搜索产品模型' }).fill(model.id)
    assert.equal(await client.locator('.inventory-model-choice').count(), 1)
    await button(client, '事件').click()
    if (model.events.length) await modelPanel.getByText(model.events[0], { exact: true }).first().waitFor()
    await button(client, '说明书章节').click()
    await modelPanel.getByText(model.sources[0].section, { exact: true }).first().waitFor()
    assert.equal(await modelPanel.getByText(model.sources[0].file, { exact: true }).count(), 1)
    await screenshot(client, 'product-models-desktop.png')

    await link(client, '返回站点').click()
    await heading(client, device).waitFor()
    await client.setViewportSize({ width: 390, height: 844 })
    await client.locator('.workbench:not(.has-sidebar)').waitFor()
    await client.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
    assert.equal(await client.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(client, 'sites-pending-mobile.png')

    await client.route(bridgePath, route => route.abort())
    await client.reload()
    await client.getByText('主平台档案暂不可用', { exact: true }).waitFor()
    await button(client, '园区示例站').click()
    assert.ok(await client.locator('.inventory-readings').count() > 0)
    await client.goto(`${customerOrigin}/#/product-models?model=${model.id}`)
    await modelPanel.getByText(point.key, { exact: true }).waitFor()
    await client.unroute(bridgePath)

    const admin = { username: 'inventory.admin', name: '库存回归管理员', password: 'Inventory-Permission_01!' }
    const session = await command(context, url, '/api/session/setup', admin)
    await client.goto(`${customerOrigin}/#/sites`)
    await client.reload()
    await heading(client, '当前采集站').waitFor()
    assert.equal(await bridge.count(), 0)
    assert.equal(await button(client, station).count(), 0)
    assert.equal(await button(client, '西区配电站').count(), 0)
    await verifyCookieBoundary(requests)

    const reader = { username: 'inventory.reader', name: '库存回归查看员', password: 'Inventory-ViewOnly_01!' }
    await command(context, url, '/api/accounts', { ...reader, groupId: 'viewer', grants: [], denials: ['devices.view'] }, session)
    await command(context, url, '/api/session/logout', {}, session)
    const signedIn = await command(context, url, '/api/session/login', reader)
    await command(context, url, '/api/session/password', { currentPassword: reader.password, newPassword: 'Inventory-ViewOnly_02!' }, signedIn)
    await client.reload()
    await heading(client, '没有此页面的访问权限').waitFor()
    assert.equal(await bridge.count(), 0)
    await client.goto(`${customerOrigin}/#/product-models`)
    await heading(client, '没有此页面的访问权限').waitFor()
    assert.equal(await client.locator('.inventory-page').count(), 0)
    assert.deepEqual(errors, [])
  } finally {
    await client.unrouteAll({ behavior: 'ignoreErrors' })
    await provider.unrouteAll({ behavior: 'ignoreErrors' })
    await context.unrouteAll({ behavior: 'ignoreErrors' })
    await context.close()
  }
}
