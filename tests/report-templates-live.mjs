import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'
import { planningStation } from './planning-browser-fixture.mjs'

const station = await planningStation()
const origin = new URL(station.url).origin
const account = { username: 'planner', password: randomUUID() }
const output = process.env.HUINENG_TEST_SCREENSHOTS
const errors = []
const button = (page, name) => page.getByRole('button', { name, exact: true })
const url = station.url + '#/reports?view=custom'
const api = origin + '/api/analysis/report-templates'
let browser
try {
  browser = await chromium.launch({ channel: 'msedge' })
  async function open(first) {
    const page = await browser.newPage({ viewport: { width: first ? 1366 : 390, height: 844 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(9000)
    page.on('pageerror', e => errors.push(e.message))
    const result = await page.request.post(station.url + 'api/session/' + (first ? 'setup' : 'login'), {
      headers: { Origin: origin }, data: first ? { ...account, name: '负荷专员' } : account,
    })
    assert.equal(result.status(), 200, await result.text())
    const key = 'huineng.reports.templates.v1.' + encodeURIComponent(JSON.stringify([(await result.json()).user.id, '@current-station']))
    if (first) {
      await page.addInitScript(key => {
        localStorage.setItem(key, JSON.stringify([{ id: 'shift', name: '早班用电', enabled: true,
          config: { circuits: ['in1.p'], fields: ['energy', 'peak'], granularity: 'shift',
            from: '2026-01-01T00:00', to: '2026-01-02T00:00' } }]))
      }, key)
    }
    await page.goto(url)
    await page.locator('.custom-report').waitFor()
    return page
  }
  async function save(page, name) {
    await button(page, '另存模板').click()
    await page.getByRole('dialog').getByLabel('模板名称').fill(name)
    const reply = page.waitForResponse(r => r.url() === api && r.request().method() === 'POST')
    await button(page, '保存模板').click()
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    return (await reply).status()
  }
  const first = await open(true)
  const read = async () => (await first.request.get(api)).json()
  await button(first, '导入本机模板（1）').waitFor()
  assert.equal((await read()).revision, 0)
  await button(first, '导入本机模板（1）').click()
  const option = (page, name) => page.locator('.custom-report select').getByRole('option', { name, exact: true, includeHidden: true }).waitFor({ state: 'attached' })
  await option(first, '早班用电')
  const second = await open(false)
  await option(second, '早班用电')
  assert.equal(await save(first, '配电班日报'), 200)
  assert.equal(await save(second, '并行修改'), 409)
  await second.getByText('模板已在其他终端更新').waitFor()
  assert.equal(await button(second, '另存模板').isDisabled(), true)
  await button(second, '重新加载').click()
  await option(second, '配电班日报')
  await second.route(api, route => route.abort())
  await button(second, '刷新模板').click()
  await second.getByText('未能读取最新模板').waitFor()
  await option(second, '配电班日报')
  assert.equal(await button(second, '另存模板').isDisabled(), true)
  await second.unroute(api)
  await button(second, '重新加载').click()
  await second.locator('.report-template-status [role=alert]').waitFor({ state: 'hidden' })
  assert.equal(await save(second, '平板日报'), 200)
  await first.reload()
  await option(first, '平板日报')
  assert.deepEqual((await read()).value.map(t => t.name), ['早班用电', '配电班日报', '平板日报'])
  const panel = first.locator('.custom-report')
  await chooseField(panel, '模板', { label: '配电班日报' })
  await button(panel, '应用模板').click()
  await first.locator('#custom-result-head').getByText('· 配电班日报').waitFor()
  await chooseField(panel, '模板', { label: '早班用电' })
  assert.equal(await first.locator('#custom-result-head').innerText(), '自定义报表 · 配电班日报')
  for (const width of [320, 390, 1152, 1366]) {
    await first.setViewportSize({ width, height: 844 })
    await first.waitForTimeout(250)
    if (output) await first.screenshot({ path: output + '/templates-' + width + '.png' })
    assert.ok(await first.locator('.custom-report').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'overflow ' + width)
  }
  assert.deepEqual(errors, [])
  console.log('Report templates passed: explicit import, 2 browser sessions, conflict, outage, retry, cross-device refresh and 320–1366 px.')
} finally {
  await browser?.close()
  await station.close()
}
