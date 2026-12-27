import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { command } from './customer-tools.mjs'
import { chooseField } from './select-fields.mjs'

// Run only against a fresh temporary station. This test claims its admin account.
export async function testWorkOrderCosts(browser, url, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 820 }, reducedMotion: 'reduce' })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    const admin = await command(context, url, '/api/session/setup', {
      username: 'costs.qa', name: '运维管理员', password: randomBytes(20).toString('hex'),
    })
    const post = (path, data) => command(context, url, path, data, admin)
    const get = async path => (await context.request.get(new URL(path, url).href)).json()
    const siteId = '@current-station'
    const part = await post('/api/spare-parts', { siteId, code: 'SP-180', name: '熔芯', model: '10 A', unit: '只', minimum: 1 })
    await post('/api/spare-movements', {
      siteId, id: randomBytes(16).toString('hex'), partId: part.id, direction: 'in', quantity: 8,
    })
    const device = (await get('/api/workorders')).devices[0]
    const draft = await post('/api/workorders', { device, title: '进线柜维护', description: '更换控制熔芯', assignee: '电气班' })
    await post('/api/workorders/status', { id: draft.id, revision: draft.revision, status: 'in_progress' })
    const ledger = () => get('/api/workorders/costs?id=' + draft.id)
    await page.goto(url + '#/workorders?order=' + draft.id)
    const dialog = page.getByRole('dialog')
    const button = name => dialog.getByRole('button', { name, exact: true })
    const fill = (name, value) => dialog.getByLabel(name, { exact: true }).fill(value)
    const total = amount => dialog.locator('.cost-bar strong').filter({ hasText: amount }).waitFor()
    await button('工时与费用').click()
    await button('领用备件').click()
    await chooseField(dialog, '库存备件', part.id)
    await fill('数量', '3')
    await fill('金额', '19.99')
    await button('确认领用').click()
    await total('59.97')
    await button('退回 3 只').click()
    await fill('数量', '1')
    await button('确认退回').click()
    await total('39.98')
    await button('登记工时').click()
    await fill('工时分钟', '30')
    await fill('金额', '50.01')
    await button('确认工时').click()
    await total('64.99')
    await button('其他费用').click()
    await fill('金额', '8.20')
    await fill('费用说明', '物流')
    let dropped = false
    await page.route('**/api/workorders/costs', async route => {
      if (route.request().method() !== 'POST' || dropped) return route.continue()
      const response = await route.fetch()
      assert.ok(response.ok())
      dropped = true
      await route.abort()
    })
    await button('确认其他费用').click()
    await total('73.19')
    assert.ok(dropped)
    assert.equal((await ledger()).entries.length, 4)
    await dialog.locator('.cost-list li').filter({ hasText: '物流' }).getByRole('button', { name: '冲销' }).click()
    await fill('费用说明', '费用已退')
    await button('确认冲销').click()
    await total('64.99')
    const exported = page.waitForEvent('download')
    await button('导出 CSV').click()
    const download = await exported
    const csv = await readFile(await download.path(), 'utf8')
    assert.match(csv, /冲销流水号/)
    assert.match(csv, /-8\.2,"费用已退"/)
    assert.equal(csv.trim().split('\n').length, 6)
    await dialog.locator('.cost-bar').scrollIntoViewIfNeeded()
    await screenshot(page, 'work-costs-desktop.png')
    await page.setViewportSize({ width: 360, height: 760 })
    await dialog.locator('.cost-bar').scrollIntoViewIfNeeded()
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
    await screenshot(page, 'work-costs-mobile.png')
    assert.equal((await get('/api/spare-parts')).parts[0].balance, 6)
    assert.equal((await ledger()).entries.length, 5)
    await fill('完工说明', '验收完毕')
    await button('提交完工').click()
    await dialog.getByText('验收完毕', { exact: true }).waitFor()
    await button('登记工时').waitFor({ state: 'detached' })
    await total('64.99')
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
