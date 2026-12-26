import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chooseField } from './select-fields.mjs'

const first = Date.parse('2026-11-08T00:00:00+08:00')
const quarter = 900000
const site = (profile, powers, status = 'online') => ({
  id: profile, name: profile, profile, status, source: status === 'online' ? 'simulation' : null, port: 0,
  trend: powers.map((powerKw, i) => ({ time: first + i * quarter, powerKw })), alarms: [], today: {}, yesterday: {},
})
export const snapshot = {
  timestamp: first + 4 * quarter + 500,
  sites: [site('distribution', [0, 4, 8, 12, 6000]), site('solar', [4, null, 8, 0]), site('storage', [-12, 0, 0, 8]), site('hidden', [9999], 'protected')],
}
snapshot.sites[3].profile = 'distribution'

export async function testEnterpriseAnalysis(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(5500)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/enterprise-operations', route => route.fulfill({ json: snapshot }))
  const root = page.locator('.enterprise-analysis')
  const button = name => root.getByRole('button', { name, exact: true })
  try {
    await page.goto(url + '#/project-hub?view=analysis')
    await button('storage · 储能充电 2026-11-08').click()
    await root.getByText('储能充电', { exact: false }).first().waitFor()
    await root.locator('.ea-breakdown').getByText('充电量', { exact: false }).waitFor()
    await button('费用试算').click()
    await root.locator('summary').click()
    await root.getByLabel('充电成本谷价').fill('2')
    await root.getByLabel('分析起始日期').fill('2026-11-08')
    assert.match(await root.locator('.ea-values').innerText(), /充电成本\s*6\s*元/)
    await button('00时 6元').click()
    await root.getByLabel('第1段结束').fill('07:03')
    await root.getByRole('alert').waitFor()
    assert.ok(await button('导出明细 CSV').isDisabled())
    await button('恢复默认').click()
    await root.locator('summary').click()
    await chooseField(root, '每日结束时间', '1')
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出明细 CSV').click()])
    const csv = await readFile(await download.path(), 'utf8')
    assert.ok(csv.includes('储能充电') && csv.includes('缺测') && !csv.includes('9999') && !csv.includes('6000'))
    await page.setViewportSize({ width: 390, height: 800 })
    await page.waitForFunction(() => {
      const el = document.querySelector('.enterprise-analysis')
      return el.scrollWidth <= el.clientWidth + 2 && el.clientWidth < 390
    })
    assert.deepEqual(errors, [])
  } finally { await page.close() }
}
