import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { chooseField, selectField } from './select-fields.mjs'

const output = new URL('../.qa/settings-appearance/', import.meta.url)
await mkdir(output, { recursive: true })
const dist = process.env.HUINENG_TEST_DIST
const server = await createServer({ configFile: dist ? false : fileURLToPath(new URL('../vite.config.ts', import.meta.url)), root: dist,
  cacheDir: fileURLToPath(new URL('cache/', output)), server: { host: '127.0.0.1', port: 0, hmr: false },
})
await server.listen()
const base = server.resolvedUrls.local[0]
const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
  ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
const appearanceKey = 'huineng.appearance.v1'
const menuKey = 'huineng.menu-visibility.v1.demo'
const startupKey = 'huineng.start-page.v1.demo'
const customerOrigin = 'http://127.0.0.1:18731'
const providerOrigin = 'http://127.0.0.1:18732'
const demo = { mode: 'demo', canSetup: true, user: null }
const limited = { mode: 'authenticated', canSetup: false, user: {
  id: 'appearance-limited', username: 'appearance-limited', name: '设置验收', administrator: false,
  permissions: ['monitor.view'], siteScope: [], mustChangePassword: false,
} }
const errors = []
const button = (page, name) => page.getByRole('button', { name, exact: true })
const tab = (page, name) => page.getByRole('navigation', { name: '设置分区' }).getByRole('link', { name, exact: true })
const nav = page => page.getByRole('navigation', { name: '业务导航' })
const input = (page, group, value) => page.locator(`input[name=${JSON.stringify(group)}][value=${JSON.stringify(value)}]`)
const appearance = page => page.locator('.settings-appearance')
const storedAppearance = page => page.evaluate(key => localStorage.getItem(key), appearanceKey)
const industrial = page => input(page, 'appearance-shape', 'industrial')
const readout = page => page.locator('.topbar .readout')
const menu = page => page.getByRole('region', { name: '左栏菜单' })
const shot = (page, name) => page.screenshot({ path: fileURLToPath(new URL(name, output)), animations: 'disabled' })

