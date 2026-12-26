import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { openTemporarySite } from './customer-tools.mjs'
import { chooseField } from './select-fields.mjs'

const local = 'http://127.0.0.1:18731'
const provider = 'http://127.0.0.1:18732'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const tab = (page, name) => page.getByRole('tab', { name, exact: true })
const linked = local + '/#/power-quality?mode=site&site=LOCAL-PARK-01&device=LOCAL-PARK-DEV-IN1&model=YQK-9200'

async function csv(page, scope) {
  const ready = page.waitForEvent('download')
  await button(scope, '导出 CSV').click()
  const download = await ready
  return { name: download.suggestedFilename(), text: await readFile(await download.path(), 'utf8') }
}

export async function testPowerQualityReports(browser, server, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 850 }, reducedMotion: 'reduce' })
  await openTemporarySite(context, server)
  await context.route(`${provider}/**`, async route => { const response = await route.fetch(); await route.fulfill({ response }) })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  const history = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    const address = new URL(request.url())
    if (address.pathname === '/api/history') history.push(address.searchParams.get('point'))
  })
  try {
    await page.goto(local + '/#/power-quality?tab=harmonics')
    const harmonics = page.getByRole('region', { name: '谐波报表', exact: true })
    await harmonics.waitFor()
    const orders = harmonics.getByRole('region', { name: '分次谐波统计', exact: true })
    assert.equal(await orders.locator('tbody tr').count(), 24)
    assert.match(await harmonics.innerText(), /1,431 \/ 1,440.*99\.4%/)
    await button(harmonics, '电流谐波').click()
    await chooseField(harmonics, '谐波报告相别', 'C')
    await chooseField(harmonics, '谐波次数范围', '50')
    assert.equal(await orders.locator('tbody tr').count(), 49)
    await button(orders, '13 次').click()
    await harmonics.locator('[data-series="harmonic-13"] path').first().waitFor()
    assert.ok(await harmonics.locator('[data-series="harmonic-13"] path').count() > 1, '缺测应断开次数趋势')
    const report = await csv(page, harmonics)
    assert.match(report.name, /波形回放.*谐波报表/)
    assert.equal(report.text.trimEnd().split(/\r?\n/).length, 51)
    assert.match(report.text, /P95/)
    assert.match(report.text, /电流谐波.*"C",13/)
    await screenshot(page, 'pq-harmonic-report-1366.png')

    const slider = page.getByRole('slider', { name: '回放定位' })
    await slider.evaluate(element => { element.valueAsNumber = 199; element.dispatchEvent(new Event('input', { bubbles: true })) })
    await button(harmonics, '近 1 小时').click()
    assert.match(await harmonics.innerText(), /52 \/ 60.*86\.7%/)
    await tab(page, '三相不平衡').click()
    const imbalance = page.getByRole('region', { name: '三相不平衡分析', exact: true })
    await imbalance.locator('[data-series="voltageUnbalance"] path').first().waitFor()
    await imbalance.getByRole('region', { name: '不平衡指标汇总' }).getByText('电压负序/正序', { exact: true }).waitFor()
    assert.match(await imbalance.innerText(), /52 \/ 60/)
    const phase = imbalance.getByRole('region', { name: '相量参考读数' })
    assert.deepEqual(await phase.locator('tbody td').allTextContents(), Array(6).fill('—'))
    const phaseCsv = await csv(page, imbalance)
    assert.match(phaseCsv.text, /电压负序\/正序.*电流负序\/正序/)
    await screenshot(page, 'pq-imbalance-1366.png')

    await tab(page, '周期评估').click()
    const assessment = page.getByRole('region', { name: '周期评估报告', exact: true })
    await button(assessment, '全天回放').click()
    const summary = assessment.getByRole('region', { name: '周期评估统计', exact: true })
    assert.equal(await summary.locator('tbody tr').count(), 8)
    assert.match(await summary.getByRole('row', { name: /频率/ }).innerText(), /1,431 \/ 1,440/)
    assert.equal(await assessment.locator('.pq-advanced-events li').count(), 4)
    await page.evaluate(() => { window.print = () => { window.printedReport = true } })
    await button(assessment, '打印报告').click()
    assert.equal(await page.evaluate(() => window.printedReport), true)
    await page.emulateMedia({ media: 'print' })
    assert.equal(await page.getByRole('navigation', { name: '业务导航' }).isVisible(), false)
    assert.equal(await summary.isVisible(), true)
    assert.equal(await button(assessment, '打印报告').isVisible(), false)
    await screenshot(page, 'pq-assessment-print.png')
    const pdf = await page.pdf({ printBackground: true })
    assert.match(pdf.subarray(0, 8).toString(), /^%PDF/)
    await page.emulateMedia({ media: 'screen' })
    await screenshot(page, 'pq-assessment-1366.png')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(page, 'pq-assessment-light-390.png')
    await page.evaluate(() => window.huinengAppearance.write({ mode: 'dark', shape: 'flat' }))
    await tab(page, '谐波报表').click()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(page, 'pq-harmonic-report-dark-flat-390.png')
    assert.deepEqual(history, [], 'replay never requests station history')

    await page.setViewportSize({ width: 1366, height: 850 })
    await page.goto(linked + '&tab=imbalance')
    const site = page.locator('[data-pq-mode="site"]')
    await site.getByText('已关联本机采集源', { exact: true }).waitFor()
    await site.getByRole('region', { name: '不平衡指标汇总' }).getByText('相电流最大偏差率', { exact: true }).waitFor()
    assert.ok(history.includes('in1.ia') && history.includes('in1.ib') && history.includes('in1.ic'))
    assert.equal(await site.locator('[data-series="voltageUnbalance"]').count(), 0)
    await screenshot(page, 'pq-site-imbalance-1366.png')
    await tab(site, '谐波报表').click()
    await site.getByText('本站点尚未采集分次谐波和 THD。', { exact: true }).waitFor()
    assert.equal(await button(site, '导出 CSV').isDisabled(), true)
    await tab(site, '周期评估').click()
    await site.getByRole('row', { name: /电压 THD.*未采集/ }).waitFor()
    await page.goto(local + '/#/power-quality?mode=site&tab=assessment')
    await page.getByText('当前没有可用于评估的站点采样。', { exact: true }).waitFor()
    assert.equal(await button(page, '导出 CSV').isDisabled(), true)
    assert.deepEqual(errors, [])
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
}
