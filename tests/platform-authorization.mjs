import assert from 'node:assert/strict'
import { command, openTemporarySite, rememberProviderRequests, verifyCookieBoundary } from './customer-tools.mjs'
import { chooseField } from './select-fields.mjs'

const customer = 'http://127.0.0.1:18731'
const provider = 'http://127.0.0.1:18732'
const bridge = `${provider}/authorization-bridge.html`
const pathname = route => `${customer}/#/${route}`
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true })
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const text = (scope, name) => scope.getByText(name, { exact: true })
const module = (scope, id) => scope.locator(`[data-authorization-module="${id}"]`)

async function save(page) {
  await button(page, '预览授权变更').click()
  const preview = page.getByRole('dialog', { name: '确认授权变更' })
  await preview.waitFor()
  await button(preview, '保存授权').click()
  await preview.waitFor({ state: 'hidden' })
}

async function verifyMessages(page) {
  await page.evaluate(provider => {
    const frame = document.querySelector('iframe[title="本机平台授权同步"]')
    const copy = JSON.parse(localStorage.getItem('huineng.demo.platform-authorization.v1')).snapshot
    const forged = { ...copy, revision: Number.MAX_SAFE_INTEGER, authorization: { ...copy.authorization, status: 'suspended' } }
    for (const [origin, source, data] of [
      [provider, window, forged],
      ['http://localhost:18732', frame.contentWindow, forged],
      [provider, frame.contentWindow, { ...forged, customerId: 'HN-2401' }],
      [provider, frame.contentWindow, { ...forged, revision: copy.revision - 1 }],
    ]) window.dispatchEvent(new MessageEvent('message', { origin, source, data }))
  }, provider)
  assert.equal(await text(page, '已暂停').count(), 0)
  await text(module(page, 'power-quality'), '本站可用').waitFor()
}

export async function testPlatformAuthorization(browser, url, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' })
  const independent = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  const errors = []
  const providerRequests = []
  const customerRequests = []
  try {
    await openTemporarySite(context, url)
    await context.route(`${provider}/**`, async route => route.fulfill({ response: await route.fetch() }))
    const authorization = await context.newPage()
    const feature = await context.newPage()
    const owner = await context.newPage()
    for (const page of [authorization, feature, owner]) {
      page.setDefaultTimeout(12_000)
      page.on('pageerror', problem => errors.push(problem.message))
    }
    rememberProviderRequests(authorization, providerRequests)
    feature.on('request', request => customerRequests.push([request.method(), new URL(request.url()).pathname]))
    await authorization.goto(pathname('platform-authorization'))
    await heading(authorization, '平台授权').waitFor()
    await text(authorization, '已连接服务方').waitFor()
    await text(module(authorization, 'analytics'), '本站可用').waitFor()
    await verifyMessages(authorization)
    await screenshot(authorization, 'platform-authorization-desktop.png')

    await feature.goto(pathname('power-quality'))
    await heading(feature, '电能质量').waitFor()
    await owner.goto(`${provider}/#/authorization?customer=LOCAL-PARK`)
    await heading(owner, '平台授权').waitFor()
    const form = owner.locator('#authorization-form')
    await form.locator('[name="module"][value="analytics"]').uncheck()
    await form.locator('[name="module"][value="power-quality"]').uncheck()
    await form.locator('[name="siteQuota"]').fill('4')
    await form.locator('[name="userQuota"]').fill('6')
    await save(owner)
    await heading(feature, '电能质量暂不可用').waitFor()
    assert.equal(new URL(feature.url()).hash, '#/power-quality')
    await text(module(authorization, 'analytics'), '未开通').waitFor()
    await text(authorization, '2 / 4').waitFor()
    await text(authorization, '2 / 6').waitFor()
    for (const route of ['history', 'solar-analysis', 'storage-analysis', 'microgrid-analysis', 'data-query', 'carbon-analysis', 'load-analysis?tab=demand']) {
      await feature.goto(pathname(route))
      await heading(feature, '数据分析暂不可用').waitFor()
    }
    assert.ok(!customerRequests.some(([, route]) => route === '/api/history'))
    await screenshot(feature, 'platform-authorization-restricted.png')

    await feature.goto(pathname('accounts'))
    await heading(feature, '账号管理').waitFor()
    const viewer = feature.locator('[data-customer-account="demo.viewer"]')
    await button(viewer, '查看权限').click()
    const permissions = feature.getByRole('dialog', { name: '查看生效权限' })
    const analysis = permissions.locator('li').filter({ hasText: '查看历史和用能分析' })
    await text(analysis, '平台暂不可用').waitFor()
    await button(permissions, '关闭').click()
    await button(viewer, '停用').click()
    await button(feature.getByRole('dialog'), '确认停用').click()
    await text(authorization, '1 / 6').waitFor()
    assert.ok(!customerRequests.some(([method, route]) => method !== 'GET' && route.startsWith('/api/accounts')))

    await chooseField(form, '服务状态', 'suspended')
    await save(owner)
    await text(authorization, '已暂停').waitFor()
    for (const [route, title] of [['overview', '运行总览'], ['alarms', '告警中心']]) {
      await feature.goto(pathname(route))
      await heading(feature, title).waitFor()
    }
    await feature.goto(pathname('editor'))
    await feature.locator('.drawing-shell').waitFor()
    await chooseField(form, '服务状态', 'active')
    await form.locator('[name="startsAt"]').fill('2000-01-01')
    await form.locator('[name="until"]').fill('2000-01-02')
    await save(owner)
    await text(authorization, '已到期').waitFor()
    await feature.locator('.drawing-shell').waitFor()

    await authorization.route(bridge, route => route.abort())
    await authorization.reload()
    await text(authorization, '服务方连接中断').waitFor()
    await text(authorization, '已到期').waitFor()
    await authorization.goto(pathname('power-quality'))
    await heading(authorization, '电能质量暂不可用').waitFor()
    await authorization.unroute(bridge)
    await authorization.goto(pathname('platform-authorization'))
    await button(authorization, '重新同步').click()
    await text(authorization, '已连接服务方').waitFor()

    await openTemporarySite(independent, url)
    await independent.route(bridge, route => route.abort())
    const standalone = await independent.newPage()
    await standalone.goto(pathname('platform-authorization'))
    await text(standalone, '暂未取得服务方授权，本站按独立模式运行。').waitFor()
    assert.equal(await standalone.evaluate(() => document.documentElement.scrollWidth), 390)
    await standalone.goto(pathname('power-quality'))
    await heading(standalone, '电能质量').waitFor()

    await command(context, url, '/api/session/setup', { username: 'authz.qa', name: '授权验证管理员', password: 'Authorization-QA_92!' })
    await authorization.goto(pathname('platform-authorization'))
    await authorization.reload()
    await text(authorization, '单站独立运行').waitFor()
    assert.equal(await authorization.locator('iframe[title="本机平台授权同步"]').count(), 0)
    await authorization.goto(pathname('power-quality'))
    await heading(authorization, '电能质量').waitFor()
    await verifyCookieBoundary(providerRequests)
    assert.deepEqual(errors, [])
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await independent.unrouteAll({ behavior: 'wait' })
    await context.close()
    await independent.close()
  }
}