async function fixture({ viewport = { width: 1366, height: 768 }, initial = {}, session = demo, bridge = false, blocked = false, points = [] } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: 'no-preference' })
  context.on('page', page => {
    page.setDefaultTimeout(9000)
    page.on('pageerror', error => errors.push(error.stack))
  })
  await context.addInitScript(({ initial, blocked, appearanceKey, startupKey, menuKey }) => {
    if (window.location.protocol !== 'http:' || window.location.origin === 'http://127.0.0.1:18732' || window.top !== window) return
    if (!localStorage.getItem('settings-fixture-initialized')) {
      for (const [key, value] of Object.entries(initial)) localStorage.setItem(key, value)
      localStorage.setItem('settings-fixture-initialized', '1')
    }
    if (!blocked) return
    for (const method of ['setItem', 'removeItem']) {
      const original = Storage.prototype[method]
      Storage.prototype[method] = function (key, value) {
        if ([appearanceKey, startupKey, menuKey].includes(key)) throw new DOMException('No space', 'QuotaExceededError')
        return original.call(this, key, value)
      }
    }
  }, { initial, blocked, appearanceKey, startupKey, menuKey })

  if (bridge) {
    await context.route(customerOrigin + '/**', async route => {
      const address = new URL(route.request().url())
      const response = await fetch(new URL(address.pathname + address.search, base))
      return route.fulfill({ status: response.status, contentType: response.headers.get('content-type') ?? undefined,
        body: Buffer.from(await response.arrayBuffer()) })
    })
    await context.route(providerOrigin + '/**', route => {
      if (!route.request().url().endsWith('/authorization-bridge.html')) {
        errors.push('收到未预期的服务方请求 ' + route.request().url())
        return route.abort()
      }
      const snapshot = {
        type: 'huineng:authorization-snapshot', version: 1, customerId: 'LOCAL-PARK', revision: 5,
        authorization: { status: 'active', startsAt: null, endsAt: '2099-12-31', modules: ['monitoring'], quotas: { sites: null, users: null } },
      }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><script>
        addEventListener('message', event => {
          if (event.origin === ${JSON.stringify(customerOrigin)} && event.source === parent) {
            setTimeout(() => parent.postMessage(${JSON.stringify(snapshot)}, event.origin), 120);
          }
        })
      </script>` })
    })
  }
  await context.route('**/api/**', route => {
    const request = route.request()
    assert.equal(request.method(), 'GET', '个人设置应保存在本机浏览器')
    switch (new URL(request.url()).pathname) {
      case '/api/session': return route.fulfill({ json: session })
      case '/api/telemetry': return route.fulfill({ json: { scenario: 'normal', timestamp: Date.now(), points } })
      case '/api/alarms': return route.fulfill({ json: { source: 'simulation', events: [] } })
      default: return route.fulfill({ status: 404, json: { error: '验收未模拟该服务' } })
    }
  })
  const url = bridge ? customerOrigin + '/' : base
  return { context, url, page: await context.newPage() }
}

async function status(scope, label) {
  await scope.getByRole('status').filter({ hasText: label }).waitFor()
}

async function layout(page, width) {
  const viewport = await page.evaluate(() => [document.documentElement.clientWidth, document.documentElement.scrollWidth])
  assert.deepEqual(viewport, [width, width])
}

async function expectIndustrial(page) {
  await page.locator('html[data-ui="industrial"][data-shape="square"][data-accent="blue"]').waitFor()
  assert.equal(await industrial(page).isChecked(), true)
  assert.equal(await page.locator('.industrial-preview').count(), 0)
  assert.equal(new URL(page.url()).searchParams.has('ui'), false)
  assert.equal(JSON.parse(await storedAppearance(page)).shape, 'industrial')
}

async function checkPreviewSave({ page, url }) {
  const before = await storedAppearance(page)
  await page.goto(url + '?ui=industrial#/settings')
  await page.locator('html[data-ui="industrial"][data-shape="square"] .industrial-preview').waitFor()
  await button(page, '退出预览').waitFor()
  await input(page, 'appearance-mode', 'light').check()
  await page.locator('html[data-theme="light"]').waitFor()
  assert.equal(await storedAppearance(page), before, '试用期间不写入本机偏好')
  await button(page, '使用工业风').click()
  await page.waitForURL(url + '#/settings')
  await expectIndustrial(page)
  assert.equal(JSON.parse(await storedAppearance(page)).mode, 'dark', '只保存工业风，不保存预览时临时切换的浅色模式')
  await layout(page, 390)
  await button(page, '恢复默认外观').click()
  await status(appearance(page), '已恢复默认外观')
  await page.locator('html[data-theme="dark"][data-accent="blue"][data-shape="electric-v1"]:not([data-ui])').waitFor()
  assert.equal(await input(page, 'appearance-shape', 'electric-v1').isChecked(), true)
  assert.equal(await storedAppearance(page), null)
}

try {
  // Capture the default desktop menu in a fresh profile, before compatibility tests change the theme.
  for (const viewport of [{ width: 1893, height: 910 }, { width: 2560, height: 1440 }]) {
    const fresh = await fixture({ viewport })
    await fresh.page.goto(fresh.url + '#/settings?tab=menu')
    await menu(fresh.page).waitFor()
    await fresh.page.locator('html[data-theme="dark"][data-shape="electric-v1"][data-accent="blue"]:not([data-ui])').waitFor()
    assert.equal(await storedAppearance(fresh.page), null)
    await fresh.page.evaluate(() => document.fonts.ready)
    await layout(fresh.page, viewport.width)
    assert.ok(await menu(fresh.page).evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
    await shot(fresh.page, `menu-electric-v1-${viewport.width}x${viewport.height}.png`)
    await fresh.context.close()
  }

  const first = await fixture({ viewport: { width: 390, height: 844 } })
  await first.page.goto(first.url + '#/settings')
  await appearance(first.page).waitFor()
  const electric = first.page.locator('html[data-theme="dark"][data-shape="electric-v1"][data-accent="blue"]')
  await electric.waitFor()
  assert.equal(await first.page.locator('meta[name="theme-color"]').getAttribute('content'), '#071b35')
  assert.equal(await storedAppearance(first.page), null)
  assert.equal(await input(first.page, 'appearance-shape', 'electric-v1').isChecked(), true)
  for (const [shape, surface] of [['electric-v2', '#06172a'], ['clarity', '#111624']]) {
    await first.page.locator('.shape-' + shape + ' .choice-label').click()
    assert.equal(JSON.parse(await storedAppearance(first.page)).shape, shape)
    await first.page.reload()
    await first.page.locator('html[data-shape="' + shape + '"] .settings-appearance').waitFor()
    assert.equal(await input(first.page, 'appearance-shape', shape).isChecked(), true)
    assert.equal(await first.page.locator('meta[name="theme-color"]').getAttribute('content'), surface)
    assert.equal(await first.page.locator('.appearance-colors').count(), 0)
    await layout(first.page, 390)
  }
  await input(first.page, 'appearance-shape', 'square').check()
  await first.page.reload()
  await first.page.locator('html[data-shape="square"] .settings-appearance').waitFor()
  assert.equal(await input(first.page, 'appearance-shape', 'square').isChecked(), true)
  await first.page.evaluate(key => localStorage.setItem(key, '{invalid'), appearanceKey)
  await first.page.reload()
  await electric.waitFor()
  await first.context.close()

  const desktop = await fixture({ initial: { [appearanceKey]: JSON.stringify({ mode: 'light', accent: 'teal' }),
    [menuKey]: JSON.stringify(['solar-monitoring']) },
    points: [{ id: 'in1.p', name: '进线功率', device: '进线柜', value: 123.45, unit: 'kW', quality: 'good', time: Date.now() }] })
  const { page, url } = desktop
  await page.goto(url + '#/settings')
  await appearance(page).waitFor()
  assert.deepEqual(await page.locator('html').evaluate(element => ({ theme: element.dataset.theme, accent: element.dataset.accent,
    shape: element.dataset.shape, motion: element.dataset.motion })), { theme: 'light', accent: 'teal', shape: 'square', motion: 'full' })
  await input(page, 'appearance-mode', 'dark').focus()
  await input(page, 'appearance-mode', 'dark').press('Space')
  await input(page, 'appearance-shape', 'round').focus()
  await input(page, 'appearance-shape', 'round').press('Space')
  await page.locator('html[data-shape="round"]').waitFor()
  await readout(page).filter({ hasText: '123.45 kW' }).waitFor()
  const openedAt = await page.evaluate(() => performance.timeOrigin)
  for (const shape of ['square', 'glass', 'glass-v2', 'glass-v3', 'electric-v2', 'clarity', 'electric-v1']) {
    await input(page, 'appearance-shape', shape).check()
    await page.locator('html[data-shape="' + shape + '"]').waitFor()
    await readout(page).filter({ hasText: '123.45 kW' }).waitFor()
    await layout(page, 1366)
  }
  assert.equal(JSON.parse(await storedAppearance(page)).accent, 'teal')
  assert.equal(await page.locator('html').getAttribute('data-accent'), 'blue')
  assert.match(await page.locator('.workbench').evaluate(el => getComputedStyle(el).backgroundImage), /grid-valley\.webp/)
  await industrial(page).check()
  await expectIndustrial(page)
  await readout(page).filter({ hasText: '123.45 kW' }).waitFor()
  assert.equal(await page.evaluate(() => performance.timeOrigin), openedAt, '选择工业风不刷新页面')
  await layout(page, 1366)
  await shot(page, 'industrial-1366.png')
  await page.reload()
  await expectIndustrial(page)
  await readout(page).filter({ hasText: '123.45 kW' }).waitFor()
  const reloadedAt = await page.evaluate(() => performance.timeOrigin)
  await input(page, 'appearance-shape', 'flat').focus()
  await input(page, 'appearance-shape', 'flat').press('Space')
  await page.locator('html[data-shape="flat"][data-accent="teal"]:not([data-ui])').waitFor()
  await readout(page).filter({ hasText: '123.45 kW' }).waitFor()
  assert.equal(await page.evaluate(() => performance.timeOrigin), reloadedAt, '切回原有风格不刷新页面')
  assert.equal(JSON.parse(await storedAppearance(page)).shape, 'flat')
  await input(page, 'appearance-accent', 'blue').focus()
  await input(page, 'appearance-accent', 'blue').press('Space')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('html[data-motion="reduce"]').waitFor()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.locator('html[data-motion="full"]').waitFor()
  await button(page, '减少动效').click()
  await page.locator('html[data-motion="reduce"]').waitFor()
  assert.equal(await button(page, '减少动效').evaluate(element => getComputedStyle(element).transitionProperty), 'none')
  assert.equal(await page.getByRole('combobox', { name: '启动首页', exact: true }).getAttribute('data-search-select-trigger'), '')
  const startControl = page.getByRole('combobox', { name: '启动首页', exact: true })
  await startControl.focus()
  await startControl.press('Enter')
  const searchPage = page.getByRole('searchbox', { name: '搜索启动页面' })
  await searchPage.fill('测点')
  await page.getByRole('option', { name: '实时测点', exact: true }).waitFor()
  await searchPage.press('ArrowDown')
  await searchPage.press('Enter')
  assert.equal(await selectField(page, '启动首页').inputValue(), 'points')
  await status(appearance(page), '启动首页已保存。')
  assert.equal(new URL(page.url()).hash, '#/settings', '修改启动首页不立即导航')
  await layout(page, 1366)
  await shot(page, 'appearance-1366.png')

  await tab(page, '菜单').click()
  const search = menu(page).getByRole('searchbox', { name: '搜索菜单' })
  await search.fill('光伏监控')
  const solar = menu(page).getByRole('checkbox', { name: '光伏监控', exact: true })
  assert.equal(await solar.isChecked(), false)
  assert.equal(await menu(page).getByRole('checkbox').count(), 1)
  await solar.focus()
  await solar.press('Space')
  await button(page, '应用菜单').click()
  await status(menu(page), '菜单设置已保存。')
  assert.equal(new URL(page.url()).hash, '#/settings?tab=menu')
  await nav(page).getByRole('button', {name: '光储与微网'}).click()
  await nav(page).getByRole('link', { name: '光伏监控', exact: true }).waitFor()

  await search.fill('实时测点')
  await menu(page).getByRole('checkbox', { name: '实时测点', exact: true }).uncheck()
  const parallel = await desktop.context.newPage()
  await parallel.goto(url + '#/settings?tab=menu')
  await menu(parallel).waitFor()
  await parallel.evaluate(key => localStorage.setItem(key, JSON.stringify(['carbon-analysis'])), menuKey)
  await page.waitForFunction(key => localStorage.getItem(key) === '["carbon-analysis"]', menuKey)
  await button(page, '应用菜单').click()
  assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).sort(), menuKey), ['carbon-analysis', 'points'])
  await tab(page, '外观').click()
  assert.equal(await selectField(page, '启动首页').inputValue(), 'unavailable')
  assert.equal(await selectField(page, '启动首页').locator('option[value="points"]').count(), 0)

  await tab(page, '菜单').click()
  await search.fill('')
  await menu(page).getByRole('button', { name:'光储与微网', exact:true }).click()
  await button(page, '配电').click()
  assert.equal(await menu(page).getByRole('checkbox', { name: '储能监控', exact: true }).isChecked(), false)
  await button(page, '撤销更改').click()
  assert.equal(await menu(page).getByRole('checkbox', { name: '储能监控', exact: true }).isChecked(), true)
  await button(page, '全部').click()
  await button(page, '应用菜单').click()
  await status(menu(page), '菜单设置已保存。')
  await shot(page, 'menu-flat-1366.png')

  const startup = await desktop.context.newPage()
  await startup.goto(url)
  await startup.waitForURL('**/#/points')
  const deepLink = await desktop.context.newPage()
  await deepLink.goto(url + '#/settings?tab=menu')
  await menu(deepLink).waitFor()
  await tab(deepLink, '外观').click()
  assert.equal(await button(deepLink, '减少动效').getAttribute('aria-pressed'), 'true')
  await deepLink.goBack()
  assert.equal(new URL(deepLink.url()).hash, '#/settings?tab=menu')
  await desktop.context.close()

  const phone = await fixture({ viewport: { width: 390, height: 844 } })
  await phone.page.goto(phone.url + '#/settings')
  await appearance(phone.page).waitFor()
  await layout(phone.page, 390)
  await shot(phone.page, 'appearance-390.png')
  await tab(phone.page, '菜单').click()
  await button(phone.page, '光储').click()
  await button(phone.page, '应用菜单').click()
  await status(menu(phone.page), '菜单设置已保存')
  await layout(phone.page, 390)
  await shot(phone.page, 'menu-390.png')
  await checkPreviewSave(phone)
  await phone.context.close()

  const blocked = await fixture({ blocked: true })
  await blocked.page.goto(blocked.url + '#/settings')
  await appearance(blocked.page).waitFor()
  await button(blocked.page, '减少动效').click()
  await status(appearance(blocked.page), '浏览器未能保存')
  await chooseField(blocked.page, '启动首页', 'points')
  await status(appearance(blocked.page), '浏览器未能保存')
  await tab(blocked.page, '菜单').click()
  await button(blocked.page, '光储').click()
  await button(blocked.page, '应用菜单').click()
  await status(menu(blocked.page), '浏览器未能保存')
  await blocked.context.close()

  const formal = await fixture({ session: limited, initial: { 'huineng.start-page.v1.account.appearance-limited': 'points' } })
  await formal.page.goto(formal.url + '#/settings')
  await appearance(formal.page).waitFor()
  assert.equal(await selectField(formal.page, '启动首页').locator('option[value="points"]').count(), 0)
  assert.equal(await selectField(formal.page, '启动首页').inputValue(), 'unavailable')
  await tab(formal.page, '菜单').click()
  await menu(formal.page).getByText('当前没有可调整的菜单入口。').waitFor()
  assert.equal(await menu(formal.page).getByRole('checkbox', { name: '实时测点', exact: true }).count(), 0)
  await formal.context.close()

  const local = await fixture({ bridge: true, initial: { [startupKey]: 'energy' } })
  await local.page.goto(local.url)
  await local.page.waitForURL('**/#/project-hub')
  await local.page.getByRole('button', { name: '用能与碳排' }).click()
  await local.page.locator('.platform-nav a[href="#/energy"] .nav-feature-lock').waitFor()
  assert.equal(await local.page.title(), '汇能智能 · 综合能源监测平台')
  assert.equal(await local.page.locator('.platform-nav a[href="#/project-hub"][aria-current="page"]').count(), 1, '个人首页未授权时应回退到企业项目首页')
  await local.page.goto(local.url + '#/settings')
  await appearance(local.page).waitFor()
  assert.equal(await selectField(local.page, '启动首页').locator('option[value="energy"]').count(), 0, '未授权的页面不可作为首页')
  await tab(local.page, '菜单').click()
  await menu(local.page).getByRole('searchbox', { name:'搜索菜单' }).fill('光伏监控')
  assert.equal(await menu(local.page).getByRole('checkbox', { name: '光伏监控', exact: true }).isChecked(), true, '本地项目菜单仍可按个人偏好调整')
  await local.context.close()
  assert.deepEqual(errors, [])
  console.log('Settings Edge passed: legacy data, industrial style and preview, keyboard search, reduced motion, menu changes, permissions and startup routes')
} finally {
  await browser.close()
  await server.close()
}
