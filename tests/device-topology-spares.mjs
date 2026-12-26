import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { command } from './customer-tools.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const heading = (root, name) => root.getByRole('heading', { name, exact: true })

export async function testDeviceTopologySpares(browser, url, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce', acceptDownloads: true })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const go = route => page.goto(`${url}#/${route}`)
  try {
    await go('device-topology?q=in1')
    await heading(page, '设备拓扑').waitFor()
    const tree = page.getByRole('navigation', { name: '项目与设备关系树', exact: true })
    await tree.getByRole('button', { name: /^1号进线/ }).waitFor()
    await heading(page, '1号进线').waitFor()
    await heading(page, '电气连线').waitFor()
    await screenshot(page, 'device-topology-1366.png')
    await page.getByRole('link', { name: '查看详情', exact: true }).click()
    await heading(page, '设备档案').waitFor()
    await page.getByText('设备编码', { exact: true }).waitFor()
    await page.getByRole('link', { name: '返回设备拓扑', exact: true }).click()
    await tree.getByRole('button', { name: /^1号进线/ }).waitFor()
    await go('device-topology?site=NOT-AVAILABLE')
    await page.getByText('当前范围没有可查看的站点。', { exact: true }).waitFor()

    await go('spare-parts')
    await heading(page, '备品备件').waitFor()
    await page.getByText('低压熔芯', { exact: true }).waitFor()
    await button(page, '新增备件').click()
    const create = page.getByRole('dialog', { name: '新增备件', exact: true })
    await create.getByLabel('备件编号', { exact: true }).fill('EDGE-FUSE')
    await create.getByLabel('备件名称', { exact: true }).fill('检修备用熔芯')
    await create.getByLabel('最低库存', { exact: true }).fill('3')
    await button(create, '确认保存').click()
    const row = page.locator('[data-part-id]').filter({ hasText: 'EDGE-FUSE' })
    await row.waitFor()
    await row.getByText('低库存', { exact: true }).waitFor()
    assert.equal(await button(row, '出库').isDisabled(), true)

    async function move(direction, quantity, reason) {
      await button(row, direction).click()
      const entry = page.getByRole('dialog', { name: direction, exact: true })
      await entry.getByLabel('数量', { exact: true }).fill(String(quantity))
      await entry.getByLabel('业务说明', { exact: true }).fill(reason)
      await button(entry, '确认保存').click()
      return entry
    }

    await (await move('入库', 5, '采购验收')).waitFor({ state: 'hidden' })
    await row.getByText('5 件', { exact: true }).waitFor()
    await (await move('出库', 3, '例行检修')).waitFor({ state: 'hidden' })
    await row.getByText('2 件', { exact: true }).waitFor()
    const shortage = await move('出库', 3, '库存不足测试')
    await shortage.getByText('库存不足，无法出库。', { exact: true }).waitFor()
    await button(shortage, '取消').click()
    await button(row, '查流水').click()
    const records = page.locator('[data-movement-id]')
    await records.nth(1).waitFor()
    assert.equal(await records.count(), 2)
    const exportFile = page.waitForEvent('download')
    await button(page, '导出 CSV').click()
    const file = await exportFile
    const csv = await readFile(await file.path(), 'utf8')
    assert.match(csv, /采购验收/)
    assert.match(csv, /例行检修/)
    assert.doesNotMatch(csv, /库存不足测试/)
    await page.reload()
    await records.nth(1).waitFor()
    await screenshot(page, 'spare-ledger-1366.png')

    await command(context, url, '/api/session/setup', { username: 'spare.qa', name: '备件回归管理员', password: 'Spare-Admin_2026!' })
    await go('spare-parts')
    await page.reload()
    await page.getByText('本站暂无备件档案。', { exact: true }).waitFor()
    assert.equal(await page.getByText('检修备用熔芯', { exact: true }).count(), 0)
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
