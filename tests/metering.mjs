import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const vite = await createServer({ optimizeDeps: { entries: ['index.html'] }, cacheDir: '../../node_modules/.vite-metering',
  server: { host: '127.0.0.1', port: 18768, hmr: false } })
await vite.listen()
const origin = new URL(vite.resolvedUrls.local[0]).origin
const browser = await chromium.launch({ channel: 'msedge' })
const screenshots = process.env.HUINENG_TEST_SCREENSHOTS
const clock = new Date('2026-12-17T01:00:00Z')
const errors = []
const exact = name => ({ name, exact: true })
const button = (scope, name) => scope.getByRole('button', exact(name))
const dialog = (page, name) => page.getByRole('dialog', exact(name))
const heading = (page, name) => page.getByRole('heading', exact(name))
const text = (page, label) => page.getByText(label, exact(label)).waitFor()
const main = page => page.locator('.metering-page')
const mode = { mode: 'demo', canSetup: true, user: null }
const formal = { mode: 'authenticated', canSetup: false, user: { id: 'metering-staff', username: 'metering-staff', name: '计量查看员', administrator: false,
  siteScope: ['@current-station'], permissions: ['analysis.view'], mustChangePassword: false } }

async function visit({ width = 1366, height = 900, theme = 'dark', session = mode, query = '' } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.stack || error.message))
  await page.clock.setFixedTime(clock)
  await page.addInitScript(theme => localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode: theme, accent: 'blue', shape: 'flat' })), theme)
  const measurements = []
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/session') return route.fulfill({ json: session })
    if (path === '/api/telemetry') return route.fulfill({ json: { timestamp: clock.getTime(), scenario: 'normal', points: [] } })
    if (path.startsWith('/api/metering')) {
      measurements.push(route.request().method())
      return route.fulfill({ json: { siteId: '@current-station', version: 1, revision: 0, meters: [], readings: [], bills: [] } })
    }
    return route.fulfill({ json: {} })
  })
  await page.goto(`${origin}/#/metering${query}`)
  return { page, measurements }
}

async function savedBook(page, site) {
  return page.evaluate(site => JSON.parse(localStorage.getItem('huineng.metering.demo.v1.' + encodeURIComponent(site))), site)
}

async function capture(page, name) { if (screenshots) await page.screenshot({ path: join(screenshots, name) }) }

