import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chooseField, selectField } from './select-fields.mjs'

const vite = await createServer({ configFile: false, root: 'projects/enterprise-demo', publicDir: '../../public',
  plugins: [vue()], cacheDir: '../../node_modules/.vite-automation-review',
  optimizeDeps: { entries: ['index.html'] }, server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, fs: { allow: [process.cwd()] } } })
await vite.listen()
const base = vite.resolvedUrls.local[0]
const windowsEdge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const executablePath = process.env.HUINENG_TEST_BROWSER || (existsSync(windowsEdge) ? windowsEdge : undefined)
const browser = await chromium.launch({ executablePath, headless: true })
await mkdir('.qa', { recursive: true })
const screenshot = (page, name) => page.screenshot({ path: '.qa/' + name, animations: 'disabled' })
const time = new Date('2026-12-16T23:55:00+08:00')
const sample = (amps, volts, at = time.getTime()) => [
  { id: 'in1.i', name: '进线电流', device: '1号进线柜', unit: 'A', value: amps, quality: 'good', time: at },
  { id: 'in1.u', name: '线电压', device: '1号进线柜', unit: 'V', value: volts, quality: 'good', time: at },
]
const read = page => page.evaluate(() => JSON.parse(localStorage.getItem('huineng.automation.demo.v1:park:demo')))

