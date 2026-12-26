import assert from 'node:assert/strict'
import { command } from './customer-tools.mjs'

const admin = { username: 'inbox.admin', name: '消息验收', password: 'Inbox-Admin-Test-271' }
const title = '检修主回路'
const inspection = '开关柜检查'

async function demoWrite(context, url, path, data, role = 'operator') {
  const response = await context.request.post(new URL(path, url).href, { headers: { 'X-Role': role }, data })
  assert.ok(response.ok(), await response.text())
  return response.json()
}

export async function testMessageInbox(browser, url, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  const errors = []
  const requests = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { requests.push(request.method() + ' ' + new URL(request.url()).pathname) })
  const bell = page.getByRole('button', { name: '站内消息', exact: true })
  const modal = page.getByRole('dialog', { name: '站内消息' })
  const orderRow = modal.getByRole('listitem').filter({ hasText: title })
  const unread = modal.getByRole('button', { name: /^未读 / })
  try {
    const order = await demoWrite(context, url, '/api/workorders', {
      device: '1号进线', title, description: '核对接线状态', priority: 'high',
    })
    const plan = await demoWrite(context, url, '/api/inspections', {
      device: '照明回路', name: inspection, checklist: '检查压接', intervalDays: 7, nextDue: Date.now(),
    })
    const execution = await demoWrite(context, url, '/api/inspections/execute', {
      id: plan.id, revision: plan.revision, result: 'abnormal', note: '压接异常',
    })
    await demoWrite(context, url, '/api/scenario', { scenario: 'overload' }, 'editor')
    const alarmFeed = await (await context.request.get(new URL('/api/alarms', url).href)).json()
    assert.ok(alarmFeed.events.length)
    await page.route('**/api/alarms', route => route.fulfill({ json: { ...alarmFeed, events: [...alarmFeed.events, alarmFeed.events[0]] } }))
    await page.goto(url + '#/devices')
    await bell.waitFor()
    assert.equal(requests.includes('GET /api/workorders'), false)
    assert.equal(requests.includes('GET /api/inspection-records'), false)
    await bell.click()
    await orderRow.waitFor()
    const inspectionLink = modal.getByRole('link', { name: inspection })
    await inspectionLink.waitFor()
    assert.equal(await inspectionLink.getAttribute('href'), '#/inspection-records?record=' + execution.record.id)
    const alarmLink = modal.locator('[data-message-kind="alarm"] a').first()
    await alarmLink.waitFor()
    assert.match(await alarmLink.getAttribute('href'), /^#\/alarms\?alarm=/)
    const alarmLinks = await modal.locator('[data-message-kind="alarm"] a').evaluateAll(links => links.map(link => link.getAttribute('href')))
    assert.equal(alarmLinks.length, new Set(alarmLinks).size, '重复的告警事件只应展示一条')
    assert.equal(requests.filter(request => request === 'GET /api/alarms').length, 1)
    await orderRow.getByRole('button', { name: '标为已读 ' + title }).click()
    await unread.click()
    await orderRow.waitFor({ state: 'hidden' })
    await modal.getByRole('button', { name: '全部标为已读' }).click()
    await modal.getByText('没有未读消息。').waitFor()
    await page.keyboard.press('Escape')
    await modal.waitFor({ state: 'hidden' })
    assert.equal(await bell.evaluate(node => node === document.activeElement), true)

    await page.reload()
    await bell.click()
    await orderRow.locator('[aria-label="标为未读 ' + title + '"]').waitFor()
    await orderRow.getByRole('button', { name: '标为未读 ' + title }).click()
    await orderRow.getByRole('link', { name: title }).click()
    await page.waitForURL(url + '#/workorders?order=' + order.id)
    await modal.waitFor({ state: 'hidden' })
    await page.getByRole('heading', { name: title }).waitFor()
    await page.evaluate(() => { location.hash = '/workorders' })
    await page.getByRole('link', { name: title, exact: true }).waitFor()
    const orderRequests = requests.filter(request => request === 'GET /api/workorders').length
    await bell.click()
    await orderRow.waitFor()
    assert.equal(requests.filter(request => request === 'GET /api/workorders').length, orderRequests)
    await modal.getByRole('button', { name: '关闭站内消息' }).click()

    const active = await command(context, url, '/api/session/setup', admin)
    await page.goto(url + '#/devices')
    await page.reload()
    await bell.click()
    await orderRow.getByRole('button', { name: '标为已读 ' + title }).waitFor()
    await screenshot(page, 'inbox-desktop-1366.png')
    await page.setViewportSize({ width: 390, height: 844 })
    const bounds = await modal.boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390)
    await screenshot(page, 'inbox-mobile-390.png')

    const restricted = { username: 'inbox.alarm', name: '告警验收', password: 'Inbox-Alarm-Test-271' }
    const viewer = { username: 'inbox.viewer', name: '异站验收', password: 'Inbox-Other-Test-271' }
    await command(context, url, '/api/accounts', {
      ...restricted, groupId: 'viewer', grants: ['alarms.view'], denials: ['workorders.view', 'inspections.view'],
      siteScope: ['@current-station'],
    }, active)
    await command(context, url, '/api/accounts', { ...viewer, groupId: 'viewer', siteScope: [] }, active)
    await command(context, url, '/api/session/logout', {}, active)
    const restrictedSession = await command(context, url, '/api/session/login', restricted)
    const alarmOnlySession = await command(context, url, '/api/session/password', { currentPassword: restricted.password, newPassword: 'Inbox-Alarm-Next-271' }, restrictedSession)
    requests.length = 0
    await page.goto(url + '#/devices')
    await page.reload()
    await bell.click()
    await alarmLink.waitFor()
    assert.equal(await orderRow.count(), 0)
    assert.equal(await modal.getByRole('link', { name: inspection }).count(), 0)
    assert.ok(requests.every(request => !['GET /api/workorders', 'GET /api/inspection-records'].includes(request)))
    await command(context, url, '/api/session/logout', {}, alarmOnlySession)
    const viewerSession = await command(context, url, '/api/session/login', viewer)
    await command(context, url, '/api/session/password', { currentPassword: viewer.password, newPassword: 'Inbox-Other-Next-271' }, viewerSession)
    await page.reload()
    await page.getByRole('heading', { name: '当前账号没有可访问的站点' }).waitFor()
    assert.equal(await bell.count(), 0)
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
