import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const server = await createServer({ cacheDir: 'node_modules/.vite-commission-tests', server: { host: '127.0.0.1', port: 0, hmr: false, fs: { allow: [process.cwd()] } } })
let browser
const now = Date.now()
const points = [{ id: 'in1.p', device: '进线', name: '功率', unit: 'kW', quality: 'good', time: now, value: 19 },
  { id: 'out1.u', device: '动力', name: '电压', unit: 'kW', quality: 'stale', time: now, value: null },
  { id: 'out1.custom', device: '动力', name: '自定义字段', unit: 'V', quality: 'good', time: now, value: 1 }]
const errors = []
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(5000)
  page.on('pageerror', err => errors.push(err.message))
  const url = server.resolvedUrls.local[0] + '#/settings?tab=commissioning'
  let session = { mode: 'demo', user: null }
  await page.route('**/api/**', route => {
    if (route.request().method() !== 'GET') errors.push('Unexpected write')
    const path = new URL(route.request().url()).pathname
    return route.fulfill({ json: path === '/api/session' ? session : path === '/api/telemetry' ? { timestamp: now, points, scenario: 'normal' } : {} })
  })
  await page.goto(url)
  const main = page.locator('.commission')
  const click = name => main.getByRole('button', { name, exact: true }).click()
  const download = async name => {
    const event = page.waitForEvent('download')
    await click(name)
    return readFile(await (await event).path(), 'utf8')
  }
  await main.getByLabel('倍率').fill('2')
  await click('解析报文')
  await main.getByText('38 kW', { exact: true }).waitFor()
  await click('保存映射')
  await main.getByText('已保存至本机。').waitFor()
  const json = await download('导出 JSON')
  assert.equal(JSON.parse(json)[0].point, 'in1.p')
  assert.ok(!json.includes('payload'))
  await click('移除')
  await click('确认移除')
  await main.getByLabel('选择映射文件').setInputFiles({ name: 'points.json', mimeType: 'application/json', buffer: Buffer.from(json) })
  await main.getByText('已追加 1 条本机映射。').waitFor()
  await page.reload()
  await click('载入')
  await main.getByLabel('发布主题').fill('different')
  await click('解析报文')
  await main.getByText('发布主题与映射主题不一致。').waitFor()
  await page.locator('.settings-sections').getByText('配置检查').click()
  await main.getByLabel('仅看需核对').check()
  await chooseField(main, '检查类别', { label: '点表' })
  const csv = await download('导出筛选结果')
  assert.match(csv, /单位应为 V.*缺测/)
  assert.ok(!csv.includes('in1.p'))
  await chooseField(main, '检查级别', { label: '关键' })
  await click('详情')
  const dialog = main.getByRole('dialog')
  await dialog.getByText('关键项不可设为例外', { exact: true }).waitFor()
  assert.equal(await dialog.getByLabel('例外原因').count(), 0)
  await click('关闭详情')
  await chooseField(main, '检查级别', { label: '提示' })
  await click('详情')
  await dialog.getByLabel('例外原因').fill('   ')
  await click('设为例外')
  await dialog.getByRole('alert').waitFor()
  await dialog.getByLabel('例外原因').fill('=已核对设备资料')
  await click('设为例外')
  await main.getByText('没有符合筛选条件的检查项。').waitFor()
  await chooseField(main, '检查状态', { label: '已例外' })
  const deferred = await download('导出筛选结果')
  assert.match(deferred, /提示.*已例外.*无单位校验规则.*'=已核对设备资料/)
  assert.ok(!deferred.includes('out1.u'))
  await page.reload()
  await main.getByText(/例外原因.*已核对设备资料/).waitFor()
  await click('重新检查')
  await main.getByText(/例外原因.*已核对设备资料/).waitFor()
  session = { mode: 'authenticated', user: { id: 'operator', username: 'operator', name: 'operator',
    permissions: ['devices.view'], siteScope: ['@current-station'] } }
  await page.reload()
  await main.getByText(/自定义字段/).waitFor()
  assert.equal(await main.getByText(/已核对设备资料/).count(), 0)
  session = { mode: 'demo', user: null }
  await page.reload()
  await main.getByText(/例外原因.*已核对设备资料/).waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await main.evaluate(el => el.scrollWidth - el.clientWidth), 0)
  await click('例外管理 (1)')
  await click('取消例外')
  await page.reload()
  await main.getByText(/自定义字段/).waitFor()
  assert.equal(await main.getByText(/已核对设备资料/).count(), 0)
  session = { mode: 'authenticated', user: { id: 'test', username: 'test', name: 'test', permissions: ['analysis.view'], siteScope: ['@current-station'] } }
  await page.reload()
  await page.getByText('当前账号或站点未开放此项设置。').waitFor()
  assert.equal(await main.count(), 0)
  assert.deepEqual(errors, [])
  console.log('Commissioning • local trial, export and re-import, issue filter, mobile and scope passed')
} finally {
  await browser?.close()
  await server.close()
}
