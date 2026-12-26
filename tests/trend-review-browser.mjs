// vite build --outDir .qa/trend-build && node tests/trend-review-browser.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, mkdir } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const build = resolve(process.env.TREND_BUILD || '.qa/trend-build')
const service = spawn('python', ['-B','-X','utf8','-u','-c',`
from server import HuinengServer
from tempfile import TemporaryDirectory
from pathlib import Path
from threading import Thread
import sys
with TemporaryDirectory() as directory:
    with HuinengServer(0, Path(directory) / "test.sqlite3", dist=Path(sys.argv[1])) as app:
        Thread(target=app.serve_forever, daemon=True).start()
        print(app.server_port)
        try:
            input()
        finally:
            app.shutdown()
`, build], { stdio: ['pipe','pipe','inherit'], windowsHide: true })
const exit = once(service, 'exit')
const port = createInterface({ input: service.stdout })
let browser
try {
  const [num] = await Promise.race([once(port,'line'), exit])
  assert.match(num, /^\d+$/)
  const base = 'http://127.0.0.1:' + num
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce', timezoneId: 'America/New_York' })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const req = route.request()
    if (new URL(req.url()).origin !== base || req.method() !== 'GET') return route.abort()
    return route.continue()
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const shot = async name => {
    if (!process.env.TREND_SHOTS) return
    await mkdir(process.env.TREND_SHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.TREND_SHOTS, name + '.png') })
  }
  const summary = page.locator('.compare-stat-list li')
  const chart = page.locator('.comparison-plot')
  const query = () => new URLSearchParams(page.url().split('?')[1])
  const download = async name => {
    const [d] = await Promise.all([page.waitForEvent('download'),button(name).click()])
    return readFile(await d.path(),'utf8')
  }
  const hour = 3600000
  await page.goto(base + '/#/daily')
  await button('前一天').click()
  await page.locator('.daily-table tbody tr').first().waitFor()
  await page.getByRole('button', {name:/00:00 用电明细/}).first().click()
  assert.equal(await page.locator('.mix button[aria-pressed=true]').first().innerText(), '00:00')
  assert.match(await download('导出 CSV'),/23:00（kWh）/)
  await shot('daily')
  await page.locator('.mix .branch').first().click()
  await button('峰值').click()
  assert.match(await download('导出 CSV'),/23:00（kW）/)
  await page.locator('.profile-bars button').nth(15).click()
  assert.match(await page.locator('.daily-detail').innerText(),/15:00/)
  await page.locator('.daily-detail a').click()
  await page.locator('.comparison-reference').waitFor()
  assert.equal(+query().get('to') - query().get('from'),hour)
  await page.goto(base + '/#/reports')
  await page.locator('.report-table tbody tr').first().waitFor()
  await button('按估算用电量排序').click()
  await page.locator('.report-table tbody tr').nth(1).getByRole('button').click()
  await shot('reports')
  const circuit = query().get('preview')
  await button('展开逐时明细').click()
  await page.locator('.report-table tbody tr').nth(21).waitFor()
  await page.locator('.profile-bars button').nth(1).click()
  await page.locator('.report-table tr.active').waitFor()
  const reportCsv = await download('导出 CSV')
  assert.ok(reportCsv.includes(circuit))
  assert.equal(reportCsv.trim().split('\r\n').length,await page.locator('.report-table tbody tr').count()+1)
  await shot('drill')
  await page.locator('.energy-chart-footer a').last().click()
  await page.locator('.energy-bar-button').first().waitFor()
  assert.equal(query().get('point'),circuit)
  await page.locator('.energy-bar-button').first().click()
  assert.equal(await page.locator('.energy-detail-table tbody tr').last().getByRole('button').getAttribute('aria-pressed'),'true')
  await shot('energy')
  await button('平均负荷').click()
  assert.equal(await page.locator('.chart-unit').innerText(),'kW')
  assert.match(await download('导出 CSV'),/支路共同有效时段/)
  await page.setViewportSize({width:390,height:844})
  for (const [route, selector] of [['daily','.daily-detail'],['reports','.profile-bars'],['energy','.energy-bar-grid']]) {
    await page.goto(base + '/#/' + route)
    await page.locator(selector).first().waitFor()
    await shot(route+'-mobile')
    assert.equal(await page.locator('main.energy-view').evaluate(el=>el.scrollWidth-el.clientWidth),0, route)
  }
  await page.setViewportSize({width:1366,height:768})
  console.log('Daily, standard report and energy analysis OK')

  const mark = Date.now() - 15 * hour
  await page.goto(base + '/#/history?point=out1.p&hours=24&at=' + mark)
  await page.locator('.trend-plot .trace').first().waitFor()
  await page.locator('.comparison-reference').waitFor()
  await shot('history')
  const box = await chart.boundingBox()
  await page.mouse.move(box.x + box.width * .58, box.y + box.height * .45)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .35, box.y + box.height * .5, {steps: 6})
  await page.mouse.up()
  const pan = page.getByRole('slider', { name: '移动可视时间窗' })
  await pan.waitFor()
  const start = +query().get('from'), end = +query().get('to')
  assert.ok(end > start && end - start < 8 * hour)
  await button('定位最高值 out1.p').click()
  await page.locator('.details tr.current').waitFor()
  const csv = await download('导出采样点 CSV')
  assert.ok(csv.startsWith('\uFEFF') && csv.includes('out1.p') && csv.includes('北京'))
  const rows = csv.trim().split('\r\n').slice(1)
  assert.ok(rows.length > 5 && rows.length < 130)
  const peak = Math.max(...rows.map(r=>Number(r.split(',').at(-1))))
  assert.equal(+await page.locator('.details tr.current td').last().innerText(),peak)
  await shot('selected')
  await page.getByRole('link',{name:'加入曲线对比'}).click()
  await summary.nth(1).waitFor()
  assert.equal(+query().get('from'), start)
  await shot('compare')
  const id = await summary.nth(1).getAttribute('data-id')
  await button('设为基准 ' + id).click()
  await button('定位最大绝对差 out1.p').click()
  const diff = await download('导出采样点 CSV')
  assert.ok(diff.includes('out1.p − ' + id))
  await button('显示完整范围').click()
  await button('放大').click()
  await pan.waitFor()
  await button('精查 1 小时').click()
  await page.waitForURL(/hours=1&/)
  await summary.nth(1).waitFor()
  assert.ok(+query().get('end') < Date.now() - 5 * hour)
  await button('回到最近').click()
  await summary.nth(1).waitFor()
  await page.goto(base + '/#/compare')
  await summary.nth(2).waitFor()
  await shot('compare-default')
  await page.locator('.compare-legend button').first().click()
  assert.equal(await summary.count(), 2)
  await chart.focus()
  await chart.press('ArrowLeft')
  await chart.getByRole('status').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(()=>{document.documentElement.dataset.theme='light';document.documentElement.dataset.shape='round'})
  await shot('compare-mobile')
  assert.equal(await page.locator('.compare-page').evaluate(e=>e.scrollWidth - e.clientWidth),0)
  // Explicit gaps, real zeroes and timestamps 1 ms apart must remain distinguishable.
  await page.route('**/api/history?*', route => {
    const point = new URL(route.request().url()).searchParams.get('point')
    const values = point === 'in1.p'
      ? [[0,0],[1000,null],[2000,2],[3000,1.0001]]
      : [[0,1],[1000,100],[2001,200],[3000,1.0003]]
    return route.fulfill({ json: { point, source:'ingest', unit:'kW',
      samples: values.map(([t,value])=>({time:mark+t,value})) } })
  })
  await page.goto(base + '/#/compare?points=in1.p,out1.p&hours=1')
  await button('定位最大绝对差 out1.p').waitFor()
  assert.match(await button('定位最大绝对差 out1.p').innerText(), /2 对同刻值/)
  await button('定位最大绝对差 out1.p').click()
  const data = (await download('导出采样点 CSV')).trim().split('\r\n')
  assert.equal(data.length,6)
  assert.match(data[1], /,0,1,1$/)
  assert.match(data[2], /,"缺测",100,$/)
  assert.match(data[3], /,2,,$/)
  assert.match(data[4], /,,200,$/)
  assert.match(data[5], /,1.0001,1.0003,0.0002$/)
  await button('分段统计').click()
  const sections = await download('导出分段 CSV')
  assert.match(sections,/in1.p/)
  assert.deepEqual(errors,[])
  console.log('Trend review OK')
} finally {
  await browser?.close()
  service.stdin.end('\n')
  await exit
}