try {
  const { page, measurements } = await visit()
  await heading(page, '用能计量').waitFor()
  await text(page, '本机抄表')
  const bottom = Number((await page.locator('.metering-metrics dd').nth(2).innerText()).match(/[\d,.]+/)[0].replaceAll(',', ''))
  assert.ok(bottom > 0)
  await capture(page, 'metering-readings-1366.png')
  await button(page, '录入抄表').click()
  const reading = dialog(page, '录入抄表')
  const timelabel = '抄表时刻（北京时间）'
  await reading.getByLabel(timelabel, exact(timelabel)).fill('2026-12-17T08:00')
  await reading.getByLabel('表底（kWh）', exact('表底（kWh）')).fill('1e4')
  await button(reading, '保存记录').click()
  await text(page, '请填写有效时刻和最多三位小数的表底。')
  await reading.getByLabel('表底（kWh）', exact('表底（kWh）')).fill(String(bottom + 35.125))
  await button(reading, '保存记录').click()
  await text(page, '抄表已保存。')
  const bookAfterReading = await savedBook(page, 'LOCAL-PARK-01')
  const currentReading = bookAfterReading.readings.at(-1)
  assert.equal(currentReading.at, Date.parse('2026-12-17T08:00:00+08:00'))
  assert.equal(currentReading.bottom, Math.round((bottom + 35.125) * 1000))

  await button(page, '登记换表').click()
  const replacement = dialog(page, '登记换表')
  await replacement.getByLabel(timelabel, exact(timelabel)).fill('2026-12-17T08:30')
  await replacement.getByLabel('旧表终值（kWh）', exact('旧表终值（kWh）')).fill(String(bottom + 35.25))
  await replacement.getByLabel('新表起值（kWh）', exact('新表起值（kWh）')).fill('125.5')
  await replacement.getByLabel('新表倍率', exact('新表倍率')).fill('2.5')
  await replacement.getByLabel('新表编号', exact('新表编号')).fill('E-REPLACED')
  await replacement.getByLabel('换表说明', exact('换表说明')).fill('更换总表，供回归使用')
  await button(replacement, '保存记录').click()
  await text(page, '换表已登记。')
  assert.match(await page.locator('.metering-metrics').innerText(), /E-REPLACED.*×2\.5.*125\.5/s)
  assert.equal((await savedBook(page, 'LOCAL-PARK-01')).readings.at(-1).replacement.multiplier, 2500)

  await button(page, '录入抄表').click()
  await reading.getByLabel(timelabel, exact(timelabel)).fill('2026-12-17T08:45')
  await reading.getByLabel('表底（kWh）', exact('表底（kWh）')).fill('400000')
  await button(reading, '保存记录').click()
  await text(page, '增量高于预设用量上限，请复核并填写异常说明。')
  await reading.getByLabel('备注', exact('备注')).fill('样例异常，已对照纸质记录')
  await reading.getByRole('checkbox', exact('已核对异常读数')).check()
  await button(reading, '保存记录').click()
  await text(page, '异常已备注')

  await button(page, '账期汇总').click()
  assert.equal(await page.locator('.metering-table tbody tr').count(), 3)
  await page.getByText('已核算', exact('已核算')).first().waitFor()
  await capture(page, 'metering-totals-1366.png')
  await button(page, '损耗分析').click()
  await heading(page, '同边界损耗').waitFor()
  assert.equal(await page.locator('.metering-balance dd').count(), 4)
  await button(page, '账单归档').click()
  await button(page, '生成账单').click()
  const invoice = dialog(page, '确认归档账单')
  await invoice.getByLabel('单价（元/kWh）', exact('单价（元/kWh）')).fill('0.8123')
  assert.match(await invoice.locator('.metering-bill-preview').innerText(), /[\d,.]+ 元/)
  await button(invoice, '归档账单').click()
  await text(page, '账单已归档。')
  assert.equal(await button(page, '生成账单').isDisabled(), true)
  const download = page.waitForEvent('download')
  await button(page, '导出 CSV').click()
  const invoiceExport = await download
  assert.equal(invoiceExport.suggestedFilename(), '用能计量-LOCAL-PARK-01-electricity-bills.csv')
  assert.match(await readFile(await invoiceExport.path(), 'utf8'), /2026-11.*0\.8123/s)
  await capture(page, 'metering-bills-1366.png')
  await page.reload()
  await main(page).getByText(/JL-202611-E-1/).waitFor()

  await chooseField(page, '站点', 'LOCAL-PARK-02')
  assert.equal(await main(page).getByText(/JL-202611-E-1/).count(), 0)
  assert.equal(await savedBook(page, 'LOCAL-PARK-02'), null)
  await chooseField(page, '站点', 'LOCAL-PARK-01')
  await main(page).getByText(/JL-202611-E-1/).waitFor()
  assert.deepEqual(measurements, [])

  for (const [width, height, theme, commodity] of [[800, 850, 'dark', '水'], [390, 844, 'light', '气']]) {
    const { page: device } = await visit({ width, height, theme, query: '?tab=loss' })
    await button(device, commodity).click()
    await heading(device, '同边界损耗').waitFor()
    assert.equal(await main(device).evaluate(element => element.scrollWidth), await main(device).evaluate(element => element.clientWidth))
    assert.equal(await device.locator('.metering-balance small').first().innerText(), 'm³')
    await capture(device, `metering-loss-${width}.png`)
    await device.close()
  }

  const { page: account, measurements: authorization } = await visit({ session: formal })
  await text(account, '尚未登记电总表')
  assert.equal(await button(account, '登记总表').count(), 0)
  assert.equal(await button(account, '录入抄表').count(), 0)
  assert.equal(await account.locator('.metering-metrics').count(), 0)
  assert.deepEqual(authorization, ['GET'])
  const { page: outside } = await visit({ session: { ...formal, user: { ...formal.user, siteScope: ['outside'] } } })
  await heading(outside, '当前账号没有可访问的站点').waitFor()
  assert.deepEqual(errors, [])
  console.log('Metering: China Standard Time, read/replace/confirm, exact billing archive, energy balance, CSV, site scope and mobile layout passed.')
} finally {
  await browser.close()
  await vite.close()
}
