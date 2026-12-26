import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { command, openTemporarySite, rememberProviderRequests, verifyCookieBoundary } from './customer-tools.mjs'
import { chooseField, selectField } from './select-fields.mjs'

const customer = 'http://127.0.0.1:18731'
const provider = 'http://127.0.0.1:18732'
const linkedPath = '/#/power-quality?mode=site&site=LOCAL-PARK-01&device=LOCAL-PARK-DEV-IN1&model=YQK-9200'
const bridgePath = `${provider}/inventory-bridge.html`
const heading = (scope, name) => scope.getByRole('heading', { name, exact: true })
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const tab = (scope, name) => scope.getByRole('tab', { name, exact: true })
const link = (scope, name) => scope.getByRole('link', { name, exact: true })
const waitText = (scope, value) => scope.getByText(value, { exact: true }).waitFor()

function expectAt(page, index) {
  return page.waitForFunction(value => Number(document.querySelector('input[aria-label="回放定位"]')?.value) === value, index)
}

async function seek(page, target) {
  await page.getByRole('slider', { name: '回放定位' }).evaluate((slider, target) => {
    slider.valueAsNumber = target
    slider.dispatchEvent(new Event('input', { bubbles: true }))
  }, target)
  await expectAt(page, target)
}

export async function testPowerQuality(browser, url, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' })
  await openTemporarySite(context, url)
  await context.route(`${provider}/**`, async route => { const response = await route.fetch(); await route.fulfill({ response }) })
  const page = await context.newPage()
  page.setDefaultTimeout(14000)
  const historyPoints = []
  const bridgeRequests = []
  const errors = []
  page.on('request', request => {
    const address = new URL(request.url())
    // The preceding realtime point inspector now has its own embedded history.
    if (address.origin === customer && address.pathname === '/api/history' && new URL(page.url()).hash.startsWith('#/power-quality')) {
      historyPoints.push(address.searchParams.get('point'))
    }
  })
  rememberProviderRequests(page, bridgeRequests)
  page.on('pageerror', error => errors.push(error.message))
  const replay = page.locator('[data-pq-mode="replay"]')
  const station = page.locator('[data-pq-mode="site"]')
  const stationStatus = page.getByRole('region', { name: '站点采集状态' })
  const indicators = page.getByRole('region', { name: '电能质量关键指标' })
  const spectrum = page.getByRole('region', { name: '谐波频谱' })
  const qualityTrend = tab(replay, '质量趋势')
  const eventLog = tab(replay, '事件记录')
  const readouts = replay.getByRole('status', { name: '同一时刻读数' })

  try {
    await page.goto(`${customer}/#/points`)
    const nav = page.getByRole('navigation', { name: '业务导航' })
    await link(nav, '电能质量').click()
    await heading(replay, '电能质量').waitFor()
    await page.locator('[data-pq-event-marker]').first().waitFor()
    await expectAt(page, 504)
    const title = await heading(replay, '电能质量').boundingBox()
    const firstScreen = await readouts.boundingBox()
    assert.ok(firstScreen.y + firstScreen.height <= 768, '1366×768 首屏完整显示趋势和同刻读数')
    await screenshot(page, 'power-quality-workspace-1366.png')
    assert.equal(historyPoints.length, 0, '样例不得请求站点历史')
    assert.ok(!(await Promise.all(bridgeRequests)).some(request => request.url === bridgePath), '样例直达无需客户档案桥')
    await qualityTrend.focus()
    await page.keyboard.press('ArrowRight')
    await spectrum.getByRole('heading', { name: '谐波频谱' }).waitFor()
    assert.equal(await tab(replay, '谐波频谱').getAttribute('aria-selected'), 'true')
    assert.deepEqual(await heading(replay, '电能质量').boundingBox(), title)
    await button(spectrum, '电流谐波').click()
    await spectrum.locator('[data-pq-order="6"]').click()
    await chooseField(replay, '回放型号', 'YQK-9200B')
    assert.match(page.url(), /replayModel=YQK-9200B/)
    await button(replay, '播放').click()
    await page.waitForFunction(() => Number(document.querySelector('input[aria-label="回放定位"]').value) > 504)
    await button(replay, '暂停').click()
    await qualityTrend.click()
    await button(replay, '播放').click()
    await replay.locator('.pq-trend-plot').press('Home')
    await expectAt(page, 0)
    await button(replay, '播放').waitFor()
    assert.match(await readouts.locator('time').innerText(), /00:00:00/)
    await seek(page, 192)
    assert.deepEqual(await indicators.locator('strong').allTextContents(), Array(6).fill('—'), '缺样保持无读数')
    await seek(page, 17 * 60 + 38)
    assert.deepEqual((await indicators.locator('strong').allTextContents()).slice(0, 4), ['0.000', '0', '0', '—'], '真实零值保留，频率不补零')

    await qualityTrend.click()
    await chooseField(replay, '趋势指标', 'voltage')
    await button(replay, '30 分钟').click()
    await expectAt(page, 17 * 60 + 38)
    await eventLog.click()
    await chooseField(replay, '事件类型', 'voltage-sag')
    const sag = replay.locator('[data-pq-event="sample-sag"]')
    await sag.waitFor()
    await replay.getByLabel('搜索事件').fill('C 相')
    await waitText(replay, '未找到匹配的回放事件。')
    await replay.getByLabel('搜索事件').fill('B 相')
    const eventsDownload = page.waitForEvent('download')
    await button(replay, '导出事件 CSV').click()
    const eventsFile = await eventsDownload
    assert.match(eventsFile.suggestedFilename(), /波形回放-YQK-9200B/)
    const eventCsv = await readFile(await eventsFile.path(), 'utf8')
    assert.ok(eventCsv.includes('数据来源') && eventCsv.includes('波形回放') && eventCsv.includes('电压暂降') && !eventCsv.includes('谐波变化'))
    await sag.getByRole('button').click()
    await expectAt(page, 504)
    assert.equal(await qualityTrend.evaluate(el => el === document.activeElement), true)
    assert.equal(await button(replay, '30 分钟').getAttribute('aria-pressed'), 'true', '事件定位保留所选窗口大小')
    assert.equal(await replay.locator('[data-pq-event-marker="sample-sag"].is-current').count(), 1)
    await button(replay, 'C 相').click()
    const trendDownload = page.waitForEvent('download')
    await button(replay, '导出趋势 CSV').click()
    const trendFile = await trendDownload
    assert.match(trendFile.suggestedFilename(), /波形回放-YQK-9200B/)
    const lines = (await readFile(await trendFile.path(), 'utf8')).trimEnd().split(/\r?\n/)
    assert.equal(lines.length, 32)
    assert.match(lines[0], /数据来源.*单位.*A.*B/)
    assert.doesNotMatch(lines[0], /,"C"/)
    assert.match(lines[1], /波形回放.*kV/)
    await eventLog.click()
    assert.equal(await eventLog.getAttribute('aria-selected'), 'true')
    assert.equal(await replay.getByLabel('搜索事件').inputValue(), 'B 相')
    assert.equal(await sag.getByRole('button').getAttribute('aria-current'), 'true')
    await tab(replay, '谐波频谱').click()
    assert.equal(await button(spectrum, '电流谐波').getAttribute('aria-pressed'), 'true')
    assert.equal(await spectrum.locator('[data-pq-order="6"]').getAttribute('aria-pressed'), 'true')
    await expectAt(page, 504)
    await tab(replay, '三相数据').click()
    await replay.getByRole('region', { name: '三相数据表' }).waitFor()
    assert.deepEqual(await heading(replay, '电能质量').boundingBox(), title)

    await qualityTrend.click()
    await button(replay, '全部时段').click()
    await chooseField(replay, '事件定位', 'sample-swell')
    await expectAt(page, 14 * 60 + 16)
    assert.equal(await page.locator('[data-pq-event-marker="sample-swell"].is-current').count(), 1)
    await button(replay, '播放').click()
    await replay.locator('[data-pq-event-marker="sample-harmonics"] .pq-marker-target').click()
    await button(replay, '播放').waitFor()
    assert.equal(await selectField(replay, '趋势指标').inputValue(), 'currentThd')
    assert.equal(await replay.locator('[data-pq-event-marker="sample-harmonics"].is-current').count(), 1)
    const harmonicPeak = await page.getByRole('slider', { name: '回放定位' }).getAttribute('aria-valuetext')
    assert.match(harmonicPeak, /10:(4[2-9]|50):00/)
    await eventLog.click()
    await waitText(replay.locator('.pq-filtered-event'), 'A 相电流谐波抬升')
    assert.equal(await replay.getByLabel('搜索事件').inputValue(), 'B 相')
    await replay.getByLabel('搜索事件').fill('')
    await chooseField(replay, '事件类型', 'harmonic-distortion')
    await replay.locator('[data-pq-event="sample-harmonics"] button').click()
    assert.equal(await page.getByRole('slider', { name: '回放定位' }).getAttribute('aria-valuetext'), harmonicPeak)
    await screenshot(page, 'power-quality-workspace-event-1366.png')
    await page.setViewportSize({ width: 1920, height: 1080 })
    await screenshot(page, 'power-quality-workspace-1920.png')
    await page.setViewportSize({ width: 1366, height: 768 })
    await button(replay, '站点数据').click()
    await stationStatus.waitFor()
    assert.equal(await indicators.count(), 0)
    assert.deepEqual(await heading(station, '电能质量').boundingBox(), title)
    await button(station, '波形回放').click()
    assert.equal(await page.getByRole('slider', { name: '回放定位' }).getAttribute('aria-valuetext'), harmonicPeak)

    const deviceGroup = button(nav, '设备管理')
    if (await deviceGroup.getAttribute('aria-expanded') === 'false') await deviceGroup.click()
    await link(nav, '站点总览').click()
    await waitText(page, '主平台档案已同步')
    const device = page.locator('[data-site-device="LOCAL-PARK-DEV-IN1"]')
    await waitText(device, '在线')
    await button(device, '主进线测控装置').click()
    const liveHistory = page.waitForRequest(request => new URL(request.url()).searchParams.get('point') === 'in1.p')
    await link(page.getByRole('main').last(), '电能质量').click()
    await waitText(stationStatus, '已关联本机采集源')
    assert.match(await station.locator('.pq-mode-note').innerText(), /园区配电站.*YQK-9200/)
    await liveHistory
    const totalTrace = station.locator('[data-pq-series="total"] path').first()
    await totalTrace.waitFor()
    assert.strictEqual(await selectField(station, '趋势指标').inputValue(), 'activePower')
    assert.deepEqual([...new Set(historyPoints)], ['in1.p'])
    assert.deepEqual(await indicators.locator('article > span').allTextContents(), ['线电压', '进线电流', '总有功功率', 'A 相电流', 'B 相电流', 'C 相电流'])
    assert.ok((await indicators.locator('strong').allTextContents()).every(value => value !== '—'))
    assert.equal(await spectrum.count(), 0)
    assert.equal(await station.locator('[data-pq-event]').count(), 0)
    assert.deepEqual(await selectField(station, '趋势指标').locator('option').evaluateAll(items => items.map(item => item.value)), ['activePower', 'voltage', 'current'])
    await screenshot(page, 'power-quality-workspace-site-linked.png')
    const voltageHistory = page.waitForRequest(request => new URL(request.url()).searchParams.get('point') === 'in1.u')
    await chooseField(station, '趋势指标', 'voltage')
    await voltageHistory
    await totalTrace.waitFor()
    assert.equal((await selectField(station, '趋势指标').locator('option:checked').textContent()).trim(), '线电压')

    const beforeOffline = historyPoints.length
    const scenario = (name) => context.request.post(`${url}api/scenario`, { headers: { 'X-Role': 'editor' }, data: { scenario: name } })
    assert.ok((await scenario('offline')).ok())
    await waitText(stationStatus, '本站点采集离线，暂无有效读数。')
    assert.equal(await indicators.count(), 0)
    assert.equal(historyPoints.length, beforeOffline)
    assert.ok((await scenario('normal')).ok())
    await waitText(stationStatus, '已关联本机采集源')
    const recovery = page.locator('[data-notice-kind="communication-restored"] [data-notice-close]').first()
    await recovery.click()
    await recovery.waitFor({ state: 'hidden' })

    await link(station, '返回设备档案').click()
    await heading(page, '主进线测控装置').waitFor()
    await button(page, '西区配电站').click()
    await button(page, '西区馈线测控装置').click()
    const beforePending = historyPoints.length
    await link(page.getByRole('main').last(), '电能质量').click()
    await waitText(station, '待接入')
    assert.equal(await indicators.count(), 0)
    assert.equal(historyPoints.length, beforePending)
    await screenshot(page, 'power-quality-workspace-site-pending.png')
    await button(station, '波形回放').click()
    await qualityTrend.waitFor()
    await expectAt(page, 504)

    await page.goto(`${customer}${linkedPath.replace('model=YQK-9200', 'model=YQK-9200B')}`)
    await waitText(stationStatus, '当前设备档案不可用，或对应型号已变更。')
    assert.equal(historyPoints.length, beforePending)
    await page.route(bridgePath, route => route.abort())
    await page.goto(`${customer}${linkedPath}`)
    await page.reload()
    await waitText(stationStatus, '当前设备档案不可用，或对应型号已变更。')
    assert.equal(await indicators.count(), 0)
    await page.unroute(bridgePath)
    await verifyCookieBoundary(bridgeRequests)

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${customer}/#/power-quality`)
    await heading(replay, '电能质量').waitFor()
    await page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
    await page.locator('html[data-theme="light"]').waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(page, 'power-quality-workspace-390.png')
    await tab(replay, '三相数据').click()
    assert.equal(await replay.locator('.pq-phase th[scope="row"]').first().evaluate(cell => getComputedStyle(cell).whiteSpace), 'nowrap')
    await screenshot(page, 'power-quality-workspace-phase-390.png')
    await page.setViewportSize({ width: 1366, height: 768 })

    const admin = { username: 'pq.admin', name: '质量回归管理员', password: 'PQuality-admin-92!' }
    const session = await command(context, url, '/api/session/setup', admin)
    const accounts = ['devices.view', 'monitor.view', 'analysis.view'].map((permission, index) => ({ permission,
      username: `pq.reader${index}`, name: `质量查看员${index}`, password: `PQuality-reader-${index}!` }))
    for (const { permission, ...account } of accounts) {
      await command(context, url, '/api/accounts', { ...account, groupId: 'viewer', grants: [], denials: [permission] }, session)
    }
    await command(context, url, '/api/session/logout', {}, session)
    for (const { permission, username, password } of accounts) {
      const signedIn = await command(context, url, '/api/session/login', { username, password })
      const active = await command(context, url, '/api/session/password', { currentPassword: password, newPassword: `${password}new` }, signedIn)
      await page.goto(`${customer}/#/power-quality`)
      await page.reload()
      if (permission === 'analysis.view') {
        const upstreamBefore = bridgeRequests.length
        const historyBefore = historyPoints.length
        await heading(replay, '电能质量').waitFor()
        await page.goto(`${customer}${linkedPath}`)
        await waitText(stationStatus, '当前设备档案不可用，或对应型号已变更。')
        await waitText(station, '当前账号没有历史分析查看权限。')
        assert.equal(bridgeRequests.length, upstreamBefore, '登录客户不会读取演示桥')
        assert.equal(historyPoints.length, historyBefore)
      } else {
        await heading(page, '没有此页面的访问权限').waitFor()
        assert.equal(await link(nav, '电能质量').count(), 0)
      }
      await command(context, url, '/api/session/logout', {}, active)
    }
    assert.deepEqual(errors, [])
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
}
