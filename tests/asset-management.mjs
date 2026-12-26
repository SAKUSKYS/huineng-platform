import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { command } from './customer-tools.mjs'
import { chooseField, selectField } from './select-fields.mjs'

const station = '@current-station'
const administrator = { username: 'assets.admin', name: '资产回归管理员', password: 'Assets-admin_2026!' }
const reader = { username: 'assets.reader', name: '资产回归值班员', password: 'Assets-reader_2026!', groupId: 'viewer', siteScope: [station] }
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const tab = (scope, name) => scope.getByRole('tab', { name, exact: true })
const dialog = (scope, name) => scope.getByRole('dialog', { name, exact: true })
const assetRow = (page, text) => page.locator('[data-asset-id]').filter({ hasText: text })
const notice = (page, text) => page.getByText(text, { exact: true }).waitFor()

async function checkAlignment(page) {
  const offsets = await page.locator('.asset-register-table').evaluate(table => {
    const starts = row => [...row.cells].map(cell => {
      const style = getComputedStyle(cell)
      return [Math.round(cell.getBoundingClientRect().left + parseFloat(style.paddingInlineStart)), style.textAlign]
    })
    return [starts(table.tHead.rows[0]), starts(table.tBodies[0].rows[0])]
  })
  assert.deepEqual(offsets[0], offsets[1])
  assert.ok(offsets[0].every(([, mode]) => ['start', 'left'].includes(mode)))
}

async function register(page, asset) {
  await button(page, '登记资产').click()
  const form = dialog(page, '登记资产')
  await form.getByLabel('资产编号', { exact: true }).fill(asset.code)
  await form.getByLabel('资产名称', { exact: true }).fill(asset.name)
  await chooseField(form, '资产类别', { label: asset.category })
  await chooseField(form, '资产站点', asset.siteId)
  await form.getByLabel('责任人', { exact: true }).fill(asset.owner)
  await form.getByLabel('投运日期', { exact: true }).fill('2024-05-10')
  await form.getByLabel('质保到期', { exact: true }).fill('2028-05-09')
  if (asset.deviceId) await chooseField(form, '关联设备', asset.deviceId)
  await form.getByLabel('备注', { exact: true }).fill(asset.notes)
  await button(form, '保存资产').click()
  await form.waitFor({ state: 'hidden' })
  await assetRow(page, asset.code).waitFor()
}

async function download(page) {
  const pending = page.waitForEvent('download')
  await button(page, '导出 CSV').click()
  const file = await pending
  assert.equal(file.suggestedFilename(), '资产台账.csv')
  return readFile(await file.path(), 'utf8')
}

async function putAsset(context, server, session, item) {
  const response = await context.request.put(new URL('/api/assets', server).href, {
    headers: { Origin: new URL(server).origin, 'X-CSRF-Token': session.csrfToken }, data: item,
  })
  assert.ok(response.ok(), await response.text())
  return response.json()
}

