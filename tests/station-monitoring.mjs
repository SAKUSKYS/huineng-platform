import assert from 'node:assert/strict'
import { command, openTemporarySite } from './customer-tools.mjs'
import { chooseField, selectField } from './select-fields.mjs'

const local = 'http://127.0.0.1:18731'
const station = '@current-station'
const fixedTime = new Date('2026-12-16T13:15:00+08:00')
const administrator = { username: 'station.monitor.admin', name: '站房回归管理员', password: 'Station-monitor_Admin1!' }
const reader = { username: 'station.monitor.reader', name: '站房查看回归员', password: 'Station-monitor_Reader1!',
  groupId: 'viewer', denials: ['devices.view'], siteScope: [station] }
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const goto = (page, query = '') => page.goto(local + '/#/station-monitoring' + query)
const heading = page => page.getByRole('heading', { level: 1, name: '站房监测', exact: true })

export async function testStationMonitoring(browser, server, { screenshot }) {
  const options = { viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' }
  const context = await browser.newContext(options)
  const memberContext = await browser.newContext(options)
  const errors = []
  try {
    await openTemporarySite(context, server)
    await openTemporarySite(memberContext, server)
    await context.route('http://127.0.0.1:18732/**', route => route.abort())
    const page = await context.newPage()
    const member = await memberContext.newPage()
    for (const client of [page, member]) {
      client.setDefaultTimeout(11_000)
      client.on('pageerror', error => errors.push(error.message))
      await client.clock.setFixedTime(fixedTime)
    }
    const writes = []
    const track = request => { if (request.method() !== 'GET') writes.push(request.method() + ' ' + request.url()) }
    page.on('request', track)
    await goto(page)
    await heading(page).waitFor()
    const devices = page.getByRole('region', { name: '站房设备列表', exact: true })
    assert.equal(await devices.locator('tbody tr').count(), 6)
    assert.equal(await devices.locator('button.detail-link, button svg').count(), 0)
    await page.getByText('离线回放', { exact: true }).waitFor()
    await screenshot(page, 'station-monitor-equipment-1366.png')
    await button(page, '查看B 相温度趋势').click()
    assert.equal(await page.locator('[data-series^="temp"]').count(), 3)
    const chart = page.getByLabel('1 号配电变压器历史曲线，可用左右方向键读取')
    await chart.press('ArrowLeft')
    await chart.getByRole('status').getByText('B 相温度', { exact: true }).waitFor()
    await chooseField(page, '监测设备类别筛选', '微断支路')
    assert.equal(await devices.locator('tbody tr').count(), 3)
    await button(devices, '生产空调支路').click()
    await page.locator('#station-monitor-selected-title:focus').waitFor()
    await chooseField(page, '运行工况', 'inspection')
    const readings = page.getByRole('group', { name: '设备测点', exact: true })
    await button(readings, '查看开关位置趋势').getByText('分位', { exact: true }).waitFor()
    assert.match(await button(readings, '查看支路电流趋势').locator('strong').innerText(), /^0\s*A$/)
    assert.match(await button(readings, '查看支路负载率趋势').locator('strong').innerText(), /^0\s*%$/)

    await button(page, '电气安全').click()
    assert.equal(await devices.locator('tbody tr').count(), 4)
    assert.equal(await selectField(page, '监测设备类别筛选').inputValue(), '')
    await screenshot(page, 'station-monitor-safety-1366.png')
    assert.match(await devices.locator('[data-monitor-device="leak"] td').first().innerText(), /^418 mA/)
    await button(page, '异常记录').click()
    const eventList = page.getByRole('region', { name: '站房异常列表', exact: true })
    await button(eventList, '主路电压异常，备用路供电').click()
    const eventDetail = page.getByRole('dialog', { name: '异常详情', exact: true })
    await eventDetail.getByText(/137\s*V/).waitFor()
    await eventDetail.getByText('站房工况回放', { exact: true }).waitFor()
    await button(eventDetail, '查看设备趋势').click()
    await page.waitForURL(/device=fire.*at=/)
    await page.locator('#station-monitor-selected-title').getByText('消防双路电源监控', { exact: true }).waitFor()
    await button(readings, '查看当前供电趋势').getByText('备用路', { exact: true }).waitFor()
    await button(page, '回到回放起点').click()
    await button(readings, '查看当前供电趋势').getByText('主路', { exact: true }).waitFor()
    await button(page, '站房环境').click()
    await button(devices, '电缆沟水浸探测器').click()
    await button(readings, '查看水浸状态趋势').getByText('探测到水浸', { exact: true }).waitFor()
    await screenshot(page, 'station-monitor-environment-1366.png')
    await chooseField(page, '运行工况', 'offline')
    await button(devices, '站房温湿度探头').click()
    await devices.locator('[data-monitor-device="room-climate"] [data-status="connection"]').waitFor()
    await button(readings, '查看室内温度趋势').getByText('—', { exact: true }).waitFor()
    await page.waitForFunction(() => Number(document.querySelector('[data-series="roomTemp"]')?.dataset.gapCount) > 1)
    await button(page, '异常记录').click()
    await chooseField(page, '异常级别筛选', 'connection')
    await button(eventList, '环境网关采集中断').waitFor()
    await screenshot(page, 'station-monitor-events-1366.png')
    await chooseField(page, '站房选择', 'LOCAL-PARK-02')
    await button(page, '设备').click()
    await button(devices, '西区 1 号变压器').waitFor()
    assert.equal(await button(devices, '1 号配电变压器').count(), 0)
    await chooseField(page, '运行工况', 'normal')
    await page.setViewportSize({ width: 390, height: 844 })
    for (const [mode, shape] of [['dark', 'square'], ['light', 'round'], ['dark', 'flat']]) {
      await page.evaluate(({ mode, shape }) => window.huinengAppearance.write({ mode, shape }), { mode, shape })
      await page.locator(`html[data-theme="${mode}"][data-shape="${shape}"]`).waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
      await screenshot(page, `station-monitor-${mode}-${shape}-390.png`)
    }
    await button(devices, '西区 1 号变压器').click()
    await page.locator('#station-monitor-selected-title:focus').waitFor()
    await screenshot(page, 'station-monitor-detail-390.png')
    await goto(page, '?site=unassigned')
    await page.getByText('所选站点暂无可显示的站房数据。', { exact: true }).waitFor()
    assert.equal(await devices.count(), 0)
    assert.deepEqual(writes, [])
    page.off('request', track)

    const manager = await command(context, server, '/api/session/setup', administrator)
    await command(context, server, '/api/assets', { code: 'FORMAL-TR-009', name: '正式变压器档案', category: '变压器', siteId: station,
      areaId: null, deviceId: null, owner: '回归值班', commissionedOn: null, warrantyUntil: null, status: 'active', notes: '' }, manager)
    await page.setViewportSize(options.viewport)
    await goto(page)
    await page.reload()
    await heading(page).waitFor()
    const formal = page.getByRole('region', { name: '正式站房设备档案', exact: true })
    await button(formal, '正式变压器档案').click()
    await page.getByRole('dialog', { name: '本站设备档案' }).getByText('未接入', { exact: true }).waitFor()
    assert.equal(await page.getByText('离线回放', { exact: true }).count(), 0)
    assert.equal(await page.locator('.comparison-canvas').count(), 0)
    await screenshot(page, 'station-monitor-formal-1366.png')
    await button(page, '关闭详情').click()
    await button(page, '异常记录').click()
    await page.getByText('本站暂无站房监测事件。', { exact: true }).waitFor()

    const account = await command(context, server, '/api/accounts', reader, manager)
    const login = await command(memberContext, server, '/api/session/login', reader)
    await command(memberContext, server, '/api/session/password', { currentPassword: reader.password, newPassword: 'Station-monitor_Changed1!' }, login)
    const requested = []
    member.on('request', request => requested.push(new URL(request.url()).pathname))
    await goto(member)
    await member.getByText('当前账号没有设备档案查看权限。', { exact: true }).waitFor()
    assert.equal(requested.includes('/api/assets'), false)
    const revoked = await context.request.put(new URL('/api/accounts', server).href, {
      headers: { Origin: new URL(server).origin, 'X-CSRF-Token': manager.csrfToken }, data: { ...account, siteScope: [] },
    })
    assert.ok(revoked.ok(), await revoked.text())
    await member.reload()
    await member.getByRole('heading', { name: '当前账号没有可访问的站点', exact: true }).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await Promise.all([context.unrouteAll({ behavior: 'wait' }), memberContext.unrouteAll({ behavior: 'wait' })])
    await Promise.all([context.close(), memberContext.close()])
  }
}
