import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'

const vite = await createServer({ configFile: false, plugins: [vue()], cacheDir: 'node_modules/.vite-operations-links',
  server: { host: '127.0.0.1', port: 18766, hmr: false } })
await vite.listen()
const origin = new URL(vite.resolvedUrls.local[0]).origin
const browser = await chromium.launch({ channel: 'msedge' })
const screenshotDir = process.env.HUINENG_TEST_SCREENSHOTS
const now = Date.now()
const station = '1号进线'
const alarm = { id: 'simulation-ops-demo', device: station, message: '进线电流过限', pointId: 'in1.i', level: 2,
  start: now - 15_000, end: now - 1000, acknowledgedAt: null, workOrderId: null, records: [] }
const plan = { id: 'PLAN-D01', name: '一号进线巡检', device: station, checklist: '核对开关状态与进线温升。', nextDue: now + 86_400_000,
  lastRun: now - 20_000, intervalDays: 7, active: true, revision: 1 }
const record = { id: 'RECORD-D01', planId: plan.id, planName: plan.name, device: station, checklist: plan.checklist, dueAt: plan.lastRun,
  executedAt: plan.lastRun, result: 'abnormal', note: '复核母线温升', actor: '示例值班员', workOrderId: 'ORDER-D01' }
const order = { id: record.workOrderId, alarmId: null, inspectionRecordId: record.id, device: station, title: '复查进线设备', description: record.note,
  assignee: '示例值班员', priority: 'normal', status: 'pending', createdAt: now, updatedAt: now, completedAt: null, completion: null, revision: 1, records: [] }
const next = { ...alarm, id: 'simulation-ops-next', message: '进线电流再次过限', start: now, end: null }
const exact = name => ({ name, exact: true })
const link = (scope, name) => scope.getByRole('link', exact(name))
const button = (scope, name) => scope.getByRole('button', exact(name))
const dialog = (page, name) => page.getByRole('dialog', exact(name))
const errors = []

async function setup(width, mode, shape, permissions) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(6500)
  page.on('pageerror', error => errors.push(error.stack || error.message))
  await page.addInitScript(settings => localStorage.setItem('huineng.appearance.v1', JSON.stringify(settings)), { mode, accent: 'rose', shape })
  let events = [alarm]
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/session') return route.fulfill({ json: { mode: 'authenticated', user: {
      id: 'ops-list', username: 'ops-list', name: '示例值班员', administrator: false, permissions, siteScope: ['@current-station'], mustChangePassword: false,
    } } })
    if (url.pathname === '/api/telemetry') return route.fulfill({ json: { timestamp: now, scenario: 'normal', points: [] } })
    if (url.pathname === '/api/alarms') return route.fulfill({ json: { source: 'simulation', events } })
    if (url.pathname === '/api/alarm') return route.fulfill({ json: events.find(item => item.id === url.searchParams.get('id')) ?? alarm })
    if (url.pathname === '/api/workorders') return route.fulfill({ json: url.searchParams.has('id') ? order : { devices: [station], orders: [order] } })
    if (url.pathname === '/api/inspections') return route.fulfill({ json: { devices: [station], plans: [plan] } })
    if (url.pathname === '/api/inspection-records') return route.fulfill({ json: url.searchParams.has('id') ? record : { devices: [station], records: [record] } })
    return route.fulfill({ json: {} })
  })
  return { page, raise: () => { events = [next, alarm] } }
}

async function assertQuiet(name) {
  await name.waitFor()
  const style = await name.evaluate(element => ({ actual: getComputedStyle(element).color, inherited: getComputedStyle(element.parentElement).color,
    decoration: getComputedStyle(element).textDecorationLine }))
  assert.equal(style.actual, style.inherited)
  assert.equal(style.decoration, 'none')
}

try {
  const permissions = ['analysis.view', 'alarms.view', 'workorders.view', 'inspections.view', 'inspections.manage']
  for (const [width, mode, shape] of [[1366, 'dark', 'flat'], [1366, 'light', 'square'], [390, 'light', 'round']]) {
    const { page, raise } = await setup(width, mode, shape, permissions)
    await page.goto(`${origin}/#/alarms`)
    assert.equal(await page.locator('html').getAttribute('data-shape'), shape)
    const message = link(page, alarm.message)
    await assertQuiet(message)
    assert.equal(await button(page, '处置详情').count(), 1)
    await message.focus()
    assert.ok(parseInt(await message.evaluate(element => getComputedStyle(element).outlineWidth), 10) >= 2)
    await message.press('Enter')
    await dialog(page, '告警处置详情').waitFor()
    await button(page, '关闭详情').click()
    await page.waitForURL(`${origin}/#/alarms`)
    if (screenshotDir) await page.screenshot({ path: join(screenshotDir, `ops-alarm-${shape}-${width}.png`) })

    if (shape === 'flat') {
      raise()
      await button(page, '刷新').click()
      const notice = page.locator('[data-notice-alarm="simulation-ops-next"]')
      const entry = notice.locator('button[data-notice-open]')
      await entry.waitFor()
      assert.equal(await notice.locator('[data-notice-open]').count(), 1)
      assert.equal(await entry.evaluate(element => getComputedStyle(element).color), await notice.evaluate(element => getComputedStyle(element).color))
      await entry.press('Enter')
      await dialog(page, '告警处置详情').getByText(next.message, exact(next.message)).waitFor()
    }

    await page.goto(`${origin}/#/workorders`)
    const title = link(page, order.title)
    await assertQuiet(title)
    await title.press('Enter')
    await dialog(page, '工单详情').getByText(order.title, exact(order.title)).waitFor()
    await link(dialog(page, '工单详情'), '查看来源巡检').click()
    await dialog(page, '巡检记录详情').getByText(record.planName, exact(record.planName)).waitFor()

    await page.goto(`${origin}/#/inspection-records`)
    await assertQuiet(link(page, record.planName))
    const relatedOrder = link(page, order.id)
    assert.match(await relatedOrder.getAttribute('href'), /order=ORDER-D01/)
    assert.equal(await relatedOrder.evaluate(element => getComputedStyle(element).textDecorationLine), 'underline')
    await relatedOrder.press('Enter')
    await dialog(page, '工单详情').waitFor()
    await page.goto(`${origin}/#/inspections`)
    await page.getByText(plan.name, exact(plan.name)).waitFor()
    assert.equal(await link(page, plan.name).count(), 0)
    await button(page, '编辑').press('Enter')
    await dialog(page, '编辑计划').waitFor()
    if (width === 390) assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.close()
  }
  const { page: viewer } = await setup(390, 'light', 'flat', ['inspections.view'])
  await viewer.goto(`${origin}/#/inspection-records`)
  await viewer.getByText(order.id, exact(order.id)).waitFor()
  assert.equal(await link(viewer, order.id).count(), 0)
  await link(viewer, record.planName).press('Enter')
  await dialog(viewer, '巡检记录详情').waitFor()
  assert.equal(await link(dialog(viewer, '巡检记录详情'), '查看工单').count(), 0)
  assert.deepEqual(errors, [])
  console.log('Operations detail links: quiet titles, persistent unique entry, keyboard navigation, toast, all three shapes and permission boundary passed.')
} finally {
  await browser.close()
  await vite.close()
}
