// After building the enterprise UI, run node tests/station-report-browser.mjs.
// Only an ephemeral loopback service can receive writes from this suite.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { PDFDocument } from 'pdf-lib'
import { chooseField } from './select-fields.mjs'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const build = resolve(cwd, process.env.REPORT_BUILD || 'projects/enterprise-demo/build')
const screenshots = process.env.REPORT_SCREENSHOTS
if (screenshots) await mkdir(screenshots, { recursive: true })
const service = spawn('python', ['-B', '-X', 'utf8', '-u', '-c', `
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from datetime import date
import sys
import monitoring
from server import HuinengServer
with TemporaryDirectory() as directory:
    with HuinengServer(0, Path(directory) / "test.sqlite3", dist=Path(sys.argv[1])) as app:
        # Yesterday is the first of a month, so comparison must cross months.
        monitoring.now_ms = lambda: monitoring.day_start(date(2026, 2, 2)) + 12 * monitoring.HOUR
        Thread(target=app.serve_forever, daemon=True).start()
        print(app.server_port)
        try:
            input()
        finally:
            app.shutdown()
`, build], { cwd, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
const exit = once(service, 'exit')
const lines = createInterface({ input: service.stdout })
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const problems = []
let browser
let page
async function shot(name) {
  if (screenshots && page) await page.screenshot({ path: join(screenshots, name + '.png') })
}
async function download(name) {
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, '导出 ' + name).click()])
  return readFile(await download.path())
}
try {
  const [port] = await Promise.race([once(lines, 'line'), exit])
  assert.match(port, /^[0-9]+$/)
  const origin = 'http://127.0.0.1:' + port
  const url = origin + '/#/reports?view=station'
  const api = async query => {
    const res = await fetch(origin + '/api/report-archive' + query, { headers: { 'X-Role': 'operator' } })
    assert.equal(res.status, 200)
    return res.json()
  }
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  page = await browser.newPage({ viewport: { width: 1440, height: 950 }, timezoneId: 'America/New_York' })
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => problems.push(e.message))
  await page.route('**/*', route => {
    const target = new URL(route.request().url())
    if (target.origin !== origin) return route.abort()
    return route.continue()
  })
  await page.goto(url)
  await page.locator('.day-chart').waitFor()
  await shot('preview')
  const directory = await api('')
  assert.equal(directory.schedule.enabled, false)
  assert.equal(directory.items.length, 0)
  assert.equal(directory.maxDate, '2026-02-01')
  assert.equal(await page.locator('.hour-list tbody tr').count(), 24)
  assert.equal(await page.locator('.plot button').count(), 24)
  assert.match(await page.locator('.report-preview-heading').innerText(), /2026-02-01[\s\S]*待归档/)
  const csv = (await download('CSV')).toString('utf8')
  assert.match(csv, /预览/)
  assert.doesNotMatch(csv, /对比日/)
  assert.match(csv, /23:00 – 24:00/)
  const dialog = page.getByRole('dialog')
  await button(page, '归档计划').click()
  await dialog.locator('input[type=time]').fill('14:30')
  await dialog.getByLabel('每天归档前一日数据').check()
  // A slow or rejected submission cannot leave an invisible, stale dialog.
  const held = Promise.withResolvers()
  const received = Promise.withResolvers()
  await page.route('**/api/report-archive', async route => {
    if (route.request().method() !== 'PUT') return route.fallback()
    received.resolve()
    await held.promise
    return route.fulfill({ status: 409, json: { error: '计划已更新，请重试' } })
  }, { times: 1 })
  await button(dialog, '保存计划').click()
  await Promise.race([received.promise, page.waitForTimeout(3000)])
  try {
    await page.keyboard.press('Escape')
    assert.equal(await button(dialog, '关闭详情').isDisabled(), true)
  } finally { held.resolve() }
  await dialog.getByText('计划已更新，请重试').waitFor()
  await button(dialog, '放弃修改并刷新').click()
  await button(page, '归档计划').click()
  await dialog.locator('input[type=time]').fill('14:30')
  await dialog.getByLabel('每天归档前一日数据').check()
  await button(dialog, '保存计划').click()
  await page.getByText('定时归档已启用').waitFor()
  const plan = (await api('')).schedule
  assert.deepEqual([plan.enabled, plan.time, plan.pointId], [true, '14:30', 'in1.p'])
  await button(page, '归档本日').click()
  await button(dialog, '确认归档').click()
  await page.getByText('日报已保存到本站').waitFor()
  await page.locator('.report-preview-heading').getByText(/手工归档/).waitFor()
  const [item] = (await api('')).items
  assert.equal(item.status, 'ready')
  assert.equal(item.pointId, 'in1.p')
  const { report } = await api('?id=' + item.id)
  assert.equal(report.hours.length, 24)
  assert.equal(await button(page, '归档本日').count(), 0)
  await page.reload()
  await page.locator('.report-preview-heading').getByText(/手工归档/).waitFor()
  assert.match(await page.locator('.energy-toolbar').innerText(), /14:30/)
  await chooseField(page, '日报对比日期', '2026-01-31')
  await page.getByRole('columnheader', { name: '差值 (kWh)' }).waitFor()
  assert.match(await page.locator('.day-comparison').innerText(), /可比 24 \/ 24 时段/)
  assert.equal(await page.locator('.plot button i').count(), 48)
  await button(page, '平均功率').click()
  await page.locator('.plot button').nth(17).click()
  await page.locator('.hour-list tr[data-hour="17"].focused').waitFor()
  await page.waitForFunction(() => document.querySelector('.hour-list').scrollTop > 0)
  assert.match(await page.locator('.day-readout').innerText(), /17:00 – 18:00/)
  await page.getByLabel('仅看覆盖不足').check()
  assert.equal(await page.locator('.hour-list tbody tr').count(), report.hours.filter(h => h.coveredMs < 3600000).length)
  await page.getByLabel('仅看覆盖不足').uncheck()
  await button(page, '峰值功率').click()
  await button(page, '电量').click()
  const comparison = (await download('CSV')).toString('utf8')
  assert.match(comparison, /对比 2026-01-31/)
  assert.match(comparison, /差值 \(kWh\)/)
  assert.match(comparison, /可比 24 \/ 24 时段/)
  assert.equal(comparison.split(/\r?\n/).filter(line => line.includes(' – ')).length, 24)
  const pdf = await PDFDocument.load(await download('PDF'))
  assert.match(pdf.getTitle(), /站级日报.*2026-02-01.*in1.p/)
  assert.ok(pdf.getPageCount() >= 2)
  for (const width of [1440, 1280, 960, 390]) {
    await page.setViewportSize({ width, height: 950 })
    await page.locator('.station-reports').evaluate(el => { el.scrollTop = 0 })
    await page.waitForTimeout(200)
    await shot('compare-' + width)
    const overflow = await page.locator('.station-reports,.station-report-grid,.report-preview,.day-chart')
      .evaluateAll(elements => elements.filter(el => el.scrollWidth > el.clientWidth + 3).map(el => el.className))
    assert.deepEqual(overflow, [], '页面溢出 ' + width + 'px')
  }
  await page.setViewportSize({ width: 1440, height: 960 })
  await chooseField(page, '日报测点', 'out1.p')
  await page.locator('.report-preview-heading').getByText(/动力回路/).waitFor()
  assert.equal(await page.locator('.plot button i').count(), 24)
  await button(page, '归档计划').click()
  await dialog.getByLabel('每天归档前一日数据').uncheck()
  await button(dialog, '保存计划').click()
  await page.getByText('定时归档已关闭').waitFor()
  assert.equal((await api('')).schedule.enabled, false)
  await page.close()
  page = await browser.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => problems.push(e.message))
  await page.goto(url)
  await page.locator('.report-preview-heading').getByText(/手工归档/).waitFor()
  assert.deepEqual((await api('?id=' + item.id)).report, report)
  // Settings and the daily report share the same site plan. Selecting a
  // different point for inspection or opening a preview cannot alter it.
  const settings = origin + '/#/settings?tab=reports'
  await page.goto(settings)
  const panel = page.locator('.station-archive')
  await panel.locator('.coverage').waitFor()
  assert.equal(await panel.locator('.days button').count(), 6)
  assert.equal(await panel.locator('.coverage button').count(), 24)
  assert.match(await panel.innerText(), /未启用/)
  assert.match(await panel.innerText(), /已归档/)
  await panel.locator('.coverage button').nth(14).click()
  assert.match(await panel.locator('.legend').innerText(), /14:00 – 15:00/)
  await chooseField(panel, '查询归档测点', 'out1.p')
  await panel.locator('.coverage').waitFor()
  assert.match(await panel.innerText(), /历史预览/)
  assert.equal((await api('')).items.length, 1)
  assert.equal((await api('')).schedule.pointId, 'in1.p')
  const planDialog = page.getByRole('dialog')
  await button(panel, '调整计划').click()
  assert.ok(await button(planDialog, '保存计划').isDisabled())
  await chooseField(planDialog, '计划功率测点', 'out1.p')
  await planDialog.locator('input[type=time]').fill('16:00')
  await planDialog.getByLabel('每天归档前一日数据').check()
  await planDialog.getByText('有未保存的更改').waitFor()
  await page.waitForTimeout(350)
  await shot('settings-plan')
  await button(planDialog, '保存计划').click()
  await panel.getByText('待执行', { exact: true }).waitFor()
  const scheduled = (await api('')).schedule
  assert.deepEqual([scheduled.enabled, scheduled.time, scheduled.pointId], [true, '16:00', 'out1.p'])
  assert.equal(scheduled.firstRunAt, scheduled.nextRunAt)
  await chooseField(panel, '查询归档测点', 'in1.p')
  await panel.locator('.coverage').waitFor()
  for (const width of [1440, 1160, 820, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.waitForTimeout(160)
    await shot('settings-' + width)
    const spill = await page.locator('.station-archive,.archive-state,.days,.coverage,.paper-layout')
      .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.className))
    assert.deepEqual(spill, [], '报表设置溢出 ' + width + 'px')
  }
  await page.setViewportSize({ width: 1440, height: 960 })
  await panel.locator('.days button').nth(4).click()
  await panel.getByRole('link', { name: '预览与补报' }).click()
  await page.locator('.report-preview-heading').getByText(/2026-01-31/).waitFor()
  assert.match(await page.locator('.energy-toolbar').innerText(), /16:00.*out1.p/)
  await page.goto(settings)
  await button(panel, '调整计划').click()
  await planDialog.getByLabel('每天归档前一日数据').uncheck()
  await button(planDialog, '保存计划').click()
  await panel.getByText('未启用', { exact: true }).waitFor()
  assert.equal((await api('')).schedule.enabled, false)
  assert.deepEqual((await api('?id=' + item.id)).report, report)
  // Simulate read-only capabilities, an unavailable older backend and an
  // expired grant. Local PDF settings remain independent from site access.
  const endpoint = origin + '/api/report-archive'
  await page.route(endpoint, async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), canManage: false } })
  }, { times: 1 })
  await button(panel, '刷新状态').click()
  await panel.getByText('当前账号只读').waitFor()
  assert.equal(await button(panel, '调整计划').count(), 0)
  for (const [status, error] of [[403, '当前账号没有访问此功能的权限。'], [404, '当前项目未开放运行日报。']]) {
    await page.route(endpoint, route => route.fulfill({ status, json: { error } }), { times: 1 })
    await button(panel, '刷新状态').click()
    await panel.getByText(error).waitFor()
    assert.equal(await panel.locator('.coverage').count(), 0)
    assert.equal(await button(panel, '调整计划').count(), 0)
    await page.getByLabel('报表抬头').waitFor()
  }
  await button(panel, '刷新状态').click()
  await button(panel, '调整计划').waitFor()
  assert.deepEqual(problems, [])
  console.log('站级日报通过预览、计划、归档、跨月对比、趋势联动、CSV、PDF、重开、报表管理、只读与多尺寸检查。')
} catch (error) {
  await shot('error').catch(() => {})
  throw error
} finally {
  await browser?.close()
  if (service.exitCode == null) service.stdin.end('\n')
  await exit
}
