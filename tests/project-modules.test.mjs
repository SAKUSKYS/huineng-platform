import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import vue from '@vitejs/plugin-vue'
import { createServer } from 'vite'

const read = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'))
const catalog = read('provider/site/customer-page-catalog.json')
const enterprise = read('projects/enterprise-demo/project.json')
const powerRoom = read('projects/power-room/project.json')
const distribution = { home: powerRoom.home, modules: powerRoom.modules, profile: powerRoom.profile, name: powerRoom.inventory.name }
const excluded = ['solar-monitoring', 'storage', 'microgrid', 'solar-analysis', 'storage-analysis', 'microgrid-analysis', 'carbon-analysis']

// Isolate module-level state just as opening a new project on a separate origin would.
async function withProject(project, check, hash = '#/') {
  const vite = await createServer({ configFile: false, appType: 'custom', logLevel: 'silent',
    plugins: [vue()], optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
  const prefs = new Map([['huineng.start-page.v1.demo', 'solar-monitoring'],
    ['huineng.menu-visibility.v1.demo', '["microgrid","history"]']])
  globalThis.window = { location: { hash, origin: 'https://example.invalid' }, addEventListener() {},
    localStorage: { getItem: key => prefs.get(key) ?? null } }
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { value: window.localStorage, configurable: true })
  globalThis.document = { getElementById: id => id === 'project-modules' && project ? { textContent: JSON.stringify(project) } : null }
  try {
    const load = name => vite.ssrLoadModule('/src/' + name + '.ts')
    const menu = await load('platformMenu')
    const { session } = await load('session')
    session.value = { mode: 'demo', canSetup: true, user: null }
    const { canOpen } = await load('permissions')
    const { readLocation } = await load('navigation')
    const routes = [menu.menuHome.route, ...menu.menuEntries.flatMap(group => group.links.map(link => link.route))]
    await check({ load, vite, menu, routes, session, canOpen, deepLink: hash => canOpen(readLocation(hash).route) })
  } finally {
    delete globalThis.window
    delete globalThis.document
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
    else delete globalThis.localStorage
    await vite.close()
  }
}

test('distribution keeps all shared pages, blocks disabled deep links and ignores stale menu preferences', () =>
  withProject(distribution, async ({ load, menu, routes, session, canOpen, deepLink }) => {
    const expected = catalog.templates.find(template => template.id === 'distribution').routeIds
    assert.equal(menu.isDistributionProject, true)
    assert.equal(menu.menuHome.route, 'twin')
    assert.equal(routes.length, 41)
    for (const view of ['fire-monitoring','equipment-monitoring','vision-monitoring']) assert.ok(routes.includes(view))
    assert.deepEqual(new Set(routes), new Set(expected))
    for (const id of [...expected, 'device', 'account-setup', 'permission-groups', 'organization', 'settings', 'notifications']) {
      assert.equal(canOpen(id), true, id)
    }
    assert.equal(deepLink('#/display?hours=6'), true)
    assert.equal(deepLink('#/device?device=hv-in'), true)
    assert.equal(deepLink('#/points?point=in1.p'), true)
    for (const id of excluded) {
      assert.equal(menu.isMenuRoute(id), false)
      assert.equal(deepLink('#/' + id.toUpperCase() + '/?site=test'), false)
      assert.ok(menu.menuTemplates.every(template => !template.routes.has(id)))
    }
    assert.equal(menu.menuTemplates.some(template => template.id === 'renewable'), false)
    const { defaultStart, preferredStartRoute } = await load('startupPreference')
    assert.equal((await load('menuPreferences')).menuVisible('solar-monitoring'), false)
    assert.equal(defaultStart.value.route, 'twin')
    assert.equal(preferredStartRoute.value, undefined)
    assert.deepEqual([...(await load('menuPreferences')).hiddenMenuRoutes.value], ['history'])
    session.value = { mode: 'authenticated', user: { administrator: false, permissions: ['monitor.view'], siteScope: [] } }
    assert.equal(deepLink('#/display'), false)
    for (const view of ['fire-monitoring','equipment-monitoring','vision-monitoring']) assert.equal(deepLink('#/' + view), false)
    assert.equal(deepLink('#/accounts'), false)
    assert.equal(deepLink('#/account'), true)
    const { canReadHistory } = await load('permissions')
    session.value = { mode: 'authenticated', user: { permissions: ['monitor.view', 'devices.view'], siteScope: ['@current-station'] } }
    assert.equal(canOpen('device'), true)
    assert.equal(deepLink('#/display'), true)
    assert.equal(canReadHistory(), false)
    session.value = { mode: 'authenticated', user: { administrator: true, permissions: ['monitor.view', 'analysis.view'] } }
    assert.equal(canReadHistory(), true)
    assert.equal(canOpen('history'), true)
    for (const id of excluded) assert.equal(canOpen(id), false)
  }))

test('distribution uses one local site for telemetry, accounts, monitoring and assets', () =>
  withProject(distribution, async ({ load }) => {
    const { currentStation, currentInventory } = await load('siteInventory')
    const points = powerRoom.inventory.devices.map(id => ({ id: id + '.p', device: id }))
    const foreign = { projects: [], sites: [{ id: 'LOCAL-PARK-02', name: '西区配电站', projectId: null }] }
    for (const demo of [true, false]) {
      const { sites } = currentInventory(demo, foreign, points)
      assert.deepEqual(sites.map(site => [site.id, site.name]), [[currentStation, distribution.name]])
      assert.deepEqual(sites[0].devices.map(device => device.telemetryDeviceCode), powerRoom.inventory.devices)
      assert.equal(sites[0].areas.length, 2)
    }
    assert.deepEqual((await load('customerDemo')).demoSiteScope('demo-viewer'), [currentStation])
    assert.deepEqual((await load('stationMonitoring')).stationDemoSites.map(site => site.id), [currentStation])
    const { demoAssetDirectory, projectAssetCategory } = await load('assetManagement')
    const { assets, positions } = demoAssetDirectory()
    assert.ok(assets.length && assets.every(asset => asset.siteId === currentStation && projectAssetCategory(asset.category)))
    assert.deepEqual(positions.map(item => item.siteId), [currentStation])
    for (const category of ['光伏组件', '储能电池', '充电设施']) assert.equal(projectAssetCategory(category), false)
  }))

test('the local distribution site uses its own provider identity and remains independent on other customer origins', () =>
  withProject(distribution, async ({ load, session }) => {
    window.location.origin = 'http://127.0.0.1:18741'
    session.value = { mode: 'demo', serviceTicketsDemo: true }
    const bridge = await load('localProviderBridge')
    assert.equal(bridge.localProviderCustomer, 'HN-ROOM')
    assert.equal(bridge.localProviderDemoEnabled.value, true)
    for (const origin of ['http://127.0.0.1:18731', 'https://customer.invalid']) {
      window.location.origin = origin
      session.value = { mode: 'demo', serviceTicketsDemo: true }
      assert.equal(bridge.localProviderDemoEnabled.value, false)
    }
  }))

test('custom module lists control related pages and display alias independently of the profile', () =>
  withProject({ home: 'points', modules: ['points', 'history'] }, async ({ menu, routes, deepLink }) => {
    assert.deepEqual(routes, ['points', 'history'])
    assert.deepEqual(menu.menuTemplates.map(template => template.id), ['complete'])
    for (const route of ['screen', 'display', 'device', 'permission-groups', 'organization', 'account-setup']) {
      assert.equal(deepLink('#/' + route), false)
    }
    assert.equal(deepLink('#/settings'), true)
  }))

test('shared settings, assets and metering stay in the distribution scope even with a stale water-meter link', () =>
  withProject(distribution, async ({ vite }) => {
    const render = async (name, props) => renderToString(createSSRApp((await vite.ssrLoadModule('/src/' + name + '.vue')).default, props))
    const menu = await render('MenuSettings')
    const assets = await render('AssetManagementPage', { points: [] })
    const metering = await render('MeteringPage')
    assert.match(menu, /三维看板/)
    assert.match(menu, /一次接线图/)
    assert.match(assets, /主进线测控装置/)
    assert.match(metering, /配电总表/)
    assert.doesNotMatch(menu + assets + metering, /光伏|光储|储能|微电网|微网分析|能碳|充电设施|西区配电站|进水总表|燃气总表/)
  }, '#/metering?medium=water&meter=W-1'))

test('device and alarm views still show live readings without sending unauthorized history requests', t =>
  withProject(distribution, async ({ load, vite, session }) => {
    const calls = []
    t.mock.method(globalThis, 'fetch', async path => {
      calls.push(path)
      return Response.json({ assets: [], events: [], samples: [] })
    })
    const { provideAlarmFeed } = await load('useMonitoringFeed')
    const { default: DevicePage } = await vite.ssrLoadModule('/src/DevicePage.vue')
    const { default: AlarmReviewPane } = await vite.ssrLoadModule('/src/AlarmReviewPane.vue')
    const now = Date.now()
    const points = [{ id: 'in1.p', name: '有功功率', unit: 'kW', device: '进线柜', quality: 'good', value: 47, time: now }]
    const events = [{ id: 'overload', pointId: 'in1.p', device: '进线柜', level: 2, message: '越限', start: now - 90000, end: null }]
    const render = () => renderToString(createSSRApp({
      setup() {
        provideAlarmFeed()
        return () => [h(DevicePage, { points, timestamp: now, telemetryError: false }),
          h(AlarmReviewPane, { points, events, now, mode: 'replay', chooseHref: () => '#/', dispositionHref: () => '#/' })]
      },
    }))
    const permissions = ['monitor.view', 'devices.view', 'alarms.view']
    session.value = { mode: 'authenticated', user: { permissions } }
    const page = await render()
    assert.match(page, /47 kW/)
    assert.equal(page.match(/当前账号没有历史测点查看权限/g)?.length, 2)
    assert.equal(calls.filter(path => path.startsWith('/api/history?')).length, 0)
    session.value = { mode: 'authenticated', user: { permissions: [...permissions, 'analysis.view'] } }
    assert.doesNotMatch(await render(), /当前账号没有历史测点查看权限/)
    assert.equal(calls.filter(path => path.startsWith('/api/history?')).length, 2)
  }, '#/device?device=in1'))

test('the default enterprise project retains its full catalog and saved start page', () =>
  withProject(undefined, async ({ load, menu, routes, canOpen, session }) => {
    assert.equal(menu.isDistributionProject, false)
    assert.equal(menu.menuHome.route, 'project-hub')
    assert.equal(menu.menuHome.label, '企业总览')
    assert.deepEqual([...routes].sort(), [...enterprise.modules].sort(), '每个业务模块仅保留一个菜单入口')
    assert.deepEqual(menu.menuEntries.find(g => g.id === 'renewable').links.map(l => l.route),
      ['solar-monitoring', 'solar-analysis', 'storage', 'storage-analysis', 'microgrid', 'microgrid-analysis'])
    assert.deepEqual(menu.menuTemplates.map(template => template.id), catalog.templates.map(template => template.id))
    for (const id of excluded) assert.equal(canOpen(id), true)
    assert.equal((await load('startupPreference')).preferredStartRoute.value, 'solar-monitoring')
    assert.equal((await load('siteInventory')).currentInventory(true, undefined, []).sites.length, 2)
    session.value = { mode: 'authenticated', user: { permissions: ['devices.view'] } }
    assert.equal(canOpen('history'), false)
    assert.equal((await load('permissions')).canReadHistory(), true)
  }))