try {
  const model = await vite.ssrLoadModule('/@fs/' + process.cwd().replaceAll('\\', '/') + '/src/automationModel.ts')
  const rule = {
    id: 'test', version: 1, name: '夜间规则', enabled: true, logic: 'all', level: 2, notice: true, workDraft: true,
    conditions: [{ pointId: 'in1.i', operator: 'gt', threshold: 100 }, { pointId: 'in1.u', operator: 'lt', threshold: 390 }],
    hours: { start: '22:00', end: '06:00' },
  }
  const evening = new Date(2026, 11, 16, 23, 55).getTime()
  const check = { points: sample(130, 395), timestamp: 1, telemetryError: false, time: evening }
  assert.equal(model.evaluateRule(rule, check).matched, false)
  assert.equal(model.evaluateRule({ ...rule, logic: 'any' }, check).matched, true)
  assert.equal(model.evaluateRule(rule, { ...check, points: sample(130, 380), time: evening + 2 * 3_600_000 }).matched, true)
  assert.equal(model.evaluateRule(rule, { ...check, points: sample(130, 380), time: evening + 8 * 3_600_000 }).inWindow, false)
  const offline = { ...rule, hours: null, conditions: [{ pointId: model.connectionSource, operator: 'offline', threshold: null }] }
  assert.equal(model.evaluateRule(offline, check).matched, false)
  assert.equal(model.evaluateRule(offline, { ...check, points: check.points.map(point => ({ ...point, quality: 'stale', value: null })) }).matched, true)

  const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' })
  page.setDefaultTimeout(8000)
  await page.clock.install({ time })
  const errors = []
  const writes = []
  page.on('pageerror', error => errors.push(error.message))
  let auth = { mode: 'demo', canSetup: true, user: null }
  let data = { scenario: 'normal', timestamp: time.getTime(), points: sample(80, 395) }

  await page.route('**/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== 'GET') writes.push(request.method() + ' ' + url.pathname)
    if (url.pathname === '/api/session') return route.fulfill({ json: auth })
    if (url.pathname === '/api/telemetry') return route.fulfill({ json: data })
    if (url.pathname === '/api/alarms') return route.fulfill({ json: { source: 'simulation', events: [] } })
    if (url.pathname === '/api/workorders') return route.fulfill({ json: { orders: [], devices: ['1号进线柜'] } })
    if (url.pathname === '/api/history') return route.fulfill({ json: { point: 'in1.i', unit: 'A', source: 'simulation', samples: [] } })
    return route.fulfill({ json: {} })
  })
  await page.goto(base + '#/automation?new=1&point=in1.i&device=1号进线柜')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('heading', { name: '新建联动规则' }).waitFor()
  await dialog.getByLabel('规则名称').fill('夜间进线过载')
  assert.equal(await selectField(dialog, '条件 1 测点').inputValue(), 'in1.i')
  await dialog.getByLabel('条件 1 阈值', { exact: true }).fill('100')
  await dialog.getByRole('button', { name: '添加条件' }).click()
  await chooseField(dialog, '条件 2 测点', 'in1.u')
  await chooseField(dialog, '条件 2 运算符', 'lt')
  await dialog.getByLabel('条件 2 阈值', { exact: true }).fill('390')
  await dialog.getByLabel('指定本机时段').check()
  await dialog.getByLabel('准备内部工单草稿').check()
  await dialog.getByText('未命中', { exact: true }).waitFor()
  await screenshot(page, 'automation-condition-editor-1366.png')
  async function assertSaveVisible() {
    const save = dialog.getByRole('button', { name: '保存规则' })
    const bounds = await save.boundingBox()
    const container = await dialog.boundingBox()
    assert.ok(bounds.y + bounds.height <= container.y + container.height)
    assert.equal(await save.evaluate(el => {
      const rect = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    }), true)
  }
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.clock.runFor(100)
  await assertSaveVisible()
  await screenshot(page, 'automation-condition-editor-1366x768.png')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.clock.runFor(100)
  await assertSaveVisible()
  await screenshot(page, 'automation-condition-editor-390.png')
  await dialog.evaluate(element => { element.scrollTop = element.scrollHeight })
  await assertSaveVisible()
  await screenshot(page, 'automation-condition-result-390.png')
  await page.setViewportSize({ width: 1366, height: 900 })
  await page.clock.runFor(100)
  await dialog.getByRole('button', { name: '保存规则' }).click()
  const row = page.locator('[data-rule-id]')
  await row.getByText('已暂停', { exact: true }).waitFor()
  await screenshot(page, 'automation-rules-1366.png')
  await row.getByRole('button', { name: '手动校验' }).click()
  await page.getByRole('heading', { name: '夜间进线过载' }).waitFor()
  assert.equal((await read(page)).executions[0].mode, 'manual')
  assert.equal((await read(page)).executions[0].result.matched, false)
  await page.getByRole('button', { name: '规则', exact: true }).click()
  await row.getByRole('button', { name: '启用', exact: true }).click()
  await row.getByText('已启用', { exact: true }).waitFor()
  const overview = page.getByRole('link', { name: '运行总览', exact: true })
  if (!await overview.isVisible()) await page.getByRole('button', { name: '实时监测', exact: true }).click()
  await overview.click()

  async function publish(amps, volts) {
    const timestamp = data.timestamp + 6000
    data = { ...data, timestamp, points: sample(amps, volts, timestamp) }
    const polled = page.waitForResponse(response => response.url().endsWith('/api/telemetry'))
    await page.clock.runFor(6000)
    await polled
  }
  await publish(130, 380)
  const toast = page.locator('[data-notice-kind="automation"]:not([inert])')
  await toast.waitFor()
  assert.equal(await toast.getAttribute('data-alarm-level'), '2')
  await page.clock.runFor(400)
  await page.waitForFunction(() => {
    const card = document.querySelector('[data-notice-kind="automation"]:not([inert])')
    return card && Number(getComputedStyle(card).opacity) >= 0.98
  })
  await screenshot(page, 'automation-navigation-notice-1366.png')
  await toast.getByRole('button', { name: /查看执行记录/ }).click()
  await page.getByRole('heading', { name: '夜间进线过载' }).waitFor()
  await page.getByRole('heading', { name: '内部工单草稿' }).waitFor()
  await screenshot(page, 'automation-execution-1366.png')
  const executionId = new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('execution')
  await page.getByRole('link', { name: '带入工单草稿' }).click()
  await dialog.getByRole('heading', { name: '新建工单' }).waitFor()
  assert.equal(await dialog.getByLabel('工单标题', { exact: true }).inputValue(), '联动巡查 · 夜间进线过载')
  assert.equal(await selectField(dialog, '设备').inputValue(), '1号进线柜')
  assert.ok((await dialog.getByLabel('任务说明', { exact: true }).inputValue()).includes('进线电流'))
  await screenshot(page, 'automation-workorder-draft-1366.png')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  assert.ok(!new URL(page.url()).hash.includes('automationDraft'))
  assert.deepEqual(writes, [])
  await page.goto(base + '#/automation?execution=' + executionId)
  await page.getByRole('heading', { name: '内部工单草稿' }).waitFor()
  assert.equal((await read(page)).executions.filter(item => item.mode === 'auto').length, 1)
  await publish(135, 382)
  await publish(138, 383)
  assert.equal((await read(page)).executions.filter(item => item.mode === 'auto').length, 1)
  await publish(85, 395)
  await page.waitForFunction(() => {
    const model = JSON.parse(localStorage.getItem('huineng.automation.demo.v1:park:demo'))
    return model && model.latches[model.rules[0].id]?.active === false
  })
  await publish(129, 381)
  await page.waitForFunction(() => {
    const model = JSON.parse(localStorage.getItem('huineng.automation.demo.v1:park:demo'))
    return model?.executions.filter(item => item.mode === 'auto').length === 2
  })
  assert.equal((await read(page)).executions.filter(item => item.mode === 'auto').length, 2)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round', accent: 'teal' }))
  const drawer = page.getByRole('button', { name: '收起导航', exact: true })
  if (await drawer.isVisible()) await drawer.click()
  if (await toast.count()) await toast.first().locator('[data-notice-close]').click()
  await page.clock.runFor(400)
  await screenshot(page, 'automation-execution-390.png')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  await page.getByRole('button', { name: '规则', exact: true }).click()
  await row.getByRole('button', { name: '暂停', exact: true }).click()
  await row.getByText('已暂停', { exact: true }).waitFor()
  await row.getByRole('button', { name: '删除', exact: true }).click()
  await dialog.getByRole('button', { name: '确认删除' }).click()
  await page.getByText('暂无联动规则', { exact: true }).waitFor()
  assert.equal((await read(page)).executions.length, 3)

  auth = { mode: 'authenticated', canSetup: false, user: { id: 'isolated-viewer', username: 'viewer', name: '演示只读', administrator: false, permissions: ['alarms.view'], mustChangePassword: false } }
  await page.reload()
  await page.getByText('当前账号可查看本站点的本机记录。').waitFor()
  assert.equal(await page.getByRole('button', { name: '新建规则' }).count(), 0)
  await page.getByRole('button', { name: '执行记录' }).click()
  await page.getByText(/暂无执行记录/).waitFor()
  assert.deepEqual(writes, [])
  assert.deepEqual(errors, [])
  console.log('Automation integration verified in isolated Edge with mocked telemetry and accounts.')
} finally {
  await browser.close()
  await vite.close()
}