async function testConfiguredMap(page, route) {
  await page.route('**/api/site-weather?*', route => route.fulfill({ json: { status: 'unconfigured' } }))
  await page.route('**/api/map-config', route => route.fulfill({
    json: { key: '00000000000000000000000000000000', serviceHost: new URL('/api/_AMapService', route.request().url()).href },
  }))
  await page.route('https://webapi.amap.com/**', route => route.fulfill({
    contentType: 'application/javascript',
    body: `
      const probe = window.assetMapProbe = { markers: [], conversions: [] };
      class LngLat {
        constructor(lng, lat) { this.lng = lng; this.lat = lat; }
        getLng() { return this.lng; }
        getLat() { return this.lat; }
      }
      class Marker {
        constructor(options) { this.options = options; probe.markers.push(this); }
        on() {}
        off() {}
        setMap() {}
        setPosition() {}
        setContent(content) { this.options.content = content; }
        setzIndex() {}
      }
      class TestMap {
        constructor(host) {
          this.events = {};
          this.host = typeof host === 'string' ? document.getElementById(host) : host;
          this.host.dataset.amapTest = 'active';
          probe.click = (lng, lat) => this.events.click?.({ lnglat: new LngLat(lng, lat) });
        }
        on(event, listener) {
          this.events[event] = listener;
          if (event === 'complete') queueMicrotask(listener);
        }
        off(event) { delete this.events[event]; }
        add() {}
        remove() {}
        clearMap() {}
        setFitView() {}
        resize() {}
        setZoomAndCenter() {}
        setCenter() {}
        setZoom() {}
        getZoom() { return 12; }
        destroy() { delete this.host.dataset.amapTest; }
      }
      window.AMap = {
        Map: TestMap, Marker, LngLat,
        Pixel: class {},
        convertFrom(point, system, callback) {
          probe.conversions.push({ point, system });
          const entries = Array.isArray(point) && typeof point[0] !== 'number' ? point : [point];
          const locations = entries.map(item => {
            const pair = Array.isArray(item) ? item : [item.getLng?.() ?? item.lng, item.getLat?.() ?? item.lat];
            return new LngLat(pair[0] + 0.001, pair[1] + 0.001);
          });
          callback('complete', { info: 'ok', locations });
        },
      };
      const name = new URL(document.currentScript.src).searchParams.get('callback');
      if (name) window[name]?.();
    `,
  }))
  await page.goto(route + '?tab=map&site=LOCAL-PARK-01')
  await page.locator('[data-amap-test="active"]').waitFor()
  await page.waitForFunction(() => window.assetMapProbe?.conversions.some(entry => entry.system === 'gps') && window.assetMapProbe.markers.length > 0)
  await button(page, '编辑坐标').click()
  await button(page, '地图取点').click()
  await page.evaluate(() => window.assetMapProbe.click(121.5225, 31.2331))
  const latitude = page.getByRole('spinbutton', { name: '纬度', exact: true })
  await latitude.waitFor()
  assert.equal(Number(await latitude.inputValue()), 31.2331)
  await button(page, '保存坐标').click()
  await notice(page, '站点位置已更新。')
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('huineng.asset-management.demo.v1')).positions.find(item => item.siteId === 'LOCAL-PARK-01'))
  assert.equal(saved.coordinateSystem, 'GCJ02')
  assert.equal(saved.latitude, 31.2331)
  assert.equal(saved.longitude, 121.5225)
}

