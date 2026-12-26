// Run against a locally built customer frontend, without connecting to a server.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const root = process.env.STATION_BUILD || 'projects/enterprise-demo/build'
const origin = 'http://127.0.0.1:18232'
const now = Date.now()
const points = ['in1.ia', 'in1.ib', 'in1.ic', 'in1.s', 'out1.i'].map((id, i) => ({
  id, name: ['A相电流', 'B相电流', 'C相电流', '开关状态', '单相电流'][i], unit: i === 3 ? '' : 'A',
  device: i === 4 ? '出线' : '进线', quality: i === 4 ? 'stale' : 'good', value: [60, 80, 50, 1, null][i], time: now,
}))
const browser = await chromium.launch({ channel: 'msedge' })
const page = await browser.newPage({ acceptDownloads: true })
const errors = []
let specialist
const html = await readFile(join(root, 'index.html'), 'utf8')
page.setDefaultTimeout(5000)
page.on('pageerror', error => errors.push(error.message))
await page.route('**/*', route => {
  const url = new URL(route.request().url())
  const path = url.pathname
  if (url.origin !== origin) return route.abort()
  if (specialist && path === '/') {
    const { modules, home, profile, name } = specialist
    const body = html.replace(/(<script id="project-modules"[^>]*>)[^<]+/, '$1' + JSON.stringify({ modules, home, profile, name }))
    return route.fulfill({ contentType: 'text/html', body })
  }
  if (!path.startsWith('/api/')) return route.fulfill({ path: join(root, path === '/' ? 'index.html' : path) })
  if (path === '/api/session') return route.fulfill({ json: { mode: 'demo', serviceTicketsDemo: false } })
  if (specialist && path === '/api/telemetry') {
    const { inventory, projectId, initialRelease } = specialist
    const code = inventory.devices.includes('in1') ? 'in1' : inventory.devices[0]
    return route.fulfill({ json: { timestamp: now, scenario: 'normal',
      points: [{ ...points[0], id: code + '.p', name: '有功功率', unit: 'kW', device: code }],
      site: { id: inventory.siteId, name: inventory.name, instanceId: projectId, projectId, release: initialRelease },
      delivery: { sentAt: now, connected: true, mode: 'simulation', gatewayId: 'test', intervalMs: 2000, staleMs: 8000 } } })
  }
  if (path === '/api/telemetry') return route.fulfill({ json: { timestamp: now, scenario: 'normal', points,
    site: { id: 'S01', name: '设备测试站', instanceId: 'local', projectId: 'example', release: 'r1' },
    delivery: { sentAt: now, connected: true, mode: 'simulation', gatewayId: 'test', intervalMs: 2000, staleMs: 8000 } } })
  return route.fulfill({ json: {} })
})
const panel = page.locator('.inventory')
const button = name => panel.getByRole('button', { name, exact: true })
const fill = (name, value) => panel.getByLabel(name, { exact: true }).fill(value)
try {
  await page.goto(origin + '/#/settings?tab=station')
  await panel.getByText('设备测试站 · 基本信息').waitFor()
  await button('+ in1').click()
  await fill('额定电流 (A)', '100')
  await fill('负载率门限 (%)', '75')
  await panel.getByText('80.0% 达到门限').waitFor()
  await fill('默认存盘周期 (秒)', '60')
  await button('查看 4 个变量').click()
  assert.equal(await panel.locator('tbody tr').count(), 4)
  await fill('搜索档案', '开关')
  await panel.getByText('合位', { exact: true }).waitFor()
  assert.equal(await panel.locator('tbody tr').count(), 1)
  await button('+ in1.s').click()
  await fill('变量保留天数', '-1')
  await button('保存草案').click()
  await panel.getByText(/保留天数须/).waitFor()
  await fill('变量保留天数', '30')
  await button('保存草案').click()
  await panel.getByText('已在本机保存').waitFor()
  await button('进线').click()
  assert.equal(await panel.getByLabel('额定电流 (A)').inputValue(), '100')
  await page.reload()
  await panel.getByText('80.0% 达到门限').waitFor()
  await button('+ out1').click()
  await fill('额定电流 (A)', '60')
  await panel.getByText(/暂无完整数据/).waitFor()
  const [download] = await Promise.all([page.waitForEvent('download'), button('导出 JSON').click()])
  const draft = JSON.parse(await readFile(await download.path(), 'utf8'))
  assert.equal(draft.variables['in1.s'].days, 30)
  assert.equal(draft.site.seconds, 60)
  const upload = value => panel.locator('input[type=file]').setInputFiles({
    name: 'draft.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)),
  })
  await upload({ ...draft, station: 'another' })
  await panel.getByText(/网关不匹配/).waitFor()
  await upload({ ...draft, variables: {} })
  await panel.getByText(/编号与当前站点不符/).waitFor()
  await upload({ ...draft, site: { ...draft.site, seconds: 90 } })
  await panel.getByText(/已载入草案/).waitFor()
  await button('还原草案').click()
  assert.equal(await panel.getByLabel('默认存盘周期 (秒)').inputValue(), '60')
  await page.setViewportSize({ width: 390, height: 860 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  for (const [project, label] of [['power-room', '低压进线柜'], ['solar-station', '光伏逆变器'], ['storage-station', '储能系统']]) {
    specialist = JSON.parse(await readFile(join('projects', project, 'project.json'), 'utf8'))
    await page.reload()
    await panel.getByText(specialist.inventory.name + ' · 基本信息').waitFor()
    await panel.getByText(label, { exact: true }).waitFor()
    assert.equal(await panel.getByLabel('默认存盘周期 (秒)').inputValue(), '')
    await upload(draft)
    await panel.getByText(/网关不匹配/).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  }
  assert.deepEqual(errors, [])
  console.log('综合和三专业站档案筛选、互查、缺测、草案隔离与导入校验通过')
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(-700))
  throw error
} finally {
  await browser.close()
}
