// Run after npm.cmd run build:enterprise. All browser requests use local fixtures.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const root = process.env.REPORT_BUILD || 'projects/enterprise-demo/build'
const output = process.env.REPORT_PDFS
const origin = 'http://127.0.0.1:18731'
const now = Date.parse('2026-12-17T12:00:00+08:00')
const points = [['in1.p', '1号进线'], ['out2.p', '2号出线'], ['pv1.p', '逆变器'], ['ess1.p', '储能系统']].map(
  ([id, device]) => ({ id, device, unit: 'kW', name: '有功功率', quality: 'good', value: 50, time: now }))
const browser = await chromium.launch({ channel: 'msedge' })
const page = await browser.newPage({ timezoneId: 'Asia/Shanghai', acceptDownloads: true })
const problems = []
const pdfAssets = []
page.on('pageerror', error => problems.push(error.message))
page.setDefaultTimeout(10000)
await page.clock.setFixedTime(now)
await page.route('**/*', route => {
  const url = new URL(route.request().url())
  const path = url.pathname
  if (url.origin !== origin) return route.abort()
  if (path.startsWith('/assets/reportPdf-') || path.endsWith('.ttf')) pdfAssets.push(path)
  if (!path.startsWith('/api/')) return route.fulfill({ path: join(root, path === '/' ? 'index.html' : path) })
  if (path === '/api/session') return route.fulfill({ json: { mode: 'demo', serviceTicketsDemo: false } })
  if (path === '/api/telemetry') return route.fulfill({ json: { timestamp: now, scenario: 'normal', points,
    source: 'simulation', delivery: { sentAt: now, connected: true, mode: 'simulation', gatewayId: 'test', staleMs: 8000 } } })
  if (path === '/api/energy-history') return route.fulfill({ json: { source: 'simulation',
    samples: Array.from({ length: 97 }, (_, i) => ({ timestamp: now - (96 - i) * 900000, batteryKw: i % 2 ? -20 : 15, soc: 48 })) } })
  if (path === '/api/history') {
    const point = url.searchParams.get('point')
    if (point === 'out2.p') return route.fulfill({ status: 503, json: {} })
    const hours = Number(url.searchParams.get('hours'))
    const stepMs = url.searchParams.has('resolution') ? 300000 : ({ 1: 10000, 6: 60000, 24: 240000, 168: 1440000 })[hours]
    const samples = Array.from({ length: hours * 3600000 / stepMs + 1 }, (_, index) => {
      const time = now - hours * 3600000 + index * stepMs
      return { time, value: time >= now - 2 * 3600000 && time <= now - 3600000 ? null : index % 13 }
    })
    return route.fulfill({ json: { point, unit: point === 'pv1.irr' ? 'W/m²' : 'kW', source: 'simulation', transport: 'push', stepMs, samples } })
  }
  return route.fulfill({ json: {} })
})
async function check(name, title, minPages = 1) {
  const button = page.getByRole('button', { name: '导出 PDF', exact: true })
  await button.waitFor()
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()])
  assert.match(file.suggestedFilename(), /\.pdf$/)
  const pdf = await PDFDocument.load(await readFile(await file.path()))
  assert.ok(pdf.getPageCount() >= minPages)
  assert.match(pdf.getTitle(), title)
  assert.ok(pdf.getPages().every(p => p.getWidth() > p.getHeight()))
  if (output) await file.saveAs(join(output, name + '.pdf'))
  console.log(name, pdf.getPageCount(), file.suggestedFilename())
  return pdf.getPageCount()
}
try {
  await page.goto(origin + '/#/reports?point=in1.p')
  await page.locator('.report-table').waitFor()
  assert.deepEqual(pdfAssets, [], 'PDF engine and font must not load before export')
  await check('standard', /运行报表/, 2)
  assert.ok(pdfAssets.some(path => path.endsWith('.ttf')))
  await page.goto(origin + '/#/reports?view=custom')
  const panel = page.locator('.custom-report')
  await page.locator('.custom-report-result').waitFor()
  for (const field of await panel.locator('fieldset input').all()) await field.check()
  await chooseField(panel, '聚合粒度', 'hour')
  await panel.getByLabel('起始时间', { exact: true }).fill('2026-12-16T12:00')
  await panel.getByRole('button', { name: '生成报表' }).click()
  await panel.getByText('读取失败', { exact: true }).first().waitFor()
  await panel.getByText('缺测', { exact: true }).first().waitFor()
  await check('custom', /自定义运行报表/, 2)
  await page.getByRole('link', { name: '日月报表' }).click()
  const calendar = page.locator('.calendar-report')
  const rows = calendar.locator('tbody tr')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 24)
  assert.match(await rows.last().innerText(), /24:00.*未来时段/)
  await chooseField(calendar, '统计取值', 'difference')
  assert.equal(await rows.nth(10).locator('td').first().innerText(), '—')
  assert.match(await rows.nth(10).innerText(), /缺测/)
  await check('calendar-day', /运行日报.*差值/, 2)
  await calendar.getByRole('button', { name: '月报', exact: true }).click()
  assert.equal(await rows.count(), 31)
  assert.match(await rows.first().innerText(), /超出 7 天/)
  assert.match(await rows.last().innerText(), /未来时段/)
  assert.equal(await check('calendar-month', /运行月报.*最大值/), 2, '31 天单行月报应完整排在两页内')
  const [csv] = await Promise.all([page.waitForEvent('download'), calendar.getByRole('button', { name: '导出 CSV' }).click()])
  const lines = (await readFile(await csv.path(), 'utf8')).trimEnd().split('\r\n')
  assert.equal(lines.length, 32)
  assert.match(lines[0], /最大值/)
  assert.match(lines[15], /"2026-12-15",12,/)
  assert.match(lines[31], /"2026-12-31",+"未来时段"$/)
  await chooseField(calendar, '统计取值', 'difference')
  assert.equal(await check('calendar-month-difference', /运行月报.*差值/), 2, '差值月报使用较大字号，31 天也应排在两页内')
  await calendar.getByLabel('报表月份').fill('2026-10')
  assert.equal(await calendar.getByRole('button', { name: '导出 CSV' }).isDisabled(), true)
  await calendar.getByLabel('报表月份').fill('2026-12')
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await calendar.evaluate(node => node.scrollWidth <= node.clientWidth))
  await page.setViewportSize({ width: 1280, height: 720 })
  await chooseField(calendar, '报表测点', 'out2.p')
  await calendar.getByText(/历史读取失败/).waitFor()
  assert.equal(await rows.count(), 0)
  await page.getByRole('link', { name: '标准报表' }).click()
  await page.locator('.energy-report .report-table').waitFor()
  await page.goto(origin + '/#/daily')
  await check('daily', /用电日报/, 2)
  await page.goto(origin + '/#/solar-analysis')
  await check('pv', /光伏发电/)
  await page.goto(origin + '/#/storage-analysis')
  await check('storage', /储能峰谷收益/)
  assert.deepEqual(problems, [])
} catch (e) {
  console.error(problems, (await page.locator('body').innerText()).slice(-600))
  throw e
} finally {
  await browser.close()
}
