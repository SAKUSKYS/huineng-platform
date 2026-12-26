import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { command, openTemporarySite } from './customer-tools.mjs'
import { chooseField, selectField } from './select-fields.mjs'

const local = 'http://127.0.0.1:18731'
const station = '@current-station'
const administrator = { username: 'shift.admin', name: '交接回归管理员', password: 'Shift-Admin_2026!' }
const reader = { username: 'shift.reader', name: '巡检查看', password: 'Shift-Reader_2026!',
  groupId: 'viewer', denials: ['workorders.view'], siteScope: [station] }
const button = (where, name) => where.getByRole('button', { name, exact: true })
const modal = (page, name) => page.getByRole('dialog', { name, exact: true })
const goto = (page, route) => page.goto(local + '/#/' + route)

async function post(context, server, path, data, session) {
  const result = await context.request.post(new URL(path, server).href, { data,
    headers: { Origin: new URL(server).origin, 'X-Role': 'operator', ...(session && { 'X-CSRF-Token': session.csrfToken }) } })
  assert.ok(result.ok(), await result.text())
  return result.json()
}

export async function testOperationsHandover(browser, server, { screenshot }) {
  const options = { viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' }
  const context = await browser.newContext(options)
  const viewer = await browser.newContext(options)
  const errors = []
  try {
    await openTemporarySite(context, server)
    await openTemporarySite(viewer, server)
    const page = await context.newPage()
    const member = await viewer.newPage()
    for (const client of [page, member]) {
      client.setDefaultTimeout(11_000)
      client.on('pageerror', error => errors.push(error.message))
    }
    const initial = await context.request.get(new URL('/api/workorders', server).href)
    const device = (await initial.json()).devices[0]
    assert.ok(device)
    const order = await post(context, server, '/api/workorders', { device, title: '回归已有未结工单',
      description: '来自本机隔离服务的既有工单', assignee: '回归处理人', priority: 'normal' })
    const demoWrites = []
    const track = request => { if (request.method() !== 'GET') demoWrites.push(request.method() + ' ' + request.url()) }
    page.on('request', track)

    await goto(page, 'defects')
    await page.getByRole('heading', { level: 1, name: '缺陷管理', exact: true }).waitFor()
    await button(page, '登记缺陷').click()
    const add = modal(page, '登记缺陷')
    await add.getByLabel('缺陷标题').fill('回归进线柜缺陷')
    await chooseField(add, '缺陷设备', device)
    await chooseField(add, '缺陷级别', 'important')
    await add.getByLabel('缺陷责任人').fill('回归处理人')
    await add.getByLabel('缺陷描述').fill('固定件松动，需复查。')
    await chooseField(add, '关联工单', order.id)
    await button(add, '保存缺陷').click()
    const detail = modal(page, '缺陷详情')
    await detail.getByRole('link', { name: /回归已有未结工单/ }).waitFor()
    const orderHref = await detail.getByRole('link', { name: /回归已有未结工单/ }).getAttribute('href')
    assert.match(orderHref, new RegExp(order.id))
    await button(detail, '关闭详情').click()
    await page.getByRole('searchbox', { name: '搜索缺陷' }).fill('回归进线')
    await page.waitForURL(/q=/)
    const newDefect = page.locator('[data-defect-id]').filter({ hasText: '回归进线柜缺陷' })
    assert.equal(await page.locator('[data-defect-id]').count(), 1)
    const defectId = await newDefect.getAttribute('data-defect-id')
    await screenshot(page, 'defect-list-1366.png')

    await goto(page, 'shift-handover')
    await page.getByRole('heading', { level: 1, name: '交接班管理', exact: true }).waitFor()
    await button(page, '发起交班').click()
    const transfer = modal(page, '发起交班')
    await chooseField(transfer, '交接班次', 'night')
    await transfer.getByLabel('交班人', { exact: true }).fill('回归交班人')
    await transfer.getByLabel('接班人', { exact: true }).fill('回归接班人')
    await transfer.getByLabel('交班纪要').fill('夜班继续复查进线柜固定件。')
    await transfer.getByRole('checkbox', { name: /回归进线柜缺陷/ }).check()
    await transfer.getByRole('checkbox', { name: /回归已有未结工单/ }).check()
    await button(transfer, '保存交班').click()
    const shiftDetail = modal(page, '交接班详情')
    await shiftDetail.getByRole('link', { name: '回归进线柜缺陷', exact: true }).waitFor()
    assert.match(await shiftDetail.getByRole('link', { name: '回归进线柜缺陷', exact: true }).getAttribute('href'), new RegExp(defectId))
    await shiftDetail.getByLabel('接班备注').fill('两项均已核对。')
    await button(shiftDetail, '以回归接班人身份确认接班').click()
    await shiftDetail.getByText('两项均已核对。', { exact: true }).waitFor()
    assert.equal(await button(shiftDetail, '更正交班').count(), 0)
    await screenshot(page, 'shift-confirmation-1366.png')
    await button(shiftDetail, '关闭详情').click()
    await page.reload()
    await page.getByRole('row', { name: /回归接班人.*已确认/ }).waitFor()

    await goto(page, 'defects?defect=' + defectId)
    await detail.waitFor()
    for (const [state, note] of [['processing', '已开始复查'], ['review', '固定件已复紧'], ['closed', '复查通过']]) {
      assert.equal(await selectField(detail, '处理动作').inputValue(), state)
      await detail.getByLabel('处理说明').fill(note)
      await button(detail, '保存处理').click()
      await detail.getByText(new RegExp(note)).waitFor()
    }
    assert.equal(await button(detail, '编辑缺陷').count(), 0)
    await screenshot(page, 'defect-closed-1366.png')
    await button(detail, '关闭详情').click()

    await goto(page, 'workload')
    await page.getByRole('heading', { level: 1, name: '工作量统计', exact: true }).waitFor()
    const statistics = page.getByRole('region', { name: '人员工作量' })
    await button(statistics, '回归接班人').click()
    const list = page.getByRole('region', { name: '工作量明细' })
    assert.equal(await list.locator('tbody tr').count(), 1)
    await list.getByRole('link', { name: '夜班接班', exact: true }).waitFor()
    await chooseField(page, '处理人筛选', '回归处理人')
    await list.getByRole('link', { name: '回归进线柜缺陷', exact: true }).waitFor()
    const pendingCsv = page.waitForEvent('download')
    await button(page, '导出 CSV').click()
    const data = await readFile(await (await pendingCsv).path(), 'utf8')
    assert.match(data, /园区示例站.*回归处理人.*关闭缺陷.*回归进线柜缺陷/)
    await chooseField(page, '处理人筛选', '')
    await screenshot(page, 'workload-1366.png')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => window.huinengAppearance.write({ mode: 'dark', shape: 'flat' }))
    await goto(page, 'shift-handover')
    await page.getByRole('region', { name: '交接班列表' }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(page, 'shift-flat-390.png')
    await goto(page, 'defects')
    await page.getByRole('region', { name: '缺陷列表' }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(page, 'defect-flat-390.png')
    await goto(page, 'defects?site=LOCAL-PARK-02')
    await page.getByText('所选站点暂无可显示的缺陷管理数据。', { exact: true }).waitFor()
    assert.deepEqual(demoWrites, [])
    page.off('request', track)

    const manager = await command(context, server, '/api/session/setup', administrator)
    await goto(page, 'defects')
    await page.reload()
    await page.getByText('正式站点尚未启用缺陷档案。', { exact: true }).waitFor()
    assert.equal(await button(page, '登记缺陷').count(), 0)
    await goto(page, 'shift-handover')
    await page.getByText('正式站点尚未启用交接班记录。', { exact: true }).waitFor()
    const progressing = await post(context, server, '/api/workorders/status', {
      id: order.id, status: 'in_progress', revision: order.revision,
    }, manager)
    await post(context, server, '/api/workorders/status', {
      id: order.id, status: 'completed', revision: progressing.revision, completion: '复紧并复查通过。',
    }, manager)
    const plan = await post(context, server, '/api/inspections', { device, name: '回归真实巡检计划',
      checklist: '检查柜门', intervalDays: 1, nextDue: Date.now() }, manager)
    await post(context, server, '/api/inspections/execute', { id: plan.id, revision: plan.revision, result: 'normal', note: '通过' }, manager)
    await goto(page, 'workload')
    await page.getByRole('link', { name: '回归已有未结工单', exact: true }).waitFor()
    await page.getByRole('link', { name: '回归真实巡检计划', exact: true }).waitFor()
    assert.equal(await page.getByText('回归进线柜缺陷', { exact: true }).count(), 0)
    assert.equal(await page.getByText('关闭缺陷', { exact: true }).count(), 0)
    await page.setViewportSize(options.viewport)
    await screenshot(page, 'workload-formal-1366.png')

    const account = await command(context, server, '/api/accounts', reader, manager)
    const loggedIn = await command(viewer, server, '/api/session/login', reader)
    await command(viewer, server, '/api/session/password', { currentPassword: reader.password, newPassword: 'Shift-Reader-Changed_2026!' }, loggedIn)
    const readerCalls = []
    member.on('request', request => readerCalls.push(new URL(request.url()).pathname))
    await goto(member, 'workload')
    await member.getByRole('link', { name: '回归真实巡检计划', exact: true }).waitFor()
    assert.equal(await member.getByText('回归已有未结工单', { exact: true }).count(), 0)
    assert.equal(readerCalls.includes('/api/workorders'), false)
    await goto(member, 'defects')
    await member.getByRole('heading', { name: '没有此页面的访问权限', exact: true }).waitFor()
    const revoked = await context.request.put(new URL('/api/accounts', server).href, {
      headers: { Origin: new URL(server).origin, 'X-CSRF-Token': manager.csrfToken }, data: { ...account, siteScope: [] },
    })
    assert.ok(revoked.ok(), await revoked.text())
    await goto(member, 'workload')
    await member.reload()
    await member.getByRole('heading', { name: '当前账号没有可访问的站点', exact: true }).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await Promise.all([context.close(), viewer.close()])
  }
}
