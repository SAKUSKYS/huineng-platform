import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { planningStation } from './planning-browser-fixture.mjs'

// A disposable project server, gateway and two independent browser sessions.
const station = await planningStation()
const origin = new URL(station.url).origin
const endpoint = origin + '/api/analysis/solar-options'
const settings = station.url + '#/settings?tab=solar'
const account = { username: 'solar-operator', password: randomUUID() }
const output = process.env.HUINENG_TEST_SCREENSHOTS
const errors = []
const form = page => page.locator('form.solar-settings')
const field = (area, name) => area.getByRole('spinbutton', { name })
const button = (area, name) => area.getByRole('button', { name, exact: true })
const price = page => field(form(page), '综合电价')
const ready = async (page, state) => form(page).locator('.sync-row').getByText(state).waitFor()
const get = async page => (await page.request.get(endpoint + '?source=simulation')).json()

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  async function login(first) {
    const page = await browser.newPage({ viewport: { width: first ? 1366 : 390, height: 864 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(9000)
    page.on('pageerror', e => errors.push(e.message))
    const reply = await page.request.post(station.url + 'api/session/' + (first ? 'setup' : 'login'), {
      headers: { Origin: origin }, data: first ? { ...account, name: '光伏值班' } : account,
    })
    assert.equal(reply.status(), 200)
    if (first) {
      const { user } = await reply.json()
      const { site, delivery } = await (await page.request.get(station.url + 'api/telemetry')).json()
      const shell = await (await page.request.get(station.url)).text()
      const profile = JSON.parse(shell.match(/<script id="project-modules"[^>]*>(.*?)<\/script>/)[1])
      const key = 'huineng.solar-estimate.v1.' + JSON.stringify([profile.name || '汇能智能',
        site.instanceId, site.projectId, '@current-station', site.id, 'user:' + user.id, delivery.mode, delivery.gatewayId])
      // Never restore the previous fleet size from browser storage.
      await page.addInitScript(k => localStorage.setItem(k, JSON.stringify({
        installed: 999, pr: 80, hours: 4, price: 0.5,
      })), key)
    }
    await page.goto(settings)
    await form(page).waitFor()
    return page
  }
  async function save(page, status = 200) {
    const reply = page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST')
    await button(form(page), '保存设置').click()
    const response = await reply
    assert.equal(response.status(), status, await response.text())
    if (status === 200) await form(page).getByText('已保存到项目库').waitFor()
    return response.request().postDataJSON()
  }

  const first = await login(true)
  await ready(first, /默认值/)
  assert.equal(await price(first).inputValue(), '')
  await button(form(first), '载入本机参数').click()
  assert.equal(await price(first).inputValue(), '0.5')
  assert.equal(await field(form(first), '直流装机').inputValue(), '410')
  assert.equal((await get(first)).revision, 0)
  assert.deepEqual(await save(first), { siteId: '@current-station', source: 'simulation', revision: 0,
    value: { installed: '', pr: 80, hours: 4, price: 0.5 } })
  const second = await login(false)
  await ready(second, /V1/)
  assert.equal(await price(second).inputValue(), '0.5')
  await price(first).fill('0.75')
  await save(first)
  await price(second).fill('1')
  await save(second, 409)
  await form(second).getByText(/其他终端/).waitFor()
  assert.equal(await price(second).inputValue(), '1')
  assert.ok(await button(form(second), '保存设置').isDisabled())
  await button(form(second), '重新读取').click()
  await ready(second, /V2/)
  assert.equal(await price(second).inputValue(), '0.75')

  await second.route(endpoint + '?*', route => route.abort())
  await button(form(second), '刷新参数').click()
  await form(second).getByText('未读取到最新设置').waitFor()
  assert.equal(await price(second).inputValue(), '0.75')
  assert.ok(await button(form(second), '保存设置').isDisabled())
  await second.unroute(endpoint + '?*')
  await button(form(second), '重新读取').click()
  await ready(second, /V2/)
  for (const width of [320, 390, 1080]) {
    await second.setViewportSize({ width, height: 844 })
    assert.ok(await form(second).evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'settings overflow ' + width)
    if (output) await second.screenshot({ path: output + '/solar-settings-' + width + '.png' })
  }

  await form(second).getByRole('link', { name: '光伏分析' }).click()
  const plan = second.locator('.pv-plan')
  await plan.getByText('984 元', { exact: true }).waitFor()
  await field(plan, '综合电价').fill('2')
  await second.locator('main.solar-workspace').getByRole('link', { name: '光伏监控' }).click()
  await plan.getByText('984 元', { exact: true }).waitFor()
  assert.equal(await field(plan, '综合电价').inputValue(), '0.75')
  assert.equal((await get(second)).revision, 2)
  await second.setViewportSize({ width: 320, height: 844 })
  await second.waitForFunction(() => document.querySelector('.pv-plan')?.clientWidth > 250)
  assert.ok(await plan.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'plan overflow')
  await plan.getByRole('link', { name: '测算设置' }).click()
  await ready(second, /V2/)
  // An account mismatch must remove the prior value, even on a refresh.
  await second.route(endpoint + '?*', route => route.continue({
    headers: { ...route.request().headers(), 'x-analysis-account': 'different-user' },
  }))
  await button(form(second), '刷新参数').click()
  await form(second).getByText(/登录账号已变更/).waitFor()
  assert.equal(await price(second).inputValue(), '')
  await second.unroute(endpoint + '?*')

  // Only the session in this isolated tab is mocked for the read-only UI.
  const session = await (await second.request.get(station.url + 'api/session')).json()
  session.user.sso = true
  await second.route('**/api/session', route => route.fulfill({ json: session }))
  await second.reload()
  await ready(second, /V2 · 只读/)
  assert.equal(await price(second).inputValue(), '0.75')
  assert.ok(await price(second).evaluate(el => el.readOnly))
  assert.equal(await button(form(second), '保存设置').count(), 0)
  assert.equal(await button(form(second), '载入本机参数').count(), 0)
  session.user.permissions = ['monitor.view']
  session.user.administrator = false
  await second.reload()
  await second.locator('main.settings-page').waitFor()
  const deniedRequests = []
  second.on('request', req => { if (req.url().startsWith(endpoint)) deniedRequests.push(req.url()) })
  await second.goto(station.url + '#/solar-monitoring')
  await second.reload()
  await plan.getByText(/当前账号无分析权限/).waitFor()
  assert.deepEqual(deniedRequests, [])
  assert.equal(await plan.getByRole('spinbutton').count(), 0)
  await button(form(first), '恢复默认').click()
  assert.equal((await save(first)).value, null)
  await first.reload()
  await ready(first, /V3/)
  assert.equal(await price(first).inputValue(), '')
  assert.equal(await button(form(first), '载入本机参数').count(), 0)
  assert.equal((await get(first)).value, null)
  assert.deepEqual(errors, [])
  console.log('Solar project records passed: manual import, versioning, conflict, offline, account boundary, SSO UI, calculation and reset.')
} finally {
  await browser?.close()
  await station.close()
}
