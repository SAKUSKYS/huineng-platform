import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = path.resolve(root, '.qa/glass-business')
const dist = path.resolve(root, process.env.HUINENG_TEST_DIST ?? 'dist')
await mkdir(output, { recursive: true })
const temporary = await mkdtemp(path.join(output, 'run-'))
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await chromium.launch({ executablePath: process.env.HUINENG_TEST_BROWSER || (existsSync(edge) ? edge : undefined) })
const command = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const server = spawn(command, ['-B', '-c', 'import sys; from server import HuinengServer; server = HuinengServer(0, sys.argv[1], dist=sys.argv[2]); print(f"http://127.0.0.1:{server.server_port}/", flush=True); server.serve_forever()',
  path.join(temporary, 'monitor.sqlite3'), dist], { cwd: root, env: { ...process.env, PYTHONUTF8: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
const lines = createInterface({ input: server.stdout })
const base = await Promise.race([once(lines, 'line').then(([line]) => line), once(server, 'exit').then(([code]) => {
  throw new Error('Test server exited ' + code)
})])
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/$/)

const errors = []
const commands = []
async function open(width, mode, accent) {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 780 }, reducedMotion: 'reduce' })
  await context.addInitScript(preferences => localStorage.setItem('huineng.appearance.v1', JSON.stringify(preferences)),
    { shape: 'glass', mode, accent, glassFrost: 'balanced', glassOpacity: 'balanced' })
  await context.route('**/*', route => {
    const request = route.request()
    if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/')) commands.push(request.url())
    return request.url().startsWith(base) ? route.continue() : route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  page.on('pageerror', error => errors.push(error.message))
  const now = Date.now()
  await page.route(base + 'api/alarms*', route => route.fulfill({ json: { source: 'simulation', events: [{
    id: 'glass-alarm', device: '一号进线', pointId: 'in1.p', message: '有功功率越限', level: 2, start: now - 120_000,
    end: now - 60_000, acknowledgedAt: now - 59_000, workOrderId: 'glass-work',
  }] } }))
  await page.route(base + 'api/workorders*', route => route.fulfill({ json: { devices: ['一号进线'], orders: [{
    id: 'glass-work', alarmId: 'glass-alarm', inspectionRecordId: null, device: '一号进线', title: '进线功率越限复查',
    description: '核对主进线负荷。', assignee: '园区值班员', priority: 'high', status: 'in_progress', alarmLevel: 2,
    createdAt: now - 120_000, updatedAt: now - 60_000, completedAt: null, completion: null, revision: 1,
  }] } }))
  return page
}

async function go(page, route, heading, width) {
  await page.goto(base + '#/' + route)
  await page.getByRole('heading', { level: 1, name: heading }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
}

const shot = (page, filename) => page.screenshot({ path: path.join(output, filename + '.png') })
const backdrop = page => page.locator('.business-page:visible').first().evaluate(page => getComputedStyle(page).backdropFilter)
const artwork = drawing => drawing.evaluate(element => ({ host: getComputedStyle(element).backgroundColor,
  colors: [...element.querySelectorAll('[data-item-id] [fill], [data-item-id] [stroke], [data-wire-id] polyline')]
    .slice(0, 32).map(child => [getComputedStyle(child).fill, getComputedStyle(child).stroke]),
}))

async function contrast(table, minimum = 4.5) {
  const measure = await table.locator('thead th').first().evaluate(cell => {
    const css = getComputedStyle(cell)
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    const rgba = color => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
      return [...context.getImageData(0, 0, 1, 1).data]
    }
    const luminance = rgb => rgb.slice(0, 3).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
      .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
    const background = rgba(css.backgroundColor)
    const light = [luminance(rgba(css.color)), luminance(background)].sort((left, right) => right - left)
    return { ratio: (light[0] + .05) / (light[1] + .05), alpha: background[3] }
  })
  assert.equal(measure.alpha, 255)
  assert.ok(measure.ratio >= minimum, 'Table header contrast ' + measure.ratio)
}

try {
  const desktop = await open(1366, 'dark', 'blue')
  await go(desktop, 'station-monitoring', '站房监测', 1366)
  await desktop.locator('.station-monitor-table tbody tr').first().waitFor()
  assert.equal(await backdrop(desktop), 'blur(16px)')
  assert.equal(await desktop.locator('.station-monitor-panel').first().evaluate(element => getComputedStyle(element).backdropFilter), 'none')
  await contrast(desktop.locator('.station-monitor-table'))
  await shot(desktop, '站房监测-深色-1366')
  await go(desktop, 'asset-management', '资产管理', 1366)
  await desktop.locator('.asset-register-table tbody tr').first().waitFor()
  await contrast(desktop.locator('.asset-register-table'))
  await shot(desktop, '资产台账-深色-1366')
  await go(desktop, 'devices', '设备台账', 1366)
  await desktop.locator('.device-list tbody tr').first().waitFor()
  await shot(desktop, '设备台账-深色-1366')
  await go(desktop, 'daily', '用电日报', 1366)
  const daily = desktop.locator('.daily-table')
  await daily.waitFor()
  assert.equal(await daily.locator('thead th').first().evaluate(element => getComputedStyle(element).position), 'sticky')
  assert.equal(await daily.locator('tbody th').first().evaluate(element => getComputedStyle(element).position), 'sticky')
  await contrast(daily)
  for (const mode of ['dark', 'light']) {
    for (const accent of ['blue', 'teal', 'emerald', 'purple', 'amber', 'rose']) {
      await desktop.evaluate(preferences => window.huinengAppearance.write(preferences), { accent, mode })
      await contrast(daily)
    }
  }
  await shot(desktop, '用电日报-浅色-1366')
  await go(desktop, 'power-quality', '电能质量', 1366)
  await desktop.locator('.pq-trend-plot').waitFor()
  await shot(desktop, '电能质量-浅色-1366')
  await go(desktop, 'solar-analysis', '光伏分析', 1366)
  await desktop.locator('.solar-chart').waitFor()
  await desktop.evaluate(() => window.huinengAppearance.write({ mode: 'dark', accent: 'teal', glassFrost: 'high', glassOpacity: 'clear' }))
  assert.equal(await backdrop(desktop), 'blur(25px)')
  const clear = await desktop.locator('.solar-surface').first().evaluate(element => getComputedStyle(element).backgroundColor)
  await desktop.evaluate(() => window.huinengAppearance.write({ glassFrost: 'low', glassOpacity: 'solid' }))
  assert.equal(await backdrop(desktop), 'blur(8px)')
  assert.notEqual(await desktop.locator('.solar-surface').first().evaluate(element => getComputedStyle(element).backgroundColor), clear)
  await desktop.evaluate(() => window.huinengAppearance.write({ glassFrost: 'balanced', glassOpacity: 'balanced' }))
  await shot(desktop, '光伏分析-深色-1366')
  const devtools = await desktop.context().newCDPSession(desktop)
  await devtools.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
  assert.equal(await backdrop(desktop), 'none')
  await devtools.send('Emulation.setEmulatedMedia', { media: 'print', features: [] })
  assert.equal(await backdrop(desktop), 'none')
  await devtools.send('Emulation.setEmulatedMedia', { media: 'screen', features: [] })

  await desktop.goto(base + '#/live')
  const drawing = desktop.getByRole('group', { name: '配电一次图画布' })
  await drawing.locator('[data-item-id]').first().waitFor()
  const glassArtwork = await artwork(drawing)
  await shot(desktop, '一次接线图-深色-1366')
  await desktop.evaluate(() => window.huinengAppearance.write({ shape: 'square' }))
  assert.deepEqual(await artwork(drawing), glassArtwork)
  await desktop.evaluate(() => window.huinengAppearance.write({ shape: 'glass' }))
  await desktop.goto(base + '#/editor')
  await drawing.locator('[data-item-id]').first().waitFor()
  await shot(desktop, '组态工作台-深色-1366')
  await desktop.goto(base + '#/screen')
  await desktop.getByRole('heading', { level: 1, name: /配电监控大屏/ }).waitFor()
  await shot(desktop, '监控大屏-深色-1366')

  await go(desktop, 'alarms', '告警中心', 1366)
  await desktop.locator('.alarm-table tbody tr').first().waitFor()
  await contrast(desktop.locator('.alarm-table'))
  assert.ok(await desktop.locator('.alarm-filters').evaluate(element => parseFloat(getComputedStyle(element).borderTopLeftRadius) > 0))
  await shot(desktop, '告警中心-深色-1366')
  await go(desktop, 'workorders', '工单中心', 1366)
  await desktop.locator('.work-table tbody tr').first().waitFor()
  await contrast(desktop.locator('.work-table'))
  await shot(desktop, '工单中心-深色-1366')
  await go(desktop, 'product-models', '产品模型', 1366)
  await desktop.getByRole('heading', { name: '型号目录' }).waitFor()
  await shot(desktop, '型号目录-深色-1366')

  const mobile = await open(390, 'light', 'purple')
  await go(mobile, 'asset-management', '资产管理', 390)
  await mobile.locator('.asset-register-table tbody tr').first().waitFor()
  await shot(mobile, '资产台账-浅色-390')
  await go(mobile, 'station-monitoring', '站房监测', 390)
  await mobile.locator('.station-monitor-table tbody tr').first().waitFor()
  await contrast(mobile.locator('.station-monitor-table'))
  await shot(mobile, '站房监测-浅色-390')
  await go(mobile, 'solar-analysis', '光伏分析', 390)
  await mobile.locator('.solar-chart').waitFor()
  await shot(mobile, '光伏分析-浅色-390')
  await go(mobile, 'alarms', '告警中心', 390)
  const alarms = mobile.locator('.alarm-table-scroll')
  await alarms.waitFor()
  assert.ok(await alarms.evaluate(element => element.scrollWidth > element.clientWidth && element.clientWidth < innerWidth))
  await shot(mobile, '告警中心-浅色-390')
  await go(mobile, 'workorders?new=1', '工单中心', 390)
  const dialog = mobile.getByRole('dialog', { name: '新建工单' })
  await dialog.waitFor()
  const bounds = await dialog.boundingBox()
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390)
  assert.notEqual(await dialog.evaluate(element => getComputedStyle(element).backdropFilter), 'none')
  await shot(mobile, '工单弹层-浅色-390')
  await dialog.getByRole('button', { name: '关闭详情' }).click()
  await dialog.waitFor({ state: 'detached' })
  await go(mobile, 'product-models', '产品模型', 390)
  await mobile.getByRole('heading', { name: '型号目录' }).waitFor()
  await shot(mobile, '型号目录-浅色-390')
  assert.deepEqual(commands, [])
  assert.deepEqual(errors, [])
  console.log('玻璃业务页 Edge 回归通过（390/1366、对比度、粘性表头、透明降级、打印、一次图颜色）。')
} finally {
  await browser.close()
  lines.close()
  server.kill()
}