export async function testAssetManagement(browser, server, { screenshot }) {
  const route = new URL('/#/asset-management', server).href
  const auditRoute = new URL('/#/audit-records', server).href
  const options = { viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' }
  const adminContext = await browser.newContext(options)
  const memberContext = await browser.newContext(options)
  const errors = []
  try {
    await adminContext.route('http://127.0.0.1:18732/**', request => request.abort())
    const admin = await adminContext.newPage()
    const member = await memberContext.newPage()
    for (const page of [admin, member]) {
      page.setDefaultTimeout(11_000)
      page.on('pageerror', error => errors.push(error.message))
      await page.route('**/api/map-config', route => route.fulfill({ json: { key: '', serviceHost: '' } }))
    }
    let resolveParkWeather
    let holdParkWeather = false
    const parkWeather = new Promise(resolve => { resolveParkWeather = resolve })
    await admin.route('**/api/site-weather?*', async request => {
      const url = new URL(request.request().url())
      const site = url.searchParams.get('siteId')
      if (site === 'LOCAL-PARK-01' && holdParkWeather) await parkWeather
      const formal = site === station
      const park = site === 'LOCAL-PARK-01'
      if (formal) assert.equal(url.searchParams.has('latitude'), false)
      else assert.ok(url.searchParams.has('latitude') && url.searchParams.has('coordinateSystem'))
      const weather = { condition: park ? '晴' : '多云', temperature: park ? 28.1 : 26.3, humidity: 0.69,
        wind: { scale: 3, direction: 90, speed: 4.8 }, validTime: '2026-12-16T14:05:00Z',
        attributions: ['https://developer.qweather.com/attribution.html'] }
      await request.fulfill({ json: { status: formal ? 'unconfigured' : 'ok', weather } })
    })
    const demoRequests = []
    const amapRequests = []
    const solarRequests = []
    const track = request => {
      if (/\/api\/(assets|asset-site-positions)(?:$|[/?])/.test(request.url())) demoRequests.push(request.url())
      if (new URL(request.url()).hostname.endsWith('amap.com')) amapRequests.push(request.url())
    }
    await admin.route('**/api/site-solar?*', request => {
      solarRequests.push(new URL(request.request().url()).searchParams.get('siteId'))
      return request.fulfill({ json: { status: 'unconfigured' } })
    })
    admin.on('request', track)
    await admin.goto(route)
    const title = admin.getByRole('heading', { level: 1, name: '资产管理', exact: true })
    await title.waitFor()
    const initialTitle = await title.boundingBox()
    await assetRow(admin, 'PARK-TR-001').waitFor()
    await checkAlignment(admin)
    await screenshot(admin, 'assets-ledger-demo-1366.png')
    const ledger = admin.getByRole('region', { name: '资产台账列表' })
    const resetLedger = () => button(admin, '重置筛选').click()
    assert.ok(await admin.locator('.asset-workspace-surface').evaluate(el => el.scrollHeight <= el.clientHeight + 1))
    await admin.locator('.ledger-states button').filter({ hasText: '检修' }).click()
    assert.equal(await ledger.locator('tbody tr').count(), 1)
    await resetLedger()
    await button(admin, '责任人').click()
    await admin.locator('.ledger-rank button').filter({ hasText: '能源组' }).click()
    assert.equal(await ledger.locator('tbody tr').count(), 3)
    assert.equal((await download(admin)).trim().split('\n').length, 4)
    await resetLedger()
    await admin.locator('.ledger-checks button').filter({ hasText: '已关联' }).click()
    assert.equal(await ledger.locator('tbody tr').count(), 1)
    await button(ledger, '详情').click()
    await admin.locator('.asset-device').waitFor()
    await button(admin, '关闭详情').click()
    await resetLedger()
    for (const [scene, code] of [['distribution', 'PARK-TR-001'], ['solar', 'PARK-PV-001'],
      ['storage', 'PARK-BESS-001'], ['charging', 'PARK-EV-001']]) {
      await chooseField(admin, '按场景或类别筛选资产', 'scene:' + scene)
      await assetRow(admin, code).waitFor()
      assert.equal(await assetRow(admin, scene === 'distribution' ? 'PARK-PV-001' : 'PARK-TR-001').count(), 0)
    }
    await chooseField(admin, '按场景或类别筛选资产', 'scene:solar')
    await chooseField(admin, '按状态筛选资产', 'active')
    const search = admin.getByRole('searchbox', { name: '搜索资产' })
    await search.fill('PARK-PV')
    await admin.waitForURL(/q=PARK-PV/)
    const ledgerUrl = admin.url()
    const forecastLink = admin.getByRole('navigation', { name: '光伏预报' }).getByRole('link')
    assert.equal(await forecastLink.count(), 1)
    const firstForecast = admin.waitForResponse(response => new URL(response.url()).pathname === '/api/site-solar')
    await forecastLink.click()
    const solarPanel = admin.locator('.solar-panel')
    await admin.waitForURL(/focus=solar/)
    await solarPanel.waitFor()
    assert.equal(await solarPanel.evaluate(node => node.open), true)
    await solarPanel.locator('summary:focus').waitFor()
    await firstForecast
    await notice(admin, '仿真辐照')
    assert.deepEqual(solarRequests, ['LOCAL-PARK-01'])
    assert.equal(await selectField(admin, '按站点筛选资产').inputValue(), 'LOCAL-PARK-01')
    await screenshot(admin, 'assets-forecast-entry-1366.png')
    await tab(admin, '资产台账').click()
    await admin.waitForURL(ledgerUrl)
    assert.equal(await search.inputValue(), 'PARK-PV')
    assert.equal(await selectField(admin, '按场景或类别筛选资产').inputValue(), 'scene:solar')
    assert.equal(await selectField(admin, '按状态筛选资产').inputValue(), 'active')
    assert.equal(await selectField(admin, '按站点筛选资产').inputValue(), '')
    await forecastLink.and(admin.locator('a:focus')).waitFor()
    const backToForecast = admin.waitForResponse(response => new URL(response.url()).pathname === '/api/site-solar')
    await admin.goForward()
    await solarPanel.locator('summary:focus').waitFor()
    await backToForecast
    await notice(admin, '仿真辐照')
    assert.deepEqual(solarRequests, ['LOCAL-PARK-01', 'LOCAL-PARK-01'])
    await admin.goBack()
    await admin.waitForURL(ledgerUrl)
    await search.fill('')
    await chooseField(admin, '按状态筛选资产', '')
    await chooseField(admin, '按场景或类别筛选资产', '')
    const demoAsset = { code: 'WEST-TEST-019', name: '待入库电容组', category: '无功补偿', siteId: 'LOCAL-PARK-02',
      owner: '回归仓储', notes: '离线盘点示例' }
    await register(admin, demoAsset)
    await admin.evaluate(() => {
      const key = 'huineng.asset-management.demo.v1'
      const directory = JSON.parse(localStorage.getItem(key))
      directory.assets = directory.assets.filter(asset => asset.code !== 'PARK-EV-001')
      localStorage.setItem(key, JSON.stringify(directory))
    })
    await admin.reload()
    await assetRow(admin, 'PARK-EV-001').waitFor()
    const demoRow = assetRow(admin, demoAsset.code)
    await demoRow.getByText('未关联', { exact: true }).waitFor()
    await admin.getByRole('searchbox', { name: '搜索资产' }).fill(demoAsset.code)
    assert.equal(await admin.locator('[data-asset-id]').count(), 1)
    const demoCsv = await download(admin)
    assert.match(demoCsv, /WEST-TEST-019.*待入库电容组.*西区配电站.*回归仓储/)
    assert.doesNotMatch(demoCsv, /PARK-TR-001/)
    await admin.getByRole('searchbox', { name: '搜索资产' }).fill('')
    await button(demoRow, '详情').click()
    const detail = dialog(admin, '资产详情')
    await detail.getByText(demoAsset.notes, { exact: true }).waitFor()
    await button(detail, '在地图查看站点').click()
    assert.equal(await tab(admin, '资产地图').getAttribute('aria-selected'), 'true')
    assert.match(admin.url(), /site=LOCAL-PARK-02/)
    assert.deepEqual(await title.boundingBox(), initialTitle)
    await admin.getByRole('region', { name: '园区仿真地图', exact: true }).waitFor()
    const weather = admin.getByRole('region', { name: '站点天气' })
    await weather.getByText('26.3 °C', { exact: true }).waitFor()
    await weather.getByText('湿度 69%', { exact: true }).waitFor()
    await weather.getByText('东风 3 级', { exact: true }).waitFor()
    assert.equal(await weather.getByRole('link', { name: '数据归因' }).count(), 1)
    assert.match(await weather.innerText(), /北京时间.*22:05/)
    await screenshot(admin, 'assets-map-demo-west-1366.png')
    holdParkWeather = true
    await admin.locator('.asset-map-site[data-asset-map-site="LOCAL-PARK-01"]').click()
    await weather.getByText('仿真天气', { exact: true }).waitFor()
    assert.equal(await weather.getByRole('link', { name: '数据归因' }).count(), 0)
    resolveParkWeather()
    await weather.getByText('28.1 °C', { exact: true }).waitFor()
    await notice(admin, '太阳辐射预报')
    assert.equal(await selectField(admin, '按站点筛选资产').inputValue(), 'LOCAL-PARK-01')
    await admin.locator('.asset-map-site[data-asset-map-site="LOCAL-PARK-02"]').click()
    assert.equal(await admin.getByText('太阳辐射预报', { exact: true }).count(), 0)
    await button(admin, '查看站点台账').click()
    assert.equal(await selectField(admin, '按站点筛选资产').inputValue(), demoAsset.siteId)
    assert.equal(await assetRow(admin, 'PARK-TR-001').count(), 0)
    await button(demoRow, '编辑').click()
    const edit = dialog(admin, '编辑资产')
    await chooseField(edit, '资产状态', 'retired')
    await button(edit, '保存资产').click()
    await demoRow.getByText('已退役', { exact: true }).waitFor()
    await admin.reload()
    await demoRow.getByText('已退役', { exact: true }).waitFor()
    await admin.setViewportSize({ width: 390, height: 844 })
    await admin.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
    assert.equal(await admin.locator('.asset-workspace-scroll').evaluate(node => node.scrollWidth <= node.clientWidth), true)
    await screenshot(admin, 'assets-ledger-demo-390.png')
    await tab(admin, '资产地图').click()
    await admin.getByRole('region', { name: '园区仿真地图', exact: true }).waitFor()
    assert.equal(await admin.locator('.asset-workspace').evaluate(node => node.scrollWidth <= node.clientWidth), true)
    await screenshot(admin, 'assets-map-demo-390.png')
    await tab(admin, '资产台账').click()
    await chooseField(admin, '按站点筛选资产', '')
    await chooseField(admin, '按场景或类别筛选资产', 'scene:solar')
    await admin.evaluate(() => window.huinengAppearance.write({ mode: 'dark', shape: 'square' }))
    await admin.locator('html[data-theme="dark"]').waitFor()
    await screenshot(admin, 'assets-ledger-solar-390.png')
    await forecastLink.click()
    await solarPanel.locator('summary:focus').waitFor()
    assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(admin, 'assets-forecast-entry-390.png')
    await admin.setViewportSize(options.viewport)
    await admin.evaluate(() => window.huinengAppearance.write({ mode: 'dark', shape: 'square' }))
    await admin.goto(new URL('/#/sites?site=LOCAL-PARK-02', server).href)
    await admin.getByRole('region', { name: '站点天气' }).getByText('26.3 °C', { exact: true }).waitFor()
    await admin.goto(auditRoute)
    await button(admin, '操作审计').click()
    await admin.getByLabel('日志关键字').fill(demoAsset.code)
    await button(admin, '查询').click()
    await notice(admin, '新增资产')
    await notice(admin, '更新资产')
    assert.equal(await admin.getByText(demoAsset.notes, { exact: true }).count(), 0)
    assert.deepEqual(demoRequests, [], '演示资产仅写入当前浏览器')
    assert.deepEqual(amapRequests, [], '没有高德配置时保持站点列表，不请求高德资源')
    admin.off('request', track)
    const configuredMap = await adminContext.newPage()
    configuredMap.setDefaultTimeout(11_000)
    configuredMap.on('pageerror', error => errors.push(error.message))
    try { await testConfiguredMap(configuredMap, route) }
    finally { await configuredMap.close() }

    const managerSession = await command(adminContext, server, '/api/session/setup', administrator)
    await admin.goto(route)
    await admin.reload()
    await notice(admin, '当前范围还没有资产档案。')
    assert.equal(await demoRow.count(), 0, '正式 SQLite 不读取同浏览器的样例资产')
    const formal = { code: 'QA-IN1-073', name: '回归主进线测控', category: '测控仪表', siteId: station,
      owner: '值班长', notes: '临时库资产', deviceId: 'in1' }
    await register(admin, formal)
    const formalRow = assetRow(admin, formal.code)
    await button(formalRow, '详情').click()
    const realDetail = dialog(admin, '资产详情')
    const link = realDetail.locator('a[href^="#/sites"]')
    assert.equal(new URLSearchParams((await link.getAttribute('href')).split('?')[1]).get('device'), '@in1')
    await realDetail.getByRole('button', { name: '关闭详情' }).click()
    await checkAlignment(admin)
    await screenshot(admin, 'assets-ledger-formal-1366.png')

    const rowsResponse = await adminContext.request.get(new URL('/api/assets', server).href)
    assert.ok(rowsResponse.ok())
    const stored = (await rowsResponse.json()).assets[0]
    assert.equal(stored.areaId, '@local-low', '关联设备后区域随现有设备目录填入')
    assert.equal(stored.deviceId, 'in1')
    await button(formalRow, '编辑').click()
    await edit.getByLabel('责任人', { exact: true }).fill('未保存的输入')
    await putAsset(adminContext, server, managerSession, { ...stored, owner: '其他页面已更新' })
    await button(edit, '保存资产').click()
    await edit.getByRole('alert').waitFor()
    assert.equal(await edit.getByLabel('责任人', { exact: true }).inputValue(), '未保存的输入')
    await button(edit, '载入最新版本').click()
    await admin.waitForFunction(() => [...document.querySelectorAll('dialog input')].some(input => input.value === '其他页面已更新'))
    await chooseField(edit, '资产状态', 'maintenance')
    await button(edit, '保存资产').click()
    await formalRow.getByText('检修', { exact: true }).waitFor()
    await tab(admin, '资产地图').click()
    await admin.locator('[data-asset-map-site="@current-station"]').click()
    await weather.getByText(/天气服务未配置/).waitFor()
    await button(admin, '登记坐标').click()
    await admin.getByLabel('纬度', { exact: true }).fill('31.227')
    await admin.getByLabel('经度', { exact: true }).fill('121.511')
    const positionWrite = admin.waitForResponse(response => new URL(response.url()).pathname === '/api/asset-site-positions' && response.request().method() === 'PUT')
    await button(admin, '保存坐标').click()
    const positionResponse = await positionWrite
    assert.ok(positionResponse.ok(), await positionResponse.text())
    assert.equal(positionResponse.request().postDataJSON().coordinateSystem, 'GCJ02')
    assert.equal((await positionResponse.json()).coordinateSystem, 'GCJ02')
    await notice(admin, '站点位置已更新。')
    await admin.reload()
    await button(admin, '编辑坐标').click()
    assert.equal(await admin.getByLabel('纬度', { exact: true }).inputValue(), '31.227')
    assert.equal(await admin.getByLabel('经度', { exact: true }).inputValue(), '121.511')
    await button(admin, '取消').click()
    await screenshot(admin, 'assets-map-formal-1366.png')
    await tab(admin, '资产台账').click()
    const formalSolar = { code: 'QA-PV-001', name: '回归光伏阵列', category: '光伏组件', siteId: station,
      owner: '值班长', notes: '临时库光伏档案' }
    await register(admin, formalSolar)
    const memberAccount = await command(adminContext, server, '/api/accounts', reader, managerSession)
    const login = await command(memberContext, server, '/api/session/login', reader)
    const memberSession = await command(memberContext, server, '/api/session/password', { currentPassword: reader.password, newPassword: 'Assets-reader_After1!' }, login)
    await member.goto(route)
    await assetRow(member, formal.code).waitFor()
    assert.equal(await button(member, '登记资产').count(), 0)
    assert.equal(await button(assetRow(member, formal.code), '编辑').count(), 0)
    await notice(member, '只读')
    const memberForecast = member.getByRole('navigation', { name: '光伏预报' }).getByRole('link')
    await memberForecast.click()
    await member.locator('.solar-panel[open]').waitFor()
    assert.equal(await button(member, '编辑坐标').count(), 0)
    await button(assetRow(admin, formalSolar.code), '编辑').click()
    await chooseField(edit, '资产状态', 'retired')
    await button(edit, '保存资产').click()
    await assetRow(admin, formalSolar.code).getByText('已退役', { exact: true }).waitFor()
    await member.reload()
    await member.locator('[data-asset-map-site="@current-station"]').waitFor()
    assert.equal(await member.locator('.solar-panel').count(), 0)
    const unauthorizedWrite = await memberContext.request.put(new URL('/api/asset-site-positions', server).href, {
      headers: { Origin: new URL(server).origin, 'X-CSRF-Token': memberSession.csrfToken },
      data: { siteId: station, latitude: 30, longitude: 120, coordinateSystem: 'GCJ02', revision: 1 },
    })
    assert.equal(unauthorizedWrite.status(), 403)
    const revoked = await adminContext.request.put(new URL('/api/accounts', server).href, {
      headers: { Origin: new URL(server).origin, 'X-CSRF-Token': managerSession.csrfToken },
      data: { ...memberAccount, siteScope: [] },
    })
    assert.ok(revoked.ok(), await revoked.text())
    await member.reload()
    await member.getByRole('heading', { name: '当前账号没有可访问的站点', exact: true }).waitFor()
    const denied = await memberContext.request.get(new URL('/api/assets', server).href)
    assert.equal(denied.status(), 403)
    assert.deepEqual(errors, [])
  } finally {
    await Promise.all([adminContext.unrouteAll({ behavior: 'wait' }), memberContext.unrouteAll({ behavior: 'wait' })])
    await Promise.all([adminContext.close(), memberContext.close()])
  }
}
