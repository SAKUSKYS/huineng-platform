// A fresh browser context shares only the provider's local demo store across these four tabs.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const providerOrigin = 'http://127.0.0.1:18732'
const sites = [
  ['LOCAL-PARK', 18731, 'LOCAL-PARK-01', 'enterprise-demo', '汇能智能'],
  ['HN-ROOM', 18741, 'ROOM-01', 'power-room', '1号配电房'],
  ['HN-PV', 18751, 'PV-01', 'solar-station', '东区屋顶光伏电站'],
  ['HN-ESS', 18761, 'ESS-01', 'storage-station', '园区储能电站'],
].map(([tenant, port, site, project, brand]) => ({
  tenant, site, project, brand, url: 'http://127.0.0.1:' + port + '/', subject: '隔离验收工单 ' + tenant,
}))
const form = 'iframe[title="汇能服务工单演示"]'
const analytics = '[data-authorization-module="analytics"] .authorization-module-grant'
const browser = await chromium.launch({ channel: 'msedge' })
try {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } })
  const errors = []
  ctx.setDefaultTimeout(10000)
  ctx.on('page', page => page.on('pageerror', error => errors.push(error.message)))
  ctx.on('request', request => {
    if (new URL(request.url()).pathname === '/platform-config-bridge.html') errors.push('客户站仍在拉取旧配置')
  })
  const provider = await ctx.newPage()
  for (const item of sites) {
    const { tenant, url, project, brand } = item
    await provider.goto(providerOrigin + '/#/releases?customer=' + tenant)
    const entry = provider.locator('[data-release-list] article')
    await entry.getByText(project, { exact: true }).waitFor()
    assert.equal(await entry.count(), 1)
    assert.equal((await entry.locator('small').innerText()).split(' · ')[0], tenant)
    assert.equal(await entry.locator('a').getAttribute('href'), url)
    const page = item.page = await ctx.newPage()
    await page.goto(url + '#/platform-authorization')
    await page.getByText('已连接服务方', { exact: true }).first().waitFor()
    assert.equal(await page.locator('.brand-titles strong').innerText(), brand)
    assert.ok((await page.locator('.authorization-overview').innerText()).includes(tenant))
    assert.equal(await page.locator(analytics).innerText(), '已开通')
  }

  // Disable the demo analytics grant one tenant at a time. Every other tab must retain its own grant.
  for (const item of sites) {
    await provider.goto(providerOrigin + '/#/authorization?customer=' + item.tenant)
    const editor = provider.locator('#authorization-form[data-customer="' + item.tenant + '"]')
    await editor.locator('input[name="module"][value="analytics"]').uncheck()
    await editor.getByRole('button', { name: '预览授权变更' }).click()
    await provider.getByRole('button', { name: '保存授权', exact: true }).click()
    await item.page.locator(analytics).filter({ hasText: '未开通' }).waitFor()
    item.revoked = true
    for (const tab of sites) {
      assert.equal(await tab.page.locator(analytics).innerText(), tab.revoked ? '未开通' : '已开通', tab.tenant)
    }
  }

  for (const { page, tenant, url, site, subject } of sites) {
    await page.goto(url + '#/workorders?tab=service&serviceNew=1')
    const content = page.frameLocator(form)
    await content.locator('#ticket-subject').waitFor()
    assert.equal(await content.locator('#ticket-site').inputValue(), site)
    assert.equal(new URL(await page.locator(form).getAttribute('src')).searchParams.get('customer'), tenant)
    await content.locator('#ticket-subject').fill(subject)
    await content.locator('#ticket-type').selectOption('data')
    await content.locator('#ticket-priority').selectOption('2')
    await content.locator('#ticket-description').fill('隔离浏览器中的本地样例，仅核对站点和工单归属。')
    await content.locator('form button[type=submit]').first().click()
    await content.locator('#ticket-detail-title').filter({ hasText: subject }).waitFor()
  }
  for (const { page, tenant, url, subject } of sites) {
    await provider.goto(providerOrigin + '/#/tickets?customer=' + tenant)
    const results = provider.locator('[data-ticket-results]')
    await results.getByText(subject, { exact: true }).waitFor()
    await page.goto(url + '#/workorders?tab=service')
    const tickets = page.frameLocator(form).locator('.ticket-list')
    await tickets.getByText(subject, { exact: true }).waitFor()
    for (const other of sites.filter(site => site.tenant !== tenant)) {
      assert.equal(await results.getByText(other.subject, { exact: true }).count(), 0)
      assert.equal(await tickets.getByText(other.subject, { exact: true }).count(), 0)
    }
  }
  assert.deepEqual(errors, [])
  console.log('四站版本、授权变更、工单提交与客户归属隔离通过。')
} finally { await browser.close() }
