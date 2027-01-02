import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { testAccounts } from './accounts.mjs'
import { command, testDashboardWidgets, testMyDashboard, testServiceTickets } from './customer-tools.mjs'
import { testEventNotices, testNotificationSettings } from './event-notices.mjs'
import { chooseField, selectField } from './select-fields.mjs'
import { testSvgLayout } from './svg-layout.mjs'
import { testValueMotion } from './value-motion.mjs'
import { testTitleLayout } from './title-layout.mjs'
import { testSiteInventory } from './site-inventory.mjs'
import { testPowerQuality } from './power-quality.mjs'
import { testPlatformAuthorization } from './platform-authorization.mjs'
import { testSiteScope } from './site-scope.mjs'
import { testAssetManagement } from './asset-management.mjs'
import { testDeviceTopologySpares } from './device-topology-spares.mjs'
import { testWorkOrderCosts } from './workorder-costs.mjs'
import { testMessageInbox } from './message-inbox.mjs'
import { testCustomerRoutes } from './customer-routes.mjs'
import { testCustomerPlatformConfig } from './customer-platform-config.mjs'
import { testSettingsPage } from './settings-page.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const shots = process.env.HUINENG_TEST_SHOTS ? path.resolve(process.env.HUINENG_TEST_SHOTS) : path.join(root, '.qa')
const viewport = { width: 1366, height: 768 }
const errors = []
const liveRequests = []

function startServer(database) {
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
  const staticDirectory = process.env.HUINENG_TEST_DIST
  const args = staticDirectory
    ? ['-B', '-c', 'import sys; from server import HuinengServer; server = HuinengServer(0, sys.argv[1], dist=sys.argv[2]); print(f"http://127.0.0.1:{server.server_port}/", flush=True); server.serve_forever()', database, path.resolve(staticDirectory)]
    : ['-B', 'server.py', '--port', '0', '--db', database]
  return spawn(python, args, {
    cwd: root,
    env: { ...process.env, PYTHONUTF8: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}

function serverUrl(server) {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: server.stdout })
    const timeout = setTimeout(() => complete(new Error('本地测试服务启动超时。')), 10000)
    const exited = (code) => complete(new Error(`本地测试服务已退出，状态 ${code}。`))
    function complete(error, url) {
      clearTimeout(timeout)
      server.off('exit', exited)
      server.off('error', complete)
      lines.close()
      if (error) reject(error)
      else resolve(url)
    }
    server.once('exit', exited)
    server.once('error', complete)
    lines.on('line', (line) => {
      const url = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
      if (url) complete(null, url)
    })
  })
}

function collectApi(page, entries) {
  page.on('request', (request) => {
    const endpoint = new URL(request.url()).pathname
    if (endpoint.startsWith('/api/')) entries.push([request.method(), endpoint, request.headers()['x-role']])
  })
}

function verifyReadOnly(requests, endpoints) {
  for (const [method, endpoint, role] of requests) {
    assert.equal(method, 'GET')
    assert.ok(endpoint === '/api/session' || endpoints.includes(endpoint), `只读页访问了 ${endpoint}`)
    assert.equal(role, undefined)
  }
}

function watchPage(page) {
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(7000)
  return page
}

const item = (page, id) => page.locator(`[data-item-id="${id}"]`)
const wire = (page, id) => page.locator(`[data-wire-id="${id}"]`).locator('polyline').first()
const port = (page, id, side) => page.locator(`[data-port-item="${id}"][data-port="${side}"]`)
const diagram = (page) => page.getByRole('group', { name: '配电一次图画布' })
const inspector = (page) => page.locator('.inspector')
const button = (page, name) => page.getByRole('button', { name, exact: true })
const heading = (page, name) => page.getByRole('heading', { name, level: 1, exact: true })
const navigation = (page) => page.getByRole('navigation', { name: '业务导航' })

async function navigate(page, name, group) {
  const nav = navigation(page)
  if (await page.locator('.topbar-toggle').getAttribute('aria-expanded') === 'false') await button(page, '展开导航').click()
  if (group) {
    const entry = nav.getByRole('button', { name: group, exact: true })
    if (await entry.getAttribute('aria-expanded') === 'false') await entry.click()
  }
  await nav.getByRole('link', { name, exact: true }).click()
}

async function pickTrendPoint(page, id, name, device) {
  const directory = page.getByRole('complementary', { name: '趋势测点目录' })
  await directory.getByRole('searchbox').fill(id)
  await directory.locator('.directory-device').filter({ hasText: device }).getByRole('button', { name, exact: true }).click()
  await page.locator('.chart-title-group code').filter({ hasText: id }).waitFor()
}

async function testStableSidebar(browser, url) {
  const destinations = [
    ['运行总览', '实时监测'], ['实时测点', '实时监测'], ['我的看板', '实时监测'], ['历史趋势', '数据分析'],
    ['用能分析', '用能与碳排'], ['负荷分析', '用能与碳排'], ['告警中心', '告警运维'], ['联动规则', '告警运维'],
  ]
  for (const viewport of [{ width: 1920, height: 960 }, { width: 1366, height: 768 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce' })
    try {
      const page = watchPage(await context.newPage())
      await page.goto(url)
      await heading(page, '企业总览').waitFor()
      assert.equal(new URL(page.url()).hash, '#/project-hub')
      const menu = navigation(page)
      if (viewport.width === 390) await button(page, '展开导航').click()
      const home = menu.getByRole('link', { name: '企业总览', exact: true })
      assert.equal(await home.getAttribute('aria-current'), 'page')
      // The enterprise shell starts collapsed. Compare the same fully expanded tree on every route.
      const toggles = menu.locator('.nav-group-toggle')
      assert.ok(await toggles.count() > 0)
      for (const toggle of await toggles.all()) {
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
        await toggle.click()
        assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
      }
      const layout = async () => {
        if (await page.locator('.topbar-toggle').getAttribute('aria-expanded') === 'false') await button(page, '展开导航').click()
        return menu.locator('.nav-group').evaluateAll(groups => groups.map(group => Array.from(group.querySelectorAll('a')).map(link => {
          const scroll = link.closest('.nav-scroll')
          const bounds = link.getBoundingClientRect()
          const visible = scroll.getBoundingClientRect()
          const style = getComputedStyle(link)
          return {
            label: link.textContent.trim(), x: Math.round(bounds.x - visible.x), y: Math.round(bounds.y - visible.y + scroll.scrollTop),
            height: bounds.height, font: style.fontSize, indent: style.paddingInlineStart,
          }
        })))
      }
      const expected = await layout()
      for (const group of expected) {
        assert.ok(group.length > 0 && group[0].height > 0)
        assert.ok(group.every(item => item.x === group[0].x && item.height === group[0].height && item.font === group[0].font && item.indent === group[0].indent))
      }
      for (const [name, group] of destinations) {
        await navigate(page, name, group)
        await heading(page, name).waitFor()
        assert.deepEqual(await layout(), expected, `${viewport.width}px ${name} 不应改变导航位置与样式`)
        assert.equal(await menu.getByRole('link', { name, exact: true }).getAttribute('aria-current'), 'page')
      }
      await navigate(page, '实时测点', '实时监测')
      await heading(page, '实时测点').waitFor()
      await page.locator('[data-runtime-point]').first().waitFor()
      await layout()
      const scroll = menu.locator('.nav-scroll')
      await scroll.evaluate(container => { container.scrollTop = 0 })
      const active = menu.getByRole('link', { name: '实时测点', exact: true })
      const dimensions = await active.evaluate(link => {
        const nav = link.closest('nav').getBoundingClientRect()
        const row = link.getBoundingClientRect()
        const header = document.querySelector('.topbar').getBoundingClientRect()
        const fill = getComputedStyle(link).backgroundColor
        const base = getComputedStyle(link.closest('nav')).backgroundColor
        return { nav: nav.width, row: row.height, header: header.height, selected: fill !== base && fill !== 'rgba(0, 0, 0, 0)' }
      })
      assert.deepEqual(dimensions, viewport.width === 390
        ? { nav: 272, row: 44, header: 60, selected: true }
        : { nav: viewport.width <= 1500 ? 224 : 240, row: 38, header: 64, selected: true })
      await noOverflow(page, `新版导航 ${viewport.width}px`, false)
      await screenshot(page, `navigation-refresh-dark-${viewport.width}.png`)

      const table = page.locator('.point-table-wrap')
      const tableTop = await table.evaluate(element => element.scrollTop)
      const navBounds = await scroll.boundingBox()
      await page.mouse.move(navBounds.x + navBounds.width / 2, navBounds.y + navBounds.height / 2)
      await page.mouse.wheel(0, 2500)
      await page.waitForFunction(() => {
        const rail = document.querySelector('.nav-scroll')
        return rail.scrollTop > 0 && rail.scrollHeight - rail.clientHeight - rail.scrollTop <= 1
      })
      const lastLink = menu.getByRole('link', { name: '图纸模板', exact: true })
      assert.equal(await lastLink.evaluate(link => {
        const bounds = link.getBoundingClientRect()
        const viewport = link.closest('.nav-scroll').getBoundingClientRect()
        return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom
      }), true, '侧栏最后一项应可滚动到完整可见')
      assert.equal(await table.evaluate(element => element.scrollTop), tableTop, '侧栏滚动不应带动测点表格')
      await scroll.evaluate(container => { container.scrollTop = 0 })
      await page.mouse.move(viewport.width - 4, 4)

      if (viewport.width === 390) {
        await page.keyboard.press('Escape')
        await menu.waitFor({ state: 'hidden' })
        assert.equal(await button(page, '展开导航').evaluate(element => element === document.activeElement), true)
      } else {
        const toggle = button(page, '收起导航')
        await toggle.focus()
        for (const target of [
          page.locator('.topbar').getByRole('link', { name: '项目中心', exact: true }),
          button(page, '站内消息'),
          page.locator('.topbar').getByRole('link', { name: '登录', exact: true }),
          menu.getByRole('textbox', { name: '搜索菜单' }), home,
        ]) {
          await page.keyboard.press('Tab')
          assert.equal(await target.evaluate(element => element === document.activeElement), true, String(target))
        }
        await page.keyboard.press('Tab')
        const group = menu.getByRole('button', { name: '实时监测', exact: true })
        assert.equal(await group.evaluate(element => element === document.activeElement), true)
        await page.keyboard.press('Space')
        assert.equal(await group.getAttribute('aria-expanded'), 'false')
        await active.waitFor({ state: 'hidden' })
        await navigate(page, '企业总览')
        await heading(page, '企业总览').waitFor()
        await page.reload()
        await heading(page, '企业总览').waitFor()
        assert.equal(await group.getAttribute('aria-expanded'), 'false', '首页刷新后应保留折叠偏好')
        await page.goto(`${url}#/points`)
        await page.reload()
        await heading(page, '实时测点').waitFor()
        assert.equal(await group.getAttribute('aria-expanded'), 'true', '直链和刷新应临时展开当前分组')
        assert.ok(await page.evaluate(() => localStorage.getItem('huineng.enterpriseGroups').split('|').includes('实时监测')),
          '临时展开不得覆盖用户的折叠偏好')
        await group.press('Space')
        await active.waitFor({ state: 'hidden' })
        await group.press('Space')
        await active.waitFor()
        await active.press('Enter')
        await heading(page, '实时测点').waitFor()
        await page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
        await page.locator('html[data-theme="light"][data-shape="round"]').waitFor()
        await active.evaluate(element => element.blur())
        await screenshot(page, `navigation-refresh-light-${viewport.width}.png`)
      }
    } finally {
      await context.close()
    }
  }
}

async function testRouteMotionAndScrollbars(browser, url) {
  const context = await browser.newContext({ viewport, reducedMotion: 'no-preference' })
  await context.addInitScript(() => {
    const animate = Element.prototype.animate
    window.routeEntries = []
    window.headingFrames = new Map()
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options)
      if (animation.id.startsWith('route-')) window.routeEntries.push({ route: location.hash, target: this, animation })
      return animation
    }
    const selectors = '.points-header,.tree-title,#compare-title,.series-title,#load-title,.energy-actions,#load-chart-title,.board-header h1,.board-card h2,.alarms-heading'
    function sampleHeadings() {
      const route = location.hash.split('?')[0]
      const targets = document.querySelectorAll(selectors)
      for (const target of targets) {
        const bounds = target.getBoundingClientRect()
        if (!bounds.height || !bounds.width) continue
        const entry = window.headingFrames.get(target) ?? { route, label: target.textContent.trim(), values: [] }
        if (entry.values.length < 24) entry.values.push(bounds.top)
        window.headingFrames.set(target, entry)
      }
      requestAnimationFrame(sampleHeadings)
    }
    requestAnimationFrame(sampleHeadings)
  })
  const page = watchPage(await context.newPage())
  const routeEntries = () => page.evaluate(() => window.routeEntries.length)
  async function assertStableTitles(route) {
    await page.waitForFunction(route => Array.from(window.headingFrames.values()).some(entry => entry.route === `#/${route}` && entry.values.length >= 6), route)
    const frames = await page.evaluate(route => Array.from(window.headingFrames.values()).filter(entry => entry.route === `#/${route}`), route)
    assert.ok(frames.every(entry => Math.max(...entry.values) - Math.min(...entry.values) < 1), `标题或工具栏在路由 ${route} 中移动了 ${JSON.stringify(frames)}`)
  }
  try {
    await page.goto(`${url}#/overview`)
    await heading(page, '运行总览').waitFor()
    await page.locator('.topbar-health.good').waitFor()
    assert.equal(await routeEntries(), 0, '首次打开不应重播路由入场')
    const shellBefore = await page.locator('.topbar').boundingBox()
    await navigate(page, '实时测点', '实时监测')
    await heading(page, '实时测点').waitFor()
    await page.waitForFunction(() => window.routeEntries.some(entry => entry.animation.id === 'route-row'))
    const initial = await page.evaluate(() => window.routeEntries.map(({ target, animation }) => ({
      id: animation.id, duration: animation.effect.getTiming().duration, delay: animation.effect.getTiming().delay,
      outer: target.matches('.topbar, .platform-nav, .platform-content, main'),
    })))
    assert.ok(initial.every(entry => !entry.outer))
    assert.equal(initial.filter(entry => entry.id === 'route-heading').length, 0)
    assert.ok(initial.filter(entry => entry.id === 'route-panel').length >= 2)
    const rows = initial.filter(entry => entry.id === 'route-row')
    assert.ok(rows.length > 5 && rows.length <= 32, '为首屏可见行分配错峰动效，长列表限制动画数')
    assert.ok(rows.every((entry, index) => index === 0 || entry.delay > rows[index - 1].delay))
    assert.ok(initial.every(entry => entry.duration + entry.delay <= 700))
    assert.ok(rows.at(-1).duration + rows.at(-1).delay >= 500, '列表分批进入，避免切换时一闪而过')
    await page.waitForFunction(() => window.routeEntries.some(({ animation, target }) =>
      animation.id === 'route-row' && Number(animation.currentTime) >= 100 && Number(getComputedStyle(target).opacity) < .98))
    await page.evaluate(() => window.routeEntries.forEach(({ animation }) => {
      animation.pause()
      animation.currentTime = 260
    }))
    await screenshot(page, 'route-motion-mid-1366.png', 'allow')
    assert.deepEqual(await page.locator('.topbar').boundingBox(), shellBefore, '入场过程中顶栏几何位置稳定')
    await page.evaluate(() => window.routeEntries.forEach(({ animation }) => animation.play()))
    await page.waitForFunction(() => window.routeEntries.every(({ animation }) => animation.playState === 'finished'))
    await screenshot(page, 'route-motion-complete-1366.png')
    await assertStableTitles('points')

    const count = await routeEntries()
    await page.getByRole('button', { name: '测点名称' }).click()
    await page.waitForResponse(response => new URL(response.url()).pathname === '/api/telemetry')
    assert.equal(await routeEntries(), count, '同页筛选与遥测轮询不重播路由动画')

    await page.evaluate(() => document.querySelector('nav a[href="#/history"]').click())
    await page.waitForFunction(() => window.routeEntries.some(entry => entry.route === '#/history'))
    await page.evaluate(() => {
      document.querySelector('nav a[href="#/devices"]').click()
    })
    await heading(page, '设备台账').waitFor()
    assert.equal(await page.evaluate(() => window.routeEntries.some(({ route, animation }) =>
      route === '#/history' && animation.playState === 'idle')), true, '快速切下一页应取消前一页入场')

    const scroll = page.locator('.nav-scroll')
    const style = target => target.evaluate(element => ({
      width: getComputedStyle(element, '::-webkit-scrollbar').width,
      height: getComputedStyle(element, '::-webkit-scrollbar').height,
      radius: getComputedStyle(element, '::-webkit-scrollbar-thumb').borderRadius,
      thumb: getComputedStyle(element, '::-webkit-scrollbar-thumb').backgroundColor,
    }))
    const dark = await style(scroll)
    assert.deepEqual([dark.width, dark.height, dark.radius], ['10px', '10px', '2px'])
    await page.evaluate(() => window.huinengAppearance.write({ mode: 'dark', shape: 'square' }))
    await page.locator('html[data-shape="square"]').waitFor()
    assert.equal((await style(scroll)).radius, '0px')
    await page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
    await page.locator('html[data-theme="light"][data-shape="round"]').waitFor()
    const light = await style(scroll)
    assert.equal(light.radius, '8px')
    assert.notEqual(light.thumb, dark.thumb)
    await navigate(page, '设置')
    const dialog = page.locator('.settings-page')
    await dialog.waitFor()
    assert.equal(await style(dialog).then(value => value.width), '10px')
    await page.goBack()
    await dialog.waitFor({ state: 'hidden' })

    await page.emulateMedia({ reducedMotion: 'reduce' })
    const reduced = await routeEntries()
    await navigate(page, '历史趋势', '数据分析')
    await heading(page, '历史趋势').waitFor()
    assert.equal(await routeEntries(), reduced)
    await page.emulateMedia({ forcedColors: 'active' })
    assert.notEqual(await style(scroll).then(value => value.width), '10px', '系统强制色模式保留原生滚动条')
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' })

    for (const [name, group, hash] of [
      ['曲线对比', '数据分析', 'compare'], ['负荷分析', '用能与碳排', 'load-analysis'],
      ['我的看板', '实时监测', 'my-dashboard'], ['告警中心', '告警运维', 'alarms'],
    ]) {
      await navigate(page, name, group)
      await heading(page, name).waitFor()
      await assertStableTitles(hash)
    }

    const isolated = await routeEntries()
    await navigate(page, '监控大屏', '实时监测')
    await heading(page, '汇能智能 · 配电监控大屏').waitFor()
    await navigate(page, '一次接线图', '实时监测')
    await diagram(page).waitFor()
    assert.equal(await routeEntries(), isolated, '大屏和画布不执行通用页面入场')

    await page.setViewportSize({ width: 390, height: 844 })
    await navigation(page).waitFor({ state: 'hidden' })
    await navigate(page, '实时测点', '实时监测')
    await heading(page, '实时测点').waitFor()
    const table = page.locator('.point-table-wrap')
    await table.focus()
    // Phone layouts use a single column of cards, with no sideways scroll.
    assert.ok(await table.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await table.press('ArrowDown')
    await page.waitForFunction(() => document.querySelector('.point-table-wrap').scrollTop > 0)
    assert.equal(await style(table).then(value => value.height), '10px')
    await noOverflow(page, '手机表格横向滚动', false)
  } finally {
    await context.close()
  }
}

async function testSearchableControls(browser, url) {
  const context = await browser.newContext({ viewport })
  const page = watchPage(await context.newPage())
  try {
    await page.goto(`${url}#/energy`)
    await heading(page, '用能分析').waitFor()
    const trigger = page.getByRole('combobox', { name: '分析回路', exact: true })
    await trigger.and(page.locator('[data-search-select-trigger]')).waitFor()
    await trigger.click()
    const search = page.getByRole('searchbox', { name: '搜索选项' })
    const options = page.getByRole('listbox').getByRole('option')
    await search.waitFor()
    assert.equal(await search.evaluate(element => element === document.activeElement), true)
    assert.ok(await options.count() > 2)
    await screenshot(page, 'searchable-control-1366.png')
    await search.fill('out1.p')
    assert.equal(await options.count(), 1)
    assert.equal((await options.first().innerText()).trim(), '动力回路')
    await search.press('Enter')
    await page.waitForURL(/point=out1\.p/)
    assert.equal(await selectField(page, '分析回路').inputValue(), 'out1.p')
    assert.equal(await trigger.evaluate(element => element === document.activeElement), true)
    await page.setViewportSize({ width: 390, height: 844 })
    await trigger.press('ArrowDown')
    await search.fill('无匹配的选项测试')
    await page.getByText('未找到匹配选项', { exact: true }).waitFor()
    assert.equal(await options.count(), 0)
    const popup = page.getByRole('listbox').locator('xpath=..')
    const bounds = await popup.boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390)
    await noOverflow(page, '手机搜索下拉', false)
    await screenshot(page, 'searchable-control-390.png')
    await search.press('Escape')
    await search.waitFor({ state: 'hidden' })
    assert.equal(await selectField(page, '分析回路').inputValue(), 'out1.p')
  } finally {
    await context.close()
  }
}

async function embedded(page, sidebar = true) {
  await page.locator('.topbar').waitFor()
  await page.locator('#platform-sidebar').waitFor({ state: sidebar ? 'visible' : 'hidden' })
  assert.equal(await page.evaluate(() => document.fullscreenElement), null)
  assert.equal(await page.locator('.workbench.is-fullscreen').count(), 0)
}

async function enterFullscreen(page, control = '全屏', native = true) {
  if (native) await page.bringToFront()
  await button(page, control).click()
  await button(page, '退出全屏').waitFor()
  await page.locator('.topbar').waitFor({ state: 'hidden' })
  await page.locator('#platform-sidebar').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => document.fullscreenElement?.classList.contains('workbench') ?? false), native)
}

async function testFullscreenNavigation(browser, url) {
  const context = await browser.newContext({ viewport })
  const page = watchPage(await context.newPage())
  try {
    await page.goto(url)
    const destinations = [
      { name: '一次接线图', group: '实时监测', hash: '#/live', view: diagram(page) },
      { name: '监控大屏', group: '实时监测', hash: '#/screen', view: heading(page, '汇能智能 · 配电监控大屏') },
      { name: '组态工作台', group: '图形配置', hash: '#/editor', view: diagram(page) },
      { name: '图纸模板', group: '图形配置', hash: '#/example', view: diagram(page) },
    ]
    for (const { name, group, hash, view } of destinations) {
      await navigate(page, name, group)
      await view.waitFor()
      await embedded(page)
      assert.equal(new URL(page.url()).hash.split('?')[0], hash)
      assert.equal(await navigation(page).getByRole('link', { name, exact: true }).getAttribute('aria-current'), 'page')
    }

    await navigate(page, '监控大屏', '实时监测')
    const screenUrl = page.url()
    await enterFullscreen(page, '全屏显示')
    await noOverflow(page, '全屏监控大屏', false)
    await screenshot(page, 'monitor-screen-fullscreen.png')
    await page.evaluate(() => document.exitFullscreen())
    await embedded(page)
    assert.equal(page.url(), screenUrl)
    await enterFullscreen(page, '全屏显示')
    await page.getByRole('link', { name: '返回上一页' }).click()
    await page.waitForURL(`${url}#/example`)
    await embedded(page)

    await button(page, '收起导航').click()
    await embedded(page, false)
    for (const { hash, view } of destinations) {
      await page.goto(`${url}${hash}`)
      await view.waitFor()
      await embedded(page, false)
    }
    await button(page, '展开导航').click()
    await embedded(page)
  } finally {
    await context.close()
  }

  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await mobileContext.addInitScript(() => {
    Element.prototype.requestFullscreen = () => Promise.reject(new DOMException('Fullscreen is unavailable', 'NotAllowedError'))
  })
  const mobile = watchPage(await mobileContext.newPage())
  try {
    await mobile.goto(url)
    for (const [name, group, control, drawing] of [
      ['一次接线图', '实时监测', '全屏', true],
      ['监控大屏', '实时监测', '全屏显示', false],
      ['组态工作台', '图形配置', '全屏', true],
      ['图纸模板', '图形配置', '全屏', true],
    ]) {
      await navigate(mobile, name, group)
      await embedded(mobile, false)
      await button(mobile, '展开导航').waitFor()
      await noOverflow(mobile, `手机${name}`, drawing)
      if (name === '组态工作台') await screenshot(mobile, 'studio-mobile-390.png')
      if (name === '监控大屏') await screenshot(mobile, 'monitor-screen-mobile-390.png')
      const pageUrl = mobile.url()
      await enterFullscreen(mobile, control, false)
      await mobile.keyboard.press('Escape')
      await embedded(mobile, false)
      assert.equal(mobile.url(), pageUrl)
    }
    await mobile.setViewportSize({ width: 320, height: 700 })
    for (const [name, group] of [['一次接线图', '实时监测'], ['组态工作台', '图形配置']]) {
      await navigate(mobile, name, group)
      await embedded(mobile, false)
      await noOverflow(mobile, `320px ${name}`)
      assert.equal(await mobile.locator('.statusbar').evaluate(bar => bar.scrollWidth <= bar.clientWidth), true)
      assert.equal(await mobile.locator('.toolbar').evaluate(bar => bar.scrollWidth <= bar.clientWidth), true)
    }
  } finally {
    await mobileContext.close()
  }
}

async function digest(locator) {
  return locator.evaluate((node) => ({
    transform: node.getAttribute('transform'),
    x: node instanceof SVGGElement && node.transform.baseVal.length ? node.transform.baseVal.getItem(0).matrix.e : 0,
  }))
}

async function itemText(page, id, expected) {
  await page.waitForFunction(([itemId, text]) => {
    const element = document.querySelector(`[data-item-id="${itemId}"]`)
    return element && (
      element.getAttribute('aria-label')?.includes(text) || element.textContent.includes(text)
    )
  }, [id, expected])
}

async function currentBinding(page, pointId) {
  await inspector(page).locator('.binding-card').getByText(pointId, { exact: true }).waitFor()
}

async function selectItem(page, id) {
  const target = item(page, id)
  await target.waitFor()
  const center = await svgCenter(target, (await target.locator('.meter').count()) ? 22 : 0)
  await page.mouse.click(center.x, center.y)
  assert.equal(await target.getAttribute('aria-pressed'), 'true')
}

async function svgCenter(locator, x = 0, y = 0) {
  return locator.evaluate((element, offset) => {
    const screen = new DOMPoint(offset.x, offset.y).matrixTransform(element.getScreenCTM())
    return { x: screen.x, y: screen.y }
  }, { x, y })
}

async function dragItem(page, id, dx, dy) {
  const start = await svgCenter(item(page, id))
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 12 })
  await page.mouse.up()
}

async function connectMeters(page) {
  const wires = page.locator('[data-wire-id]')
  const initial = await wires.count()
  const source = item(page, 'main-voltage')
  const center = await svgCenter(source)
  await page.mouse.move(center.x, center.y)
  const from = await svgCenter(port(page, 'main-voltage', 'left'))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  const target = port(page, 'main-current', 'top')
  await target.waitFor()
  const to = await svgCenter(target)
  await page.mouse.move(to.x, to.y, { steps: 12 })
  await page.mouse.up()
  assert.equal(await wires.count(), initial + 1, '在两个端口之间拖动应新增连线')
  await button(page, '撤销').click()
  assert.equal(await wires.count(), initial, '撤销应移除新增连线')
}

async function diagramPosition(page, x, y) {
  return diagram(page).evaluate((svg, position) => {
    const bounds = svg.getBoundingClientRect()
    const screen = new DOMPoint(position.x, position.y).matrixTransform(svg.getScreenCTM())
    return { x: screen.x - bounds.left, y: screen.y - bounds.top }
  }, { x, y })
}

async function screenshot(page, name, animations = 'disabled') {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: path.join(shots, name), animations })
}

async function noOverflow(page, label, hasDiagram = true) {
  const layout = await page.evaluate(() => ({
    viewport: [window.innerWidth, window.innerHeight],
    scroll: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
  }))
  assert.ok(layout.scroll[0] <= layout.viewport[0] + 1, `${label}横向溢出 ${JSON.stringify(layout)}`)
  assert.ok(layout.scroll[1] <= layout.viewport[1] + 1, `${label}纵向溢出 ${JSON.stringify(layout)}`)
  if (!hasDiagram) return
  const bounds = await diagram(page).boundingBox()
  assert.ok(bounds?.width > 160 && bounds.height > 160, `${label}画布显示空间不足`)
}

async function testWideWorkspace(browser, url) {
  const viewports = [{ width: 1920, height: 1080 }, { width: 2136, height: 1033 }, { width: 2560, height: 1440 }]
  const context = await browser.newContext({ viewport: viewports[0], reducedMotion: 'reduce' })
  const page = watchPage(await context.newPage())
  const measureInsets = (container, selector) => page.locator(container).evaluate((root, selector) => {
    const frame = root.getBoundingClientRect()
    const box = root.querySelector(selector).getBoundingClientRect()
    return { left: box.left - frame.left, right: frame.left + root.clientWidth - box.right, top: box.top - frame.top, bottom: box.bottom }
  }, selector)
  const closeTo = (value, expected, label) => assert.ok(Math.abs(value - expected) <= 1, `${label}应为 ${expected}px，实际 ${value}px`)
  const fitShell = async (width, sidebar) => {
    const position = await page.locator('.platform-content').evaluate(workspace => {
      const work = workspace.getBoundingClientRect()
      const bar = document.querySelector('.topbar').getBoundingClientRect()
      return [bar.left, bar.top, bar.right, bar.bottom, work.left, work.top, work.right]
    })
    const header = width <= 760 ? 60 : 64
    assert.deepEqual(position, [0, 0, width, header, sidebar, header, width])
  }
  try {
    await page.goto(`${url}#/overview`)
    await heading(page, '运行总览').waitFor()
    await page.locator('.run-chart .trace').first().waitFor()
    await page.locator('.run-alarm-row').nth(3).waitFor()
    const sidebar = 240
    for (const [shape, padding, gap] of [['square', 12, 8], ['round', 16, 10]]) {
      await page.evaluate(shape => window.huinengAppearance.write({ shape }), shape)
      for (const dimensions of viewports) {
        const { width, height } = dimensions
        const label = `${width}×${height} ${shape}`
        await page.setViewportSize(dimensions)
        await fitShell(width, sidebar)
        const kpis = await measureInsets('.run-overview', '.run-kpis')
        closeTo(kpis.left, padding, `${label} 总览左边距`)
        closeTo(kpis.right, padding, `${label} 总览右边距`)
        closeTo(kpis.top, 8, `${label} 总览首行距顶栏`)
        const panels = await measureInsets('.run-overview', '.run-grid')
        closeTo(panels.top + 64 - kpis.bottom, gap, `${label} 指标和主面板间距`)
        const navScroll = page.locator('.nav-scroll')
        const lastLink = navScroll.getByRole('link', { name: '图纸模板', exact: true })
        await lastLink.scrollIntoViewIfNeeded()
        const nav = await lastLink.evaluate(last => {
          const container = last.closest('.nav-scroll')
          return { bottom: container.getBoundingClientRect().bottom, last: last.getBoundingClientRect().bottom, height: last.getBoundingClientRect().height }
        })
        assert.ok(nav.last <= nav.bottom && nav.height === 38, `${label} 侧栏最末入口应以可读行高滚动显示`)
        await navScroll.evaluate(container => { container.scrollTop = 0 })
        await noOverflow(page, label, false)
        if (width === 2136) {
          await page.locator('.run-circuit[open]').waitFor()
          assert.ok(await page.locator('.run-alarm-row').evaluateAll(rows => rows.every(row => row.getBoundingClientRect().bottom <= innerHeight)))
          const metrics = page.locator('.run-metric')
          assert.equal(await metrics.count(), 5)
          assert.ok(await metrics.evaluateAll(rows => rows.every(row => row.getBoundingClientRect().bottom <= innerHeight)))
          if (shape === 'square') {
            const circuits = page.locator('.run-circuit-table tbody tr')
            await circuits.nth(1).waitFor()
            assert.ok(await circuits.evaluateAll(rows => rows.slice(0, 2).every(row => row.getBoundingClientRect().bottom <= innerHeight)))
          }
          await screenshot(page, `workspace-overview-${shape}-2136x1033.png`)
          await button(page, '收起导航').click()
          await embedded(page, false)
          await fitShell(width, 0)
          const expanded = await measureInsets('.run-overview', '.run-kpis')
          closeTo(expanded.left, padding, `${label} 收起侧栏后的左边距`)
          closeTo(expanded.right, padding, `${label} 收起侧栏后的右边距`)
          await button(page, '展开导航').click()
          await embedded(page)
          await fitShell(width, sidebar)
        }
      }
    }

    await page.evaluate(() => window.huinengAppearance.write({ shape: 'square' }))
    await page.setViewportSize(viewports[1])
    await navigate(page, '监控大屏', '实时监测')
    await heading(page, '汇能智能 · 配电监控大屏').waitFor()
    await fitShell(2136, sidebar)
    const screen = await measureInsets('.overview-screen', '.screen-masthead')
    closeTo(screen.left, 12, '宽屏监控大屏左边距')
    closeTo(screen.right, 12, '宽屏监控大屏右边距')
    closeTo(screen.top, 8, '宽屏监控大屏上边距')
    await noOverflow(page, '宽屏监控大屏', false)
    await screenshot(page, 'workspace-screen-square-2136x1033.png')

    for (const [hash, name, panel] of [
      ['devices', '设备台账', '.device-list'],
      ['history', '历史趋势', '.trend-workspace'],
      ['compare', '曲线对比', '.compare-grid'],
      ['energy', '用能分析', '.energy-summary'],
      ['workorders', '工单中心', '.work-panel'],
    ]) {
      await page.goto(`${url}#/${hash}`)
      await heading(page, name).waitFor()
      const space = await measureInsets('.business-page', panel)
      closeTo(space.left, 12, `${name} 左边距`)
      closeTo(space.right, 12, `${name} 右边距`)
      await noOverflow(page, `宽屏${name}`, false)
      if (hash === 'compare') {
        const statistics = page.getByRole('region', { name: '区间统计' })
        await statistics.waitFor()
        assert.equal(await statistics.getByRole('listitem').count(), 3)
        await screenshot(page, 'workspace-compare-square-2136x1033.png')
        await page.locator('.picker-point').nth(2).getByRole('checkbox').uncheck()
        await page.waitForFunction(() => document.querySelectorAll('.compare-stat-list li').length === 2)
        assert.equal(await statistics.getByRole('listitem').count(), 2)
      }
      if (hash === 'energy') {
        const details = page.getByRole('region', { name: '时段明细' })
        await details.waitFor()
        const chart = page.locator('.energy-bar-button')
        const detailRows = details.locator('tbody tr')
        const count = await detailRows.count()
        assert.ok(count > 2 && count === await chart.count())
        await screenshot(page, 'workspace-energy-square-2136x1033.png')
        await chart.first().click()
        assert.equal(await detailRows.last().getByRole('button').getAttribute('aria-pressed'), 'true')
        assert.ok(await details.locator('.energy-detail-scroll').evaluate(container => container.scrollTop > 0))
        await detailRows.nth(count - 2).getByRole('button').press('Space')
        assert.equal(await chart.nth(1).getAttribute('aria-pressed'), 'true')
      }
    }

    await page.goto(`${url}#/overview`)
    await page.setViewportSize({ width: 1920, height: 560 })
    await heading(page, '运行总览').waitFor()
    await page.locator('.run-circuit[open]').waitFor({ state: 'hidden' })
    await fitShell(1920, sidebar)
    await noOverflow(page, '宽屏短窗口总览', false)
    await page.setViewportSize({ width: 390, height: 844 })
    await embedded(page, false)
    await fitShell(390, 0)
    await noOverflow(page, '缩为手机后总览', false)
    await button(page, '展开导航').click()
    await navigation(page).waitFor()
    await button(page, '收起导航').click()
    await embedded(page, false)
  } finally {
    await context.close()
  }
}

async function testAppearanceShapes(browser, url) {
  const legacy = await browser.newContext({ viewport, colorScheme: 'dark' })
  try {
    await legacy.addInitScript(() => localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode: 'light', accent: 'teal' })))
    await legacy.route('**/assets/*.js', route => route.abort())
    const page = await legacy.newPage()
    await page.goto(url)
    assert.equal(await page.locator('#app').innerHTML(), '')
    assert.deepEqual(await page.locator('html').evaluate(root => [root.dataset.shape, root.dataset.theme, root.dataset.accent]), ['square', 'light', 'teal'])
    assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), '#f3f5f7')
  } finally {
    await legacy.close()
  }

  const context = await browser.newContext({ viewport, colorScheme: 'light' })
  const page = watchPage(await context.newPage())
  const settings = page.locator('.settings-page')
  const choose = name => settings.getByRole('radio', { name, exact: true }).check()
  const show = () => navigate(page, '设置')
  const finish = async () => { await page.goBack(); await heading(page, '运行总览').waitFor() }
  const style = locator => locator.evaluate(element => getComputedStyle(element).borderTopLeftRadius)
  try {
    await page.goto(`${url}#/overview`)
    await heading(page, '运行总览').waitFor()
    const alarms = page.locator('.run-alarm-row')
    const metrics = page.locator('.run-metric')
    const panel = page.locator('.run-paper').first()
    const navHome = page.locator('.nav-home')
    await alarms.nth(3).waitFor()
    await page.locator('.run-chart .trace').first().waitFor()
    assert.equal(await panel.count(), 1)
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'electric-v1')
    await show()
    await choose('无框直角')
    await finish()
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'flat')
    assert.equal(await panel.evaluate(element => getComputedStyle(element).borderTopWidth), '0px')
    assert.equal(await panel.locator('h2').evaluate(element => getComputedStyle(element).fontWeight), '700')
    assert.equal(await navHome.evaluate(element => getComputedStyle(element).fontWeight), '700')
    assert.equal(await page.locator('.run-value strong').first().evaluate(element => getComputedStyle(element).fontWeight), '700')
    await screenshot(page, 'theme-flat-overview-dark-1366.png')
    await show()
    await choose('直角')
    await finish()
    assert.equal(await style(panel), '0px')
    assert.equal(await style(navHome), '0px')
    assert.equal(await style(page.locator('.topbar-health i')), '50%')
    assert.deepEqual(await page.locator('.topbar').evaluate(element => {
      const bounds = element.getBoundingClientRect()
      return [bounds.left, bounds.top, bounds.right, window.innerWidth]
    }), [0, 0, viewport.width, viewport.width])
    assert.equal(await metrics.count(), 5)
    assert.ok(await alarms.evaluateAll(entries => entries.every(row => row.getBoundingClientRect().bottom <= innerHeight)))
    assert.ok(await metrics.evaluateAll(entries => entries.every(row => row.getBoundingClientRect().bottom <= innerHeight)))
    await screenshot(page, 'theme-square-overview-dark-1366.png')

    await show()
    assert.ok(await settings.getByRole('radio', { name: '直角', exact: true }).isChecked())
    assert.equal(await style(settings.locator('.shape-square .shape-preview')), '0px')
    assert.equal(await style(settings.locator('.shape-round .shape-preview')), '5px')
    await screenshot(page, 'theme-shape-settings-dark-1366.png')
    await choose('圆角')
    await finish()
    assert.equal(await style(navHome), '8px')
    assert.equal(await style(panel), '12px')
    await screenshot(page, 'theme-round-overview-dark-1366.png')

    await show()
    const accents = [['经典蓝', 'blue'], ['青碧', 'teal'], ['翠绿', 'emerald'], ['紫罗兰', 'purple'], ['琥珀', 'amber'], ['玫瑰', 'rose']]
    for (const [shape, shapeId, radius] of [['直角', 'square', '0px'], ['圆角', 'round', '12px'], ['无框直角', 'flat', '0px']]) {
      await choose(shape)
      for (const [mode, modeId] of [['深色', 'dark'], ['浅色', 'light']]) {
        await choose(mode)
        for (const [accent, accentId] of accents) {
          await choose(accent)
          assert.deepEqual(await page.locator('html').evaluate(root => [root.dataset.shape, root.dataset.theme, root.dataset.accent]), [shapeId, modeId, accentId])
          assert.equal(await settings.locator('.business-surface').first().evaluate(el => getComputedStyle(el).borderTopLeftRadius), radius)
        }
      }
    }
    await choose('经典蓝')
    await choose('直角')
    await finish()
    await noOverflow(page, '浅色直角总览', false)
    await screenshot(page, 'theme-square-overview-light-1366.png')
    await show()
    await choose('圆角')
    await finish()
    await screenshot(page, 'theme-round-overview-light-1366.png')
    await show()
    await choose('无框直角')
    await finish()
    await page.reload()
    await heading(page, '运行总览').waitFor()
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'flat')
    await screenshot(page, 'theme-flat-overview-light-1366.png')
    await page.setViewportSize({ width: 390, height: 844 })
    await noOverflow(page, '浅色无框直角手机总览', false)
    await screenshot(page, 'theme-flat-overview-light-390.png')
  } finally {
    await context.close()
  }
}

async function testDeviceFavorites(browser, url) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' })
  const page = watchPage(await context.newPage())
  const favoritesFilter = button(page, '仅看星标')
  const row = code => page.locator(`[data-device="${code}"]`)
  const star = code => row(code).getByRole('button', { name: /^星标设备 / })
  const verifyOnly = async code => {
    await row(code).waitFor()
    assert.deepEqual(await page.locator('[data-device]').evaluateAll(items => items.map(item => item.dataset.device)), [code])
    assert.equal(await star(code).getAttribute('aria-pressed'), 'true')
  }
  try {
    await page.goto(`${url}#/devices?status=online&q=in1`)
    const name = row('in1').getByRole('rowheader').getByRole('link')
    await name.waitFor()
    for (const shape of ['square', 'round', 'flat']) {
      for (const mode of ['dark', 'light']) {
        await page.evaluate(value => window.huinengAppearance.write(value), { shape, mode, accent: 'purple' })
        const linkStyle = await name.evaluate(element => {
          const style = getComputedStyle(element)
          return [style.color, style.textDecorationLine]
        })
        assert.deepEqual(linkStyle, [mode === 'dark' ? 'rgb(130, 197, 255)' : 'rgb(21, 91, 158)', 'underline'])
      }
    }
    await page.setViewportSize({ width: 2560, height: 1440 })
    for (const shape of ['square', 'round', 'flat']) {
      await page.evaluate(shape => window.huinengAppearance.write({ shape, mode: 'dark', accent: 'blue' }), shape)
      await screenshot(page, `device-detail-links-${shape}-dark-2560.png`)
    }
    await page.setViewportSize(viewport)
    await star('in1').click()
    await favoritesFilter.click()
    await verifyOnly('in1')
    assert.match(new URL(page.url()).hash, /status=online&q=in1&starred=1$/)
    await star('in1').focus()
    await page.keyboard.press('Tab')
    assert.equal(await name.evaluate(element => element === document.activeElement), true)
    assert.equal(await name.evaluate(element => getComputedStyle(element).outlineStyle), 'solid')
    await name.press('Enter')
    await page.getByRole('heading', { name: '通讯状态', exact: true }).waitFor()
    await page.locator('.detail-actions').getByRole('link', { name: '设备台账', exact: true }).click()
    await verifyOnly('in1')
    await page.reload()
    await verifyOnly('in1')

    const administrator = { username: 'favorite.admin', name: '星标回归管理员', password: 'Favorites-Admin_2026!' }
    const reader = { username: 'favorite.reader', name: '星标回归值班员', password: 'Favorites-Reader_2026!' }
    const administratorSession = await command(context, url, '/api/session/setup', administrator)
    await page.reload()
    await page.getByText('没有匹配的星标设备', { exact: true }).waitFor()
    await button(page, '重置筛选').click()
    await star('out1').click()
    await favoritesFilter.click()
    await verifyOnly('out1')

    await command(context, url, '/api/accounts', { ...reader, groupId: 'viewer', siteScope: ['@current-station'] }, administratorSession)
    await command(context, url, '/api/session/logout', {}, administratorSession)
    const firstLogin = await command(context, url, '/api/session/login', reader)
    const readerSession = await command(context, url, '/api/session/password', {
      currentPassword: reader.password, newPassword: 'Favorites-Reader-Updated_2026!',
    }, firstLogin)
    await page.reload()
    await page.getByText('没有匹配的星标设备', { exact: true }).waitFor()
    await favoritesFilter.click()
    await star('in1').click()
    await favoritesFilter.click()
    await verifyOnly('in1')
    await command(context, url, '/api/session/logout', {}, readerSession)
    await command(context, url, '/api/session/login', administrator)
    await page.reload()
    await verifyOnly('out1')
  } finally {
    await context.close()
  }
}

async function testDemandAnalysis(browser, url) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' })
  const page = watchPage(await context.newPage())
  try {
    await page.goto(`${url}#/load-analysis`)
    await heading(page, '负荷分析').waitFor()
    const response = page.waitForResponse(result => result.url().includes('resolution=5m') && result.ok())
    await page.getByRole('link', { name: '需量分析', exact: true }).click()
    assert.equal((await (await response).json()).stepMs, 300_000)
    await heading(page, '需量分析').waitFor()
    const previous = await page.getByLabel('日期', { exact: true }).evaluate(field =>
      new Date(Date.parse(field.max) - 86_400_000).toISOString().slice(0, 10))
    await page.getByLabel('日期', { exact: true }).fill(previous)
    await page.getByRole('img', { name: '日内 15 分钟需量曲线', exact: true }).waitFor()
    const summary = page.getByRole('region', { name: '当日需量指标', exact: true })
    assert.match(await summary.innerText(), /\d+\.\d+\s*kW/)
    assert.match(await summary.innerText(), /\d{2}:\d{2}–\d{2}:\d{2}/)
    await screenshot(page, 'demand-curve-1366.png')

    await button(page, '热力图').click()
    const heat = page.getByRole('region', { name: '每日时段需量热力图', exact: true })
    const rows = heat.locator('tbody tr')
    assert.equal(await rows.count(), 7)
    const firstDate = await rows.first().getByRole('rowheader').innerText()
    await heat.locator('button:not(:disabled):not(.is-missing)').first().click()
    assert.equal(await rows.first().getByRole('rowheader').innerText(), firstDate)
    await chooseField(page, '周期', 'month')
    await page.getByLabel('月份', { exact: true }).waitFor()
    assert.equal(await rows.first().getByRole('rowheader').innerText(), previous.slice(5, 8) + '01')
    await screenshot(page, 'demand-heatmap-1366.png')

    const branches = page.getByRole('region', { name: '同一窗口支路表', exact: true })
    await branches.getByRole('button', { name: '动力回路', exact: true }).click()
    assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('point'), 'out1.p')
    assert.equal(await branches.count(), 0)
    await button(page, '返回进线').click()
    await branches.waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.workbench:not(.has-sidebar)').waitFor()
    await noOverflow(page, '手机需量分析', false)
    await screenshot(page, 'demand-heatmap-390.png')
  } finally {
    await context.close()
  }
}

async function testMenuVisibility(browser, url) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' })
  const page = watchPage(await context.newPage())
  const sidebar = navigation(page)
  const taste = name => sidebar.getByRole('link', { name, exact: true, includeHidden: true })
  const menu = page.locator('.menu-settings')
  const search = menu.getByRole('searchbox', { name: '搜索菜单', exact: true })
  const choice = name => menu.getByRole('checkbox', { name, exact: true })
  const open = async () => {
    await page.goto(`${url}#/settings?tab=menu`)
    await menu.waitFor()
  }
  const apply = async () => {
    await button(menu, '应用菜单').click()
    await menu.getByText('菜单设置已保存。', { exact: true }).waitFor()
    await page.goBack()
    await menu.waitFor({ state: 'hidden' })
  }

  try {
    await page.goto(`${url}#/devices`)
    await heading(page, '设备台账').waitFor()
    // Exercise the visible links and count hidden entries independently of group collapse.
    for (const toggle of await sidebar.locator('.nav-group-toggle').all()) {
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    }
    await taste('站房监测').waitFor()
    await taste('用能计量').waitFor()
    await open()
    await search.fill('设备台账')
    assert.equal(await menu.getByRole('checkbox').count(), 1)
    await choice('设备台账').uncheck()
    await apply()
    assert.equal(await taste('设备台账').count(), 0)
    assert.equal(new URL(page.url()).hash, '#/devices')
    await heading(page, '设备台账').waitFor()
    await page.reload()
    await heading(page, '设备台账').waitFor()
    assert.equal(await taste('设备台账').count(), 0)

    await open()
    await button(menu, '配电').click()
    await search.fill('光伏监控')
    assert.equal(await choice('光伏监控').isChecked(), false)
    await button(menu, '光储').click()
    assert.equal(await choice('光伏监控').isChecked(), true)
    await search.fill('巡检计划')
    await choice('巡检计划').check()
    await apply()
    await taste('巡检计划').waitFor()
    assert.equal(await taste('历史趋势').count(), 0)
    await page.goto(`${url}#/history`)
    await heading(page, '历史趋势').waitFor()
    await page.goBack()
    await heading(page, '设备台账').waitFor()

    await open()
    await button(menu, '全部').click()
    await apply()
    await taste('历史趋势').waitFor()
    await open()
    await search.fill('用能计量')
    await choice('用能计量').uncheck()
    await apply()
    assert.equal(await taste('用能计量').count(), 0)
    const administrator = { username: 'menu.admin', name: '菜单回归管理员', password: 'Menu-Prefs_2026!' }
    const active = await command(context, url, '/api/session/setup', administrator)
    await page.reload()
    await taste('用能计量').waitFor()
    const restricted = { username: 'menu.restricted', name: '受限菜单账号', password: 'Menu-Viewer_2026!' }
    await command(context, url, '/api/accounts', { ...restricted, groupId: 'viewer', denials: ['analysis.view'] }, active)
    await command(context, url, '/api/session/logout', {}, active)
    const initial = await command(context, url, '/api/session/login', restricted)
    await command(context, url, '/api/session/password', { currentPassword: restricted.password, newPassword: 'Menu-Viewer-New_2026!' }, initial)
    // The API login changed cookies outside the page. Load the restricted session before testing the link.
    await page.reload()
    await page.goto(`${url}#/metering`)
    await heading(page, '没有此页面的访问权限').waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await open()
    await search.fill('用能计量')
    assert.equal(await choice('用能计量').count(), 0)
    await menu.getByText('未找到符合条件的入口。', { exact: true }).waitFor()
    await search.fill('')
    await noOverflow(page, '手机菜单设置', false)
    await screenshot(page, 'menu-settings-390.png')
  } finally {
    await context.close()
  }
}

async function testOptionRows(browser, url) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' })
  const page = watchPage(await context.newPage())
  const compareUrl = `${url}#/compare?points=in1.p,out1.p,out2.p`
  const background = (row, pseudo = null) => row.evaluate((element, selector) => getComputedStyle(element, selector).backgroundColor, pseudo)
  const rowGap = (rows, stride = 1) => rows.evaluateAll((elements, offset) => elements[offset].getBoundingClientRect().top - elements[0].getBoundingClientRect().bottom, stride)
  const transparent = 'rgba(0, 0, 0, 0)'
  try {
    await page.goto(`${url}#/compare?points=in1.p,out1.p`)
    const rows = page.locator('.picker-point')
    const checked = page.locator('.picker-point:has(input:checked)')
    await rows.nth(4).waitFor()
    await rows.nth(2).locator('span').first().click()
    assert.equal(await checked.count(), 3)
    const bounds = await checked.evaluateAll(entries => entries.map(row => {
      const { x, top, bottom, height } = row.getBoundingClientRect()
      return { x, top, bottom, height }
    }))
    assert.ok(bounds.every((row, index) => row.x === bounds[0].x && row.height >= 40 && (!index || Math.abs(row.top - bounds[index - 1].bottom - 4) < 0.5)))
    await page.locator('[data-series="out2.p"]').waitFor()
    const hoverRow = rows.nth(4)
    assert.equal(await background(hoverRow), transparent)
    await hoverRow.hover()
    assert.notEqual(await background(hoverRow), transparent)
    assert.equal(await hoverRow.getByRole('checkbox').isChecked(), false)

    for (const mode of ['dark', 'light']) {
      const fills = new Set()
      for (const accent of ['blue', 'teal', 'emerald', 'purple', 'amber', 'rose']) {
        await page.evaluate(preference => window.huinengAppearance.write(preference), { mode, accent })
        assert.equal(await page.locator('html').getAttribute('data-theme'), mode)
        const fill = await background(checked.first())
        fills.add(fill)
        assert.notEqual(fill, await background(hoverRow), `${mode}/${accent} 的选中与悬停底色应可区分`)
        assert.notEqual(fill, transparent)
        if (accent === 'blue') await screenshot(page, `compare-selection-${mode}-1366.png`)
      }
      assert.equal(fills.size, 6, `${mode} 的选中状态应使用当前主题色`)
    }

    await page.getByRole('searchbox', { name: '搜索对比测点' }).focus()
    await page.keyboard.press('Tab')
    assert.equal(await rows.first().evaluate(row => row.querySelector('input') === document.activeElement), true)
    assert.deepEqual(await rows.first().evaluate(row => {
      const style = getComputedStyle(row)
      return [style.outlineStyle, style.outlineWidth, style.outlineOffset]
    }), ['solid', '2px', '-2px'])
    await page.keyboard.press('Space')
    assert.equal(await checked.count(), 2)
    await page.keyboard.press('Space')
    assert.equal(await checked.count(), 3)

    await page.goto(`${url}#/history?point=in1.p`)
    const selectedPoint = page.locator('.directory-point[aria-pressed="true"]')
    await selectedPoint.waitFor()
    const group = page.locator('.directory-points:has([aria-pressed="true"])')
    assert.ok(Math.abs(await rowGap(group.getByRole('button')) - 4) < .5)
    const hoverPoint = group.locator('button[aria-pressed="false"]').first()
    await hoverPoint.hover()
    assert.notEqual(await background(hoverPoint), await background(selectedPoint))

    await page.goto(`${url}#/points`)
    const branches = page.locator('.tree-branches > button')
    await branches.nth(1).waitFor()
    assert.ok(Math.abs(await rowGap(branches) - 4) < .5)
    await branches.first().click()
    await branches.nth(1).hover()
    assert.equal(await branches.first().getAttribute('aria-pressed'), 'true')
    assert.notEqual(await background(branches.first()), await background(branches.nth(1)))

    await page.goto(`${url}#/energy?point=out1.p`)
    const activeBar = page.locator('.energy-bar-button[aria-pressed="true"]')
    await activeBar.waitFor()
    const nextBar = page.locator('.energy-bar-button[aria-pressed="false"]').first()
    await nextBar.hover()
    assert.notEqual(await background(activeBar, '::before'), await background(nextBar, '::before'))
    assert.equal(await activeBar.count(), 1)
  } finally {
    await context.close()
  }

  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  try {
    const mobile = watchPage(await mobileContext.newPage())
    await mobile.goto(compareUrl)
    await mobile.evaluate(() => window.huinengAppearance.write({ mode: 'light', accent: 'amber' }))
    const rows = mobile.locator('.picker-point')
    await rows.nth(4).waitFor()
    assert.equal(await mobile.locator('.picker-point:has(input:checked)').count(), 3)
    assert.ok(Math.abs(await rowGap(rows, 2) - 4) < .5)
    assert.ok(Math.abs(await rows.evaluateAll(entries => entries[1].getBoundingClientRect().left - entries[0].getBoundingClientRect().right) - 4) < .5)
    const list = mobile.locator('.picker-list')
    assert.equal(await list.evaluate(element => element.scrollHeight <= element.clientHeight), true)
    await noOverflow(mobile, '手机曲线对比测点选择', false)
    await screenshot(mobile, 'compare-selection-light-390.png')
    await chooseField(mobile, '测点单位', 'A')
    await rows.nth(8).waitFor()
    await rows.nth(8).scrollIntoViewIfNeeded()
    assert.ok(await list.evaluate(element => element.scrollTop > 0))
  } finally {
    await mobileContext.close()
  }
}

async function testMonitoring(browser, url) {
  const context = await browser.newContext({ viewport })
  const page = watchPage(await context.newPage())
  const requests = []
  collectApi(page, requests)
  try {
    await page.goto(url)
    await heading(page, '运行总览').waitFor()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    assert.equal(await page.locator('.topbar :is(a, nav, [role="navigation"])').count(), 0, '顶部品牌栏不得包含全局导航')
    assert.equal(await navigation(page).getByRole('link', { name: '运行总览' }).getAttribute('aria-current'), 'page')
    assert.equal(await page.locator('.asset-panel, .design-actions').count(), 0)
    const metrics = page.getByRole('region', { name: '站点统计' })
    assert.equal(await metrics.getByRole('link').count(), 0)
    const kpis = metrics.locator('.run-kpi')
    assert.equal(await kpis.count(), 5)
    for (const label of ['总进线负荷', '今日用电量', '今日峰值', '在线设备', '未恢复告警']) {
      const value = kpis.filter({ hasText: label }).locator('.run-value strong')
      await value.filter({ hasText: /\d/ }).waitFor()
      const metrics = await value.evaluate(node => {
        const style = getComputedStyle(node)
        return { size: parseFloat(style.fontSize), numerals: style.fontVariantNumeric }
      })
      assert.ok(metrics.size >= 30, label + '应使用醒目的大字号')
      assert.match(metrics.numerals, /tabular-nums/)
    }
    await page.getByRole('region', { name: '负荷曲线' }).locator('.load-svg .trace').first().waitFor()
    await page.getByRole('region', { name: '支路负荷分布' }).locator('.run-ring-segment').first().waitFor()
    const alarmSummary = page.getByRole('region', { name: '近期告警' }).locator('.run-alarm-row').first().getByRole('link')
    await alarmSummary.waitFor()
    assert.match(await alarmSummary.getAttribute('href'), /#\/alarms\?.*alarm=/)
    assert.equal(await page.locator('.run-circuit-table').isVisible(), false)
    assert.equal(await page.locator('.run-overview').getByRole('link', { name: '我的看板' }).count(), 0)
    await noOverflow(page, '运行总览', false)
    await screenshot(page, 'overview-1366.png')
    const alarmDestination = await alarmSummary.getAttribute('href')
    await alarmSummary.click()
    await page.waitForURL(new URL(alarmDestination, url).href)
    await page.getByRole('dialog', { name: '告警处置详情' }).waitFor()
    await page.keyboard.press('Escape')
    await navigate(page, '运行总览')

    await navigate(page, '监控大屏', '实时监测')
    await page.waitForURL(`${url}#/screen`)
    await page.getByRole('link', { name: '返回总览' }).waitFor()
    await embedded(page)
    assert.equal(await page.locator('.design-actions').count(), 0)
    assert.equal(await page.getByRole('region', { name: '站点统计' }).getByRole('link').count(), 0)
    await noOverflow(page, '监控大屏', false)
    await screenshot(page, 'monitor-screen.png')
    await page.getByRole('link', { name: '返回总览' }).click()

    await page.locator('.run-circuit summary').click()
    const circuits = page.getByRole('region', { name: '实时进出线运行表' })
    await circuits.locator('.run-incomer').waitFor()
    assert.equal(await circuits.getByRole('link').count(), 0)
    await button(page, '高压设备').click()
    await circuits.getByText('hv-in', { exact: true }).waitFor()

    await navigate(page, '设备台账', '设备管理')
    await heading(page, '设备台账').waitFor()
    const deviceFilter = selectField(page, '设备状态筛选')
    await chooseField(page, '设备状态筛选', 'online')
    assert.equal(await deviceFilter.inputValue(), 'online')
    const deviceRows = page.locator('[data-device]')
    await deviceRows.first().waitFor()
    const onlineDevices = await deviceRows.count()
    assert.ok(onlineDevices > 1)
    await chooseField(page, '设备状态筛选', 'offline')
    assert.equal(await deviceRows.count(), 0)
    await chooseField(page, '设备状态筛选', 'online')
    await page.getByRole('searchbox', { name: '搜索设备' }).fill('out1')
    assert.deepEqual(await deviceRows.evaluateAll(rows => rows.map(row => row.dataset.device)), ['out1'])
    await navigate(page, '实时测点', '实时监测')
    await heading(page, '实时测点').waitFor()
    await page.getByRole('complementary', { name: '测点设备树' }).getByRole('button', { name: /^动力回路/ }).click()
    const pointRows = page.locator('[data-runtime-point]')
    await pointRows.first().waitFor()
    const devicePoints = await pointRows.evaluateAll(rows => rows.map(row => row.dataset.runtimePoint))
    assert.ok(devicePoints.length > 1 && devicePoints.every(id => id.startsWith('out1.')))
    await page.getByRole('searchbox', { name: '搜索设备或测点' }).fill('out1.s')
    assert.deepEqual(await pointRows.evaluateAll(rows => rows.map(row => row.dataset.runtimePoint)), ['out1.s'])

    await navigate(page, '历史趋势', '数据分析')
    await heading(page, '历史趋势').waitFor()
    const historyPath = (hours) => (response) => {
      const request = new URL(response.url())
      return request.pathname === '/api/history' && request.searchParams.get('point') === 'in1.p' && request.searchParams.get('hours') === hours
    }
    await page.locator('.trend-plot .trace').first().waitFor()
    const [historyResponse] = await Promise.all([page.waitForResponse(historyPath('1')), button(page, '1 小时').click()])
    const history = await historyResponse.json()
    assert.equal(history.unit, 'kW')
    assert.ok(history.samples.length > 1)
    await button(page, '放大').click()
    await page.getByRole('slider', { name: '移动可视时间窗' }).waitFor()
    await button(page, '显示完整范围').click()
    assert.equal(await page.getByRole('slider', { name: '移动可视时间窗' }).count(), 0)
    await screenshot(page, 'monitor-history.png')
    await navigate(page, '实时测点', '实时监测')
    await page.getByRole('searchbox', { name: '搜索设备或测点' }).fill('in1.p')
    await pointRows.first().waitFor()
    assert.deepEqual(await pointRows.evaluateAll(rows => rows.map(row => row.dataset.runtimePoint)), ['in1.p'])
    await navigate(page, '告警中心', '告警运维')
    await heading(page, '告警中心').waitFor()
    const alarmRows = page.locator('[data-alarm-id]')
    await alarmRows.first().waitFor()
    await chooseField(page, '状态筛选', 'active')
    assert.equal(await alarmRows.count(), 0)
    await chooseField(page, '状态筛选', 'recovered')
    await chooseField(page, '设备筛选', { label: '动力回路' })
    await alarmRows.first().waitFor()
    const recovered = await alarmRows.evaluateAll(rows => rows.map(row => row.dataset.alarmStatus))
    assert.ok(recovered.every(status => status === 'recovered'))
    await alarmRows.first().getByRole('button', { name: '处置详情' }).click()
    const alarmLink = page.getByRole('dialog').getByRole('link', { name: '查看趋势' })
    const expectedTrend = new URL(await alarmLink.getAttribute('href'), url)
    assert.ok(new URLSearchParams(expectedTrend.hash.split('?')[1]).get('at'))
    await screenshot(page, 'monitor-alarms.png')
    await alarmLink.click()
    await page.waitForURL(expectedTrend.href)
    await heading(page, '历史趋势').waitFor()

    await navigate(page, '图纸模板', '图形配置')
    await itemText(page, 'main-current', 'in1.i')
    await navigate(page, '运行总览')
    await heading(page, '运行总览').waitFor()
    await page.setViewportSize({ width: 1024, height: 768 })
    await noOverflow(page, '窄窗口运行总览', false)
    await screenshot(page, 'overview-1024.png')
    await page.setViewportSize({ width: 390, height: 844 })
    await noOverflow(page, '手机运行总览', false)
    await screenshot(page, 'overview-390.png')
    for (const [name, group] of [['历史趋势', '数据分析'], ['告警中心', '告警运维'], ['设备台账', '设备管理'], ['实时测点', '实时监测']]) {
      await navigate(page, name, group)
      await heading(page, name).waitFor()
      await noOverflow(page, `手机${name}`, false)
    }
    const endpoints = ['/api/telemetry', '/api/history', '/api/alarms', '/api/alarm', '/api/live', '/api/example']
    assert.ok(endpoints.every(endpoint => requests.some(([, path]) => path === endpoint)))
    verifyReadOnly(requests, endpoints)
  } finally {
    await context.close()
  }
}

async function testNavigationAndAppearance(browser, url) {
  const preRender = await browser.newContext({ viewport, colorScheme: 'light', javaScriptEnabled: false })
  try {
    const initial = await preRender.newPage()
    await initial.goto(url)
    assert.equal(await initial.locator('html').getAttribute('data-theme'), 'dark')
    assert.equal(await initial.locator('html').getAttribute('data-shape'), 'electric-v1')
    assert.equal(await initial.locator('meta[name="theme-color"]').getAttribute('content'), '#071b35')
    assert.equal(await initial.locator('html').evaluate(root => getComputedStyle(root).colorScheme), 'dark')
  } finally {
    await preRender.close()
  }

  const context = await browser.newContext({ viewport, colorScheme: 'light' })
  const page = watchPage(await context.newPage())
  const hash = () => new URL(page.url()).hash
  try {
    await page.goto(`${url}#/devices?status=online`)
    await heading(page, '设备台账').waitFor()
    const nav = navigation(page)
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark', '首次打开使用深色，独立于系统外观')
    assert.equal(await page.locator('html').getAttribute('data-accent'), 'blue')
    const navSize = await nav.evaluate(menu => menu.getBoundingClientRect().width)
    assert.equal(navSize, 224)
    const navLinks = nav.getByRole('link')
    assert.equal(await navLinks.count(), 29)
    assert.equal(await navLinks.filter({ hasText: '设备分组' }).count(), 1)
    assert.equal(await nav.getByRole('link', { name: '站点总览', exact: true }).count(), 1)
    assert.equal(await nav.getByRole('link', { name: '产品模型', exact: true }).count(), 1)
    assert.equal(await nav.getByRole('link', { name: '资产管理', exact: true }).count(), 1)
    assert.equal(await nav.getByRole('link', { name: '电能质量', exact: true }).count(), 1)
    assert.equal(await navLinks.filter({ hasText: '通知设置' }).count(), 0)
    assert.equal(await navLinks.filter({ hasText: /^设置$/ }).count(), 1)
    assert.equal(await nav.getByRole('link', { name: '账号管理', exact: true }).count(), 1)
    assert.equal(await nav.getByRole('link', { name: '审计日志', exact: true }).count(), 1)
    assert.equal(await nav.getByRole('link', { name: '平台授权', exact: true }).count(), 1)
    for (const name of ['我的看板', '负荷分析', '联动规则']) {
      assert.equal(await nav.getByRole('link', { name, exact: true }).count(), 1)
    }
    const lastPrimaryLink = nav.getByRole('link', { name: '平台授权', exact: true })
    await lastPrimaryLink.scrollIntoViewIfNeeded()
    assert.equal(await lastPrimaryLink.evaluate(link => {
      const scroll = link.closest('.nav-scroll')
      return link.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().bottom
    }), true, '1366×768 应可独立滚动到系统管理入口')
    await button(page, '收起导航').click()
    await nav.waitFor({ state: 'hidden' })
    await page.reload()
    await heading(page, '设备台账').waitFor()
    await nav.waitFor({ state: 'hidden' })
    await button(page, '展开导航').click()
    const realtime = nav.getByRole('button', { name: '实时监测', exact: true })
    const liveLink = nav.getByRole('link', { name: '一次接线图', exact: true })
    const original = hash()
    await realtime.click()
    assert.equal(await realtime.getAttribute('aria-expanded'), 'false')
    await liveLink.waitFor({ state: 'hidden' })
    assert.equal(hash(), original)
    await realtime.click()
    assert.equal(await realtime.getAttribute('aria-expanded'), 'true')
    assert.equal(hash(), original)

    const search = page.getByRole('searchbox', { name: '搜索设备' })
    await search.fill('动力')
    await button(page, '最近有效采样').click()
    await page.waitForURL(url => url.hash.includes('q=') && url.hash.includes('sort=lastValid'))
    const filteredList = hash()
    const ledgerLink = nav.getByRole('link', { name: '设备台账', exact: true })
    await page.getByRole('link', { name: '动力回路', exact: true }).click()
    await heading(page, '动力回路').waitFor()
    assert.equal(await ledgerLink.getAttribute('aria-current'), 'location')
    assert.equal(await nav.locator('[aria-current]').count(), 1)
    await page.reload()
    await heading(page, '动力回路').waitFor()
    await page.locator('.detail-actions').getByRole('link', { name: '设备台账' }).click()
    await heading(page, '设备台账').waitFor()
    assert.equal(hash(), filteredList)
    assert.equal(await search.inputValue(), '动力')
    assert.equal(await selectField(page, '设备状态筛选').inputValue(), 'online')
    assert.equal(await page.locator('th[aria-sort="ascending"]').innerText(), '最近有效采样')
    assert.equal(await ledgerLink.getAttribute('aria-current'), 'page')
    await page.goForward()
    await heading(page, '动力回路').waitFor()
    await page.goBack()
    await heading(page, '设备台账').waitFor()

    await navigate(page, '监控大屏', '实时监测')
    await heading(page, '汇能智能 · 配电监控大屏').waitFor()
    await page.reload()
    await page.getByRole('link', { name: '返回上一页' }).click()
    await heading(page, '设备台账').waitFor()
    assert.equal(hash(), filteredList)

    await page.goto(`${url}#/device?device=missing`)
    await heading(page, '设备详情').waitFor()
    await page.getByText('没有找到此设备，请返回设备台账。', { exact: true }).waitFor()
    assert.equal(await page.locator('[data-device-point]').count(), 0)
    assert.equal(await ledgerLink.getAttribute('aria-current'), 'location')
    await page.goto(`${url}#/missing`)
    await heading(page, '找不到页面').waitFor()
    assert.equal(await nav.locator('[aria-current]').count(), 0)
    await page.goto(`${url}#/Points/?device=in1&quality=good`)
    await heading(page, '实时测点').waitFor()
    const pointSearch = page.getByRole('searchbox', { name: '搜索设备或测点' })
    await pointSearch.fill('in1.i')
    await page.waitForURL(/#\/points\?.*q=in1\.i/)
    const filteredPoints = hash()
    const pointLink = page.locator('[data-runtime-point="in1.i"]').getByRole('link')
    await pointLink.click()
    await currentBinding(page, 'in1.i')
    await page.getByRole('link', { name: '返回实时测点' }).click()
    await heading(page, '实时测点').waitFor()
    assert.equal(hash(), filteredPoints)
    assert.equal(await pointSearch.inputValue(), 'in1.i')
    assert.equal(await selectField(page, '质量筛选').inputValue(), 'good')

    await page.goto(`${url}#/compare?point=out1.i&hours=6`)
    await heading(page, '曲线对比').waitFor()
    const compareSearch = page.getByRole('searchbox', { name: '搜索对比测点' })
    await compareSearch.fill('in1.ia')
    const comparePoint = page.getByRole('checkbox', { name: '1号进线 Ia in1.ia', exact: true })
    await comparePoint.check()
    await page.waitForURL(/#\/compare\?.*points=/)
    const compareRoute = hash()
    await navigate(page, '历史趋势', '数据分析')
    await heading(page, '历史趋势').waitFor()
    await pickTrendPoint(page, 'out1.i', '电流 A', '动力回路')
    await button(page, '6 小时').click()
    assert.equal(await button(page, '6 小时').getAttribute('aria-pressed'), 'true')
    await button(page, '1 小时').click()
    await page.waitForURL(/#\/history\?.*hours=1$/)
    const trendRoute = hash()
    await page.reload()
    await heading(page, '历史趋势').waitFor()
    assert.equal(hash(), trendRoute)
    assert.equal(await button(page, '1 小时').getAttribute('aria-pressed'), 'true')
    await page.goBack()
    await heading(page, '曲线对比').waitFor()
    assert.equal(hash(), compareRoute)
    await comparePoint.waitFor()
    assert.equal(await comparePoint.isChecked(), true)
    assert.equal(await compareSearch.inputValue(), 'in1.ia')

    const selectedNav = nav.locator('[aria-current]')
    const initialSelection = await selectedNav.evaluate(link => getComputedStyle(link).color)
    await navigate(page, '设置')
    const appearance = page.locator('.settings-page')
    assert.equal(await appearance.getByRole('radio', { name: '深色' }).isChecked(), true)
    await appearance.getByRole('radio', { name: '圆角', exact: true }).check()
    for (const [label, accent] of [['青碧', 'teal'], ['翠绿', 'emerald'], ['琥珀', 'amber'], ['玫瑰', 'rose'], ['经典蓝', 'blue'], ['紫罗兰', 'purple']]) {
      await appearance.getByRole('radio', { name: label }).check()
      assert.equal(await page.locator('html').getAttribute('data-accent'), accent)
    }
    await screenshot(page, 'appearance-dark-purple-settings.png')
    await page.goBack()
    await heading(page, '曲线对比').waitFor()
    assert.equal(hash(), compareRoute)
    assert.equal(await comparePoint.isChecked(), true)
    assert.notEqual(await selectedNav.evaluate(link => getComputedStyle(link).color), initialSelection)
    await page.reload()
    await heading(page, '曲线对比').waitFor()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    assert.equal(await page.locator('html').getAttribute('data-accent'), 'purple')
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'round')
    await screenshot(page, 'navigation-dark-purple-1366.png')
    await page.setViewportSize({ width: 390, height: 844 })
    await button(page, '展开导航').click()
    await navigate(page, '设置')
    await page.goBack()
    await heading(page, '曲线对比').waitFor()
    await nav.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '展开导航')
    await noOverflow(page, '深色手机曲线对比', false)

    await page.getByRole('button', { name: '展开导航' }).click()
    await navigate(page, '设置')
    await appearance.getByRole('radio', { name: '浅色', exact: true }).check()
    await appearance.getByRole('radio', { name: '直角', exact: true }).check()
    assert.equal(await appearance.locator('.appearance-shapes .appearance-choice').count(), 10)
    await screenshot(page, 'theme-shape-settings-light-390.png')
    await page.goBack()
    await heading(page, '曲线对比').waitFor()
    await page.reload()
    await heading(page, '曲线对比').waitFor()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
    assert.equal(await page.locator('html').getAttribute('data-accent'), 'purple')
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'square')
    await page.emulateMedia({ colorScheme: 'dark' })
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light', '手动浅色不受系统设置改变影响')
    await button(page, '展开导航').click()
    await navigate(page, '设置')
    await appearance.getByRole('radio', { name: '跟随系统' }).check()
    await appearance.getByRole('radio', { name: '圆角', exact: true }).check()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
    await page.goBack()
    await heading(page, '曲线对比').waitFor()
    await page.reload()
    await heading(page, '曲线对比').waitFor()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'round')
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
    await button(page, '展开导航').click()
    await navigate(page, '设置')
    await appearance.getByRole('button', { name: '恢复默认外观', exact: true }).click()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    assert.equal(await page.locator('html').getAttribute('data-accent'), 'blue')
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'electric-v1')
    await page.goBack()
    await heading(page, '曲线对比').waitFor()
    await page.evaluate(() => localStorage.setItem('huineng.appearance.v1', '{bad json'))
    await page.reload()
    await heading(page, '曲线对比').waitFor()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    assert.equal(await page.locator('html').getAttribute('data-accent'), 'blue')
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'electric-v1')
  } finally {
    await context.close()
  }
}

async function testPlatformFeatures(browser, url) {
  const context = await browser.newContext({ viewport, acceptDownloads: true })
  const page = watchPage(await context.newPage())
  const requests = []
  collectApi(page, requests)
  try {
    await page.goto(url)
    await heading(page, '运行总览').waitFor()
    await navigate(page, '设备台账', '设备管理')
    await page.getByRole('link', { name: '动力回路', exact: true }).click()
    await heading(page, '动力回路').waitFor()
    await page.locator('[data-device-point="out1.i"]').waitFor()
    await page.getByRole('region', { name: '近期告警' }).locator('li').first().waitFor()
    await chooseField(page, '趋势测点', 'out1.i')
    await page.locator('.detail-plot .trace').first().waitFor()
    await noOverflow(page, '设备详情', false)
    await screenshot(page, 'device-detail-1366.png')

    await page.getByRole('link', { name: '加入曲线对比' }).click()
    await heading(page, '曲线对比').waitFor()
    const chart = page.locator('.comparison-plot')
    const activeLine = chart.locator('[data-series="out1.i"] path').first()
    await activeLine.waitFor()
    assert.equal(await selectField(page, '测点单位').inputValue(), 'A')
    const gapCount = await chart.locator('[data-series="out1.i"]').getAttribute('data-gap-count')
    assert.ok(Number(gapCount) > 0, '对比图应保留仿真缺测段')
    const toggle = page.getByRole('button', { name: '显示动力回路 · 电流', exact: true })
    await toggle.click()
    assert.equal(await chart.locator('[data-series="out1.i"]').count(), 0)
    await toggle.click()
    await activeLine.waitFor()
    const chartBounds = await chart.boundingBox()
    await page.mouse.move(chartBounds.x + chartBounds.width * .55, chartBounds.y + chartBounds.height * .5)
    await chart.getByRole('status').waitFor()
    await chart.focus()
    await chart.press('ArrowRight')
    await chart.getByRole('status').waitFor()
    await noOverflow(page, '曲线对比', false)
    await screenshot(page, 'compare-1366.png')
    await page.getByRole('searchbox', { name: '搜索对比测点' }).fill('in1.i')
    await page.getByRole('checkbox', { name: '1号进线 电流 in1.i', exact: true }).check()
    assert.equal(await page.getByRole('checkbox', { name: '1号进线 Ia in1.ia', exact: true }).isDisabled(), true)
    await button(page, '6 小时').click()
    await activeLine.waitFor()
    await navigate(page, '历史趋势', '数据分析')
    await heading(page, '历史趋势').waitFor()
    await pickTrendPoint(page, 'out1.i', '电流 A', '动力回路')
    await button(page, '6 小时').click()
    assert.equal(await button(page, '6 小时').getAttribute('aria-pressed'), 'true')
    await page.getByRole('link', { name: '加入曲线对比' }).click()
    await heading(page, '曲线对比').waitFor()
    await activeLine.waitFor()
    assert.equal(await chart.locator('[data-series]').count(), 2)

    await navigate(page, '用能分析', '数据分析')
    await heading(page, '用能分析').waitFor()
    await chooseField(page, '分析回路', 'out1.p')
    await button(page, '近 7 天').click()
    await page.locator('.energy-bar-button').first().waitFor()
    await screenshot(page, 'energy-1366.png')
    await navigate(page, '运行报表', '数据分析')
    await heading(page, '运行报表').waitFor()
    await chooseField(page, '报表回路', 'out1.p')
    await button(page, '近 7 天').click()
    const [exported] = await Promise.all([page.waitForEvent('download'), button(page, '导出 CSV').click()])
    assert.match(exported.suggestedFilename(), /out1\.p-168小时\.csv$/)
    const csv = await readFile(await exported.path(), 'utf8')
    assert.ok(csv.startsWith('\uFEFF') && csv.includes('估算用电量（kWh）') && csv.includes('out1.p'))
    await screenshot(page, 'reports-1366.png')
    verifyReadOnly(requests, ['/api/telemetry', '/api/history', '/api/alarms'])

    await navigate(page, '设备台账', '设备管理')
    await page.getByRole('link', { name: '动力回路', exact: true }).click()
    await page.getByRole('link', { name: '新建工单' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    assert.equal(await selectField(dialog, '设备').inputValue(), '动力回路')
    await dialog.getByRole('textbox', { name: '工单标题' }).fill('设备详情手工建单验证')
    await dialog.getByRole('textbox', { name: '任务说明' }).fill('检查动力回路采集状态。')
    await dialog.getByRole('button', { name: '保存工单', exact: true }).click()
    await dialog.getByText('手动创建', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })

    await navigate(page, '告警中心', '告警运维')
    const deviceAlarm = page.locator('[data-alarm-id]').filter({ hasText: '动力回路' }).first()
    await deviceAlarm.getByRole('button', { name: '处置详情' }).click()
    await dialog.getByRole('button', { name: '确认告警' }).click()
    await dialog.getByText(/^已确认 ·/).waitFor()
    await dialog.getByRole('textbox', { name: '处置备注' }).fill('查看过历史曲线并记录。')
    await dialog.getByRole('button', { name: '添加备注' }).click()
    await dialog.getByText('查看过历史曲线并记录。', { exact: true }).waitFor()
    await dialog.getByRole('button', { name: '创建工单' }).click()
    await dialog.getByRole('textbox', { name: '工单标题' }).fill('告警关联闭环验证')
    await dialog.getByRole('textbox', { name: '任务说明' }).fill('复核越限时间和采样质量。')
    await dialog.getByRole('button', { name: '保存工单', exact: true }).click()
    await dialog.getByRole('link', { name: '查看来源告警' }).waitFor()
    await dialog.getByRole('textbox', { name: '负责人' }).fill('值班组')
    await dialog.getByRole('button', { name: '保存指派' }).click()
    await dialog.getByRole('button', { name: '开始处理' }).click()
    await dialog.getByRole('textbox', { name: '处理记录' }).fill('已复核曲线。')
    await dialog.getByRole('button', { name: '添加记录' }).click()
    await dialog.getByText('已复核曲线。', { exact: true }).waitFor()
    await dialog.getByRole('textbox', { name: '完工说明' }).fill('完成现场记录与测点核对。')
    await dialog.getByRole('button', { name: '提交完工' }).click()
    await dialog.getByText('完成现场记录与测点核对。', { exact: true }).waitFor()
    await screenshot(page, 'work-order-completed-1366.png')
    await dialog.getByRole('link', { name: '查看来源告警' }).click()
    await dialog.getByRole('link', { name: '查看工单' }).click()
    await dialog.getByText('完成现场记录与测点核对。', { exact: true }).waitFor()
    await page.reload()
    await dialog.getByText('完成现场记录与测点核对。', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('[data-work-order-status="completed"]').filter({ hasText: '告警关联闭环验证' }).waitFor()
    await page.locator('[data-work-order-status="pending"]').filter({ hasText: '设备详情手工建单验证' }).waitFor()
    await screenshot(page, 'workorders-1366.png')
    const writes = requests.filter(([method]) => method !== 'GET')
    assert.ok(writes.length >= 8 && writes.every(([, , role]) => role === 'operator'))
    assert.ok(requests.every(([, endpoint]) => !['/api/draft', '/api/publish', '/api/scenario'].includes(endpoint)))

    await page.setViewportSize({ width: 390, height: 844 })
    await button(page, '展开导航').click()
    await screenshot(page, 'platform-nav-390.png')
    for (const [name, group] of [['曲线对比', '数据分析'], ['用能分析', '数据分析'], ['运行报表', '数据分析'], ['工单中心', '告警运维']]) {
      await navigate(page, name, group)
      await heading(page, name).waitFor()
      await noOverflow(page, `手机${name}`, false)
    }
    await navigate(page, '设备台账', '设备管理')
    await page.getByRole('link', { name: '动力回路', exact: true }).click()
    await heading(page, '动力回路').waitFor()
    await noOverflow(page, '手机设备详情', false)
  } finally {
    await context.close()
  }
}

async function testDailyAndInspections(browser, url) {
  const context = await browser.newContext({ viewport, acceptDownloads: true })
  const page = watchPage(await context.newPage())
  const requests = []
  collectApi(page, requests)
  try {
    await page.goto(url)
    await heading(page, '运行总览').waitFor()
    await button(page, '收起导航').click()
    await navigation(page).waitFor({ state: 'hidden' })
    await page.reload()
    await button(page, '展开导航').waitFor()
    await button(page, '展开导航').click()
    await page.setViewportSize({ width: 1180, height: 560 })
    const navScroll = navigation(page).locator('.nav-scroll')
    assert.ok(await navScroll.evaluate(menu => menu.scrollHeight > menu.clientHeight), '短窗口应由左侧菜单独立滚动')
    await navigation(page).getByRole('link', { name: '图纸模板', exact: true }).scrollIntoViewIfNeeded()
    assert.ok(await navScroll.evaluate(menu => menu.scrollTop > 0))
    assert.equal(await navigation(page).getByRole('link', { name: '设置', exact: true }).isVisible(), true)
    await noOverflow(page, '短窗口侧栏', false)
    await page.setViewportSize(viewport)

    await navigate(page, '用电日报', '数据分析')
    await heading(page, '用电日报').waitFor()
    const dateInput = page.getByLabel('统计日期')
    const original = await dateInput.inputValue()
    await button(page, '前一天').click()
    const selectedDate = await dateInput.inputValue()
    assert.notEqual(selectedDate, original)
    await page.locator('.daily-table tbody tr').first().waitFor()
    await page.getByRole('button', { name: /00:00 用电明细/ }).first().click()
    await page.locator('.daily-detail').waitFor()
    await noOverflow(page, '用电日报', false)
    await screenshot(page, 'daily-1366.png')
    const [dailyDownload] = await Promise.all([page.waitForEvent('download'), button(page, '导出 CSV').click()])
    assert.ok(dailyDownload.suggestedFilename().includes(selectedDate))
    const dailyCsv = await readFile(await dailyDownload.path(), 'utf8')
    assert.ok(dailyCsv.startsWith('\uFEFF') && dailyCsv.includes('日期（UTC+8）') && dailyCsv.includes('23:00（kWh）'))
    await page.locator('.daily-detail').getByRole('link', { name: '查看趋势' }).click()
    await heading(page, '历史趋势').waitFor()
    assert.match(new URL(page.url()).hash, /\/history\?.*at=\d+/)
    await screenshot(page, 'history-1366.png')

    await navigate(page, '分时电费', '数据分析')
    await heading(page, '分时电费').waitFor()
    await chooseField(page, '费用回路', 'out1.p')
    await page.locator('.tariff-data-table tbody tr').first().waitFor()
    await button(page, '编辑基础规则').click()
    const firstEnd = page.getByRole('textbox', { name: '第 1 段结束' })
    const previousEnd = await firstEnd.inputValue()
    await firstEnd.fill('00:01')
    await button(page, '保存规则').click()
    await page.getByRole('alert').waitFor()
    await firstEnd.fill(previousEnd)
    await page.getByRole('spinbutton', { name: '峰价（元/kWh）' }).fill('1.234')
    await button(page, '保存规则').click()
    await page.getByText(/基础规则已保存在当前浏览器/).waitFor()
    await page.reload()
    await button(page, '编辑基础规则').click()
    assert.equal(await page.getByRole('spinbutton', { name: '峰价（元/kWh）' }).inputValue(), '1.234')
    await button(page, '取消').click()
    await page.locator('.tariff-data-table tbody tr').first().waitFor()
    await screenshot(page, 'tariffs-1366.png')
    verifyReadOnly(requests, ['/api/telemetry', '/api/history', '/api/alarms'])

    await navigate(page, '巡检计划', '告警运维')
    await heading(page, '巡检计划').waitFor()
    await button(page, '新建计划').click()
    const dialog = page.getByRole('dialog')
    await chooseField(dialog, '设备', '动力回路')
    await dialog.getByRole('textbox', { name: '计划名称' }).fill('动力回路每周巡检')
    await dialog.getByRole('spinbutton', { name: '巡检周期' }).fill('7')
    const siteDate = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
    await dialog.getByLabel('首次巡检日期').fill(siteDate)
    await dialog.getByRole('textbox', { name: '检查内容' }).fill('核对电流读数、设备状态和告警记录。')
    await dialog.getByRole('button', { name: '保存计划' }).click()
    const plan = page.locator('[data-inspection-plan-id]').filter({ hasText: '动力回路每周巡检' })
    await plan.waitFor()
    await plan.getByRole('button', { name: '编辑' }).click()
    await dialog.getByRole('spinbutton', { name: '巡检周期' }).fill('6')
    await dialog.getByRole('button', { name: '保存计划' }).click()
    await plan.getByText('每 6 天', { exact: true }).waitFor()
    await plan.getByRole('button', { name: '暂停' }).click()
    await plan.getByRole('button', { name: '启用' }).waitFor()
    assert.equal(await plan.getByRole('button', { name: '执行巡检' }).count(), 0)
    await plan.getByRole('button', { name: '启用' }).click()
    await plan.getByRole('button', { name: '执行巡检' }).click()
    await chooseField(dialog, '巡检结果', 'abnormal')
    await dialog.getByRole('textbox', { name: '巡检说明' }).fill('确认动力回路 A 相电流需复核。')
    await dialog.getByRole('button', { name: '保存巡检记录' }).click()
    await dialog.getByText('确认动力回路 A 相电流需复核。', { exact: true }).waitFor()
    await dialog.getByRole('button', { name: '创建工单' }).click()
    await dialog.getByRole('link', { name: '查看来源巡检' }).click()
    await dialog.getByRole('link', { name: '查看工单' }).waitFor()
    await screenshot(page, 'inspection-detail-1366.png')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('[data-inspection-record-id]').filter({ hasText: '动力回路每周巡检' }).waitFor()
    await screenshot(page, 'inspection-records-1366.png')
    await navigate(page, '巡检计划', '告警运维')
    await plan.waitFor()
    await screenshot(page, 'inspections-1366.png')
    await navigate(page, '巡检记录', '告警运维')
    await heading(page, '巡检记录').waitFor()
    await page.getByRole('searchbox', { name: '搜索巡检记录' }).fill('动力回路每周巡检')
    await chooseField(page, '结果筛选', 'abnormal')
    await page.locator('[data-inspection-record-id]').filter({ hasText: '动力回路每周巡检' }).getByRole('link', { name: '查看详情' }).click()
    await dialog.getByText('确认动力回路 A 相电流需复核。', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    assert.ok(requests.some(([method, endpoint, role]) => method === 'POST' && endpoint === '/api/inspections/execute' && role === 'operator'))
    assert.ok(requests.filter(([method]) => method === 'POST').every(([, , role]) => role === 'operator'))

    await page.setViewportSize({ width: 390, height: 844 })
    for (const [name, group] of [['用电日报', '数据分析'], ['分时电费', '数据分析'], ['巡检计划', '告警运维'], ['巡检记录', '告警运维']]) {
      await navigate(page, name, group)
      await heading(page, name).waitFor()
      await noOverflow(page, `手机${name}`, false)
    }
  } finally {
    await context.close()
  }
}

async function testStudio(browser, url) {
  const context = await browser.newContext({ viewport })
  const runtimeContext = await browser.newContext({ viewport })
  const narrowContext = await browser.newContext({ viewport: { width: 1024, height: 768 } })
  const studio = watchPage(await context.newPage())
  const live = watchPage(await runtimeContext.newPage())
  const narrow = watchPage(await narrowContext.newPage())
  const readings = watchPage(await runtimeContext.newPage())
  const sample = watchPage(await context.newPage())
  const pointRequests = []
  const exampleRequests = []
  collectApi(live, liveRequests)
  collectApi(readings, pointRequests)
  collectApi(sample, exampleRequests)

  await Promise.all([studio.goto(`${url}#/editor`), live.goto(`${url}#/live`), narrow.goto(`${url}#/editor`)])
  await Promise.all([studio, live, narrow].map((page) => itemText(page, 'main-current', 'in1.i')))
  await Promise.all([studio, live, narrow].map((page) => embedded(page)))
  await noOverflow(studio, '编辑页')
  await noOverflow(narrow, '窄窗口编辑页')
  await screenshot(studio, 'studio-1366.png')
  await screenshot(live, 'studio-live.png')
  await screenshot(narrow, 'studio-narrow.png')

  const total = await studio.locator('[data-item-id]').count()
  assert.equal(await inspector(live).count(), 0, '运行页默认隐藏详情面板')
  for (const kind of ['ct', 'vt', 'earth', 'fuse']) {
    assert.ok(await studio.locator(`[data-kind="${kind}"]`).isEnabled(), `图元库应提供 ${kind}`)
  }
  const drop = await diagramPosition(studio, 280, 66)
  await studio.locator('[data-kind="text"]').dragTo(diagram(studio), { targetPosition: drop })
  assert.equal(await studio.locator('[data-item-id]').count(), total + 1, '拖放应新增文字图元')
  const title = '试用验证 · 新增说明'
  const labelInput = inspector(studio).getByRole('textbox', { name: '名称' })
  await labelInput.fill(title)
  await labelInput.press('Enter')

  const breakerBefore = await digest(item(studio, 'main-breaker'))
  const wireBefore = await wire(studio, 'w-t1-qf0').getAttribute('points')
  await dragItem(studio, 'main-breaker', 42, 0)
  const breakerAfter = await digest(item(studio, 'main-breaker'))
  const wireAfter = await wire(studio, 'w-t1-qf0').getAttribute('points')
  assert.ok(breakerAfter.x > breakerBefore.x, '拖移后断路器的 X 坐标应增大')
  assert.notEqual(wireAfter, wireBefore, '拖移设备后，关联连线应重新计算')
  await connectMeters(studio)
  await selectItem(studio, 'main-breaker')
  await chooseField(inspector(studio), '电压等级', '10')
  assert.ok((await item(studio, 'main-breaker').getAttribute('class')).includes('voltage-high'))
  await button(studio, '撤销').click()
  assert.ok((await item(studio, 'main-breaker').getAttribute('class')).includes('voltage-low'))

  await selectItem(studio, 'main-current')
  await currentBinding(studio, 'in1.i')
  await studio.getByRole('tab', { name: '测点' }).click()
  await studio.getByRole('searchbox', { name: '搜索测点', exact: true }).fill('out1.i')
  const target = item(studio, 'main-current')
  const center = await svgCenter(target, 22)
  const bounds = await target.boundingBox()
  await studio.locator('[data-point="out1.i"]').dragTo(target, { targetPosition: { x: center.x - bounds.x, y: center.y - bounds.y } })
  await currentBinding(studio, 'out1.i')
  await button(studio, '撤销').click()
  await currentBinding(studio, 'in1.i')
  await button(studio, '放大').click()
  const viewBox = await diagram(studio).getAttribute('viewBox')
  await navigate(studio, '设置')
  const appearance = studio.locator('.settings-page')
  await appearance.getByRole('radio', { name: '圆角', exact: true }).check()
  await studio.goBack()
  await diagram(studio).waitFor()
  assert.equal(await diagram(studio).getAttribute('viewBox'), viewBox)
  await currentBinding(studio, 'in1.i')
  await navigate(studio, '设置')
  await appearance.getByRole('radio', { name: '直角', exact: true }).check()
  await studio.goBack()
  await diagram(studio).waitFor()
  await enterFullscreen(studio)
  await screenshot(studio, 'studio-fullscreen.png')
  await studio.keyboard.press('Escape')
  await embedded(studio)
  assert.equal(new URL(studio.url()).hash, '#/editor')
  assert.equal(await diagram(studio).getAttribute('viewBox'), viewBox)
  assert.deepEqual(await digest(item(studio, 'main-breaker')), breakerAfter)
  await currentBinding(studio, 'in1.i')
  assert.ok(await button(studio, '撤销').isEnabled())
  await button(studio, '重做').click()
  await currentBinding(studio, 'out1.i')
  await button(studio, '适配画布').click()

  await button(studio, '预览').click()
  await itemText(studio, 'main-current', 'out1.i')
  assert.deepEqual(await digest(item(studio, 'main-breaker')), breakerAfter, '预览应保留编辑位置')
  assert.equal(await wire(studio, 'w-t1-qf0').getAttribute('points'), wireAfter)
  await noOverflow(studio, '预览页')
  await screenshot(studio, 'studio-preview.png')
  await button(studio, '返回编辑').click()

  const [saveResponse] = await Promise.all([
    studio.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/draft' && response.request().method() === 'PUT'),
    button(studio, '保存').click(),
  ])
  assert.equal(saveResponse.status(), 200)
  const draft = await saveResponse.json()
  assert.equal(draft.version, 1)
  assert.equal(draft.doc.items.find((entry) => entry.id === 'main-current').pointId, 'out1.i')
  assert.ok(draft.doc.items.some((entry) => entry.label === title))
  await studio.reload()
  await itemText(studio, 'main-current', 'out1.i')
  assert.deepEqual(await digest(item(studio, 'main-breaker')), breakerAfter)
  assert.equal(await wire(studio, 'w-t1-qf0').getAttribute('points'), wireAfter)
  await itemText(live, 'main-current', 'in1.i')
  assert.deepEqual(await digest(item(live, 'main-breaker')), breakerBefore)
  assert.equal(await wire(live, 'w-t1-qf0').getAttribute('points'), wireBefore)
  assert.equal(await live.locator('[data-item-id]').count(), total)

  const [publishResponse] = await Promise.all([
    studio.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/publish' && response.request().method() === 'POST'),
    button(studio, '发布').click(),
  ])
  assert.equal(publishResponse.status(), 200)
  const release = await publishResponse.json()
  assert.equal(release.version, 2)
  assert.equal(release.publishedRevision, draft.revision)
  await itemText(live, 'main-current', 'out1.i')
  await live.getByText('运行版 V2', { exact: true }).waitFor()
  assert.deepEqual(await digest(item(live, 'main-breaker')), breakerAfter)
  assert.equal(await wire(live, 'w-t1-qf0').getAttribute('points'), wireAfter)
  assert.equal(await live.locator('[data-item-id]').count(), total + 1)
  await noOverflow(live, '运行页')

  await enterFullscreen(live)
  await noOverflow(live, '全屏运行页')
  await button(live, '退出全屏').click()
  await embedded(live)
  assert.equal(new URL(live.url()).hash, '#/live')

  await readings.goto(`${url}#/points`)
  const current = readings.locator('[data-runtime-point="out1.i"]')
  await current.getByRole('link').waitFor()
  await readings.locator('[data-runtime-point="in1.i"]').getByText('未绑定图元', { exact: true }).waitFor()
  await noOverflow(readings, '实时测点页', false)
  await screenshot(readings, 'studio-points.png')
  await readings.setViewportSize({ width: 1024, height: 768 })
  await noOverflow(readings, '窄窗口实时测点页', false)
  await button(readings, '收起设备目录').click()
  await button(readings, '展开设备目录').click()
  await button(readings, '折叠设备').click()
  assert.equal(await readings.locator('#point-device-list').isVisible(), false)
  await button(readings, '展开设备').click()
  await readings.getByRole('searchbox', { name: '搜索设备或测点' }).fill('out1.i')
  const searched = await readings.locator('[data-runtime-point]').evaluateAll(rows => rows.map(row => row.dataset.runtimePoint))
  assert.ok(searched.includes('out1.i') && searched.every(id => id.startsWith('out1.i')))
  await current.getByRole('link').click()
  await currentBinding(readings, 'out1.i')
  assert.equal(await readings.locator('.asset-panel').count(), 0)
  await button(readings, '关闭详情').click()
  assert.equal(await inspector(readings).count(), 0)
  await navigate(readings, '实时测点', '实时监测')
  await current.getByRole('link').waitFor()
  assert.ok(pointRequests.some(([, endpoint]) => endpoint === '/api/live'))
  assert.ok(pointRequests.some(([, endpoint]) => endpoint === '/api/telemetry'))
  verifyReadOnly(pointRequests, ['/api/live', '/api/telemetry', '/api/alarms'])

  await sample.goto(`${url}#/example`)
  await itemText(sample, 'main-current', 'in1.i')
  await embedded(sample)
  assert.deepEqual(await digest(item(sample, 'main-breaker')), breakerBefore)
  assert.ok(exampleRequests.some(([, endpoint]) => endpoint === '/api/example'))
  verifyReadOnly(exampleRequests, ['/api/example', '/api/telemetry', '/api/alarms'])
  await screenshot(sample, 'studio-example.png')
  await button(sample, '使用模板').click()
  await button(sample, '取消').click()
  assert.equal(new URL(sample.url()).hash, '#/example')
  verifyReadOnly(exampleRequests, ['/api/example', '/api/telemetry', '/api/alarms'])
  await button(sample, '使用模板').click()
  await button(sample, '载入模板').click()
  await sample.waitForURL(`${url}#/editor`)
  await itemText(sample, 'main-current', 'in1.i')
  assert.equal(await sample.locator('[data-item-id]').count(), total)
  await itemText(live, 'main-current', 'out1.i')
  await button(sample, '撤销').click()
  await itemText(sample, 'main-current', 'out1.i')
  assert.equal(await sample.locator('[data-item-id]').count(), total + 1)
  assert.deepEqual(await digest(item(sample, 'main-breaker')), breakerAfter)
  assert.ok(exampleRequests.some(([, endpoint]) => endpoint === '/api/draft'))
  assert.ok(exampleRequests.every(([method]) => method === 'GET'), '载入或撤销示例不应写入草稿或运行版')

  await selectItem(studio, 'main-current')
  const unsavedName = '尚未保存的本地测量'
  await labelInput.fill(unsavedName)
  await labelInput.press('Enter')
  await navigate(studio, '实时测点', '实时监测')
  await studio.locator('[data-runtime-point="out1.i"]').waitFor()
  await navigate(studio, '组态工作台', '图形配置')
  await itemText(studio, 'main-current', unsavedName)
  await button(studio, '撤销').click()
  await currentBinding(studio, 'out1.i')
  assert.equal(await labelInput.inputValue(), release.doc.items.find((entry) => entry.id === 'main-current').label)

  await selectItem(live, 'main-current')
  await currentBinding(live, 'out1.i')
  await button(studio, '越限').click()
  await inspector(live).locator('.quality-label.alarm').filter({ hasText: '越限' }).waitFor()
  await chooseField(readings, '质量筛选', 'alarm')
  await current.waitFor()
  assert.equal(await readings.locator('[data-runtime-point]:not(:has(.point-badge.alarm))').count(), 0)
  await button(studio, '离线').click()
  await inspector(live).locator('.binding-card dd.stale').filter({ hasText: '失效' }).waitFor()
  await inspector(live).getByText('最近有效', { exact: true }).waitFor()
  await itemText(studio, 'main-current', '失效')
  await itemText(live, 'main-current', '失效')
  await screenshot(live, 'studio-offline.png')
  await button(studio, '正常').click()
  await inspector(live).locator('.quality-label.good').filter({ hasText: '正常' }).waitFor()
  assert.ok(liveRequests.some(([, endpoint]) => endpoint === '/api/live'))
  assert.ok(liveRequests.some(([, endpoint]) => endpoint === '/api/telemetry'))
  verifyReadOnly(liveRequests, ['/api/live', '/api/telemetry', '/api/alarms'])
  assert.deepEqual(errors, [])
}

await mkdir(shots, { recursive: true })
const temporary = await mkdtemp(path.join(tmpdir(), 'huineng-studio-'))
const server = startServer(path.join(temporary, 'studio.sqlite3'))
let browser
try {
  const url = await serverUrl(server)
  const edge = process.env.EDGE_PATH ? { executablePath: process.env.EDGE_PATH } : { channel: 'msedge' }
  browser = await chromium.launch({ ...edge, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] })
  if (process.argv.includes('--event-notices')) {
    await testEventNotices(browser, url, { navigate, selectItem, screenshot })
    await testNotificationSettings(browser, url, { navigate, screenshot })
    console.log('通过 Edge 告警提示、全屏、草稿恢复、三色和多渠道订阅设置回归。')
  } else if (process.argv.includes('--accounts')) {
    await testAccounts(browser, url, { navigate, screenshot })
    console.log('通过 Edge 首次启用、权限组、子账号覆盖、改密、停用及站内权限回归。')
  } else if (process.argv.includes('--service-tickets')) {
    await testServiceTickets(browser, url, { screenshot })
    console.log('通过 Edge 双端服务工单、来源校验、Cookie 隔离、主题、离线和权限回归。')
  } else if (process.argv.includes('--my-dashboard')) {
    await testDashboardWidgets(browser, url, { screenshot })
    await testMyDashboard(browser, url, { navigate, screenshot })
    console.log('通过 Edge 我的看板、实时状态、浏览器保存、账号隔离和权限回归。')
  } else if (process.argv.includes('--stable-nav')) {
    await testStableSidebar(browser, url)
    console.log('通过 Edge 1920×960、1366×768、1024×768、390×844 侧栏布局、键盘和独立滚动回归。')
  } else if (process.argv.includes('--appearance-shapes')) {
    await testAppearanceShapes(browser, url)
    console.log('通过 Edge 三套外观、深浅主题、主题色、旧偏好和手机布局回归。')
  } else if (process.argv.includes('--device-favorites')) {
    await testDeviceFavorites(browser, url)
    console.log('通过 Edge 设备星标、筛选、返回、刷新、通讯状态和账号隔离回归。')
  } else if (process.argv.includes('--demand-analysis')) {
    await testDemandAnalysis(browser, url)
    console.log('通过 Edge 需量日期、热力、峰值时间、支路下钻和手机布局回归。')
  } else if (process.argv.includes('--workorder-costs')) {
    await testWorkOrderCosts(browser, url, { screenshot })
    console.log('通过 Edge 工单领退料、工时、异常回执核对、费用冲销、导出和完工只读回归。')
  } else if (process.argv.includes('--device-topology-spares')) {
    await testDeviceTopologySpares(browser, url, { screenshot })
    console.log('通过 Edge 拓扑、设备档案、演示备件流水和正式数据隔离回归。')
  } else if (process.argv.includes('--menu-visibility')) {
    await testMenuVisibility(browser, url)
    console.log('通过 Edge 菜单预设、组合、账号隔离、权限、直链及手机布局回归。')
  } else if (process.argv.includes('--message-inbox')) {
    await testMessageInbox(browser, url, { screenshot })
    console.log('通过 Edge 站内消息来源、明细与读态、权限范围和手机布局回归。')
  } else if (process.argv.includes('--customer-routes')) {
    await testCustomerRoutes(browser, url, shots)
  } else if (process.argv.includes('--customer-routes-glass')) {
    await testCustomerRoutes(browser, url, shots, { shape: 'glass' })
  } else if (process.argv.includes('--customer-routes-glass-v2')) {
    await testCustomerRoutes(browser, url, shots, { shape: 'glass-v2' })
  } else if (process.argv.includes('--customer-platform-config')) {
    await testCustomerPlatformConfig(browser, url, { screenshot })
    console.log('通过 Edge 旧配置隔离、项目首页、个人偏好和授权变更回归。')
  } else if (process.argv.includes('--settings-page')) {
    await testSettingsPage(browser, url, { screenshot })
    console.log('通过 Edge 设置入口、旧链接、草稿保留、权限、密码字段清理和桌面手机布局。')
  } else if (process.argv.includes('--motion')) {
    await testRouteMotionAndScrollbars(browser, url)
    console.log('通过 Edge 页面分层入场、快速切换、减少动态、滚动条和键盘回归。')
  } else if (process.argv.includes('--search-selects')) {
    await testSearchableControls(browser, url)
    console.log('通过 Edge 搜索下拉、回写选值、键盘及手机弹层回归。')
  } else if (process.argv.includes('--svg-layout')) {
    await testSvgLayout(browser, url, shots)
  } else if (process.argv.includes('--value-motion')) {
    await testValueMotion(browser, url, screenshot)
    console.log('通过 Edge 支路环形、占比条、排行和仪表数值补间与减少动态回归。')
  } else if (process.argv.includes('--title-layout')) {
    await testTitleLayout(browser, url, shots)
  } else if (process.argv.includes('--site-inventory')) {
    await testSiteInventory(browser, url, { screenshot })
    console.log('通过 Edge 主平台项目、站点、区域和型号建档，测点查询以及客户跨标签同步、权限和本地回退。')
  } else if (process.argv.includes('--power-quality')) {
    await testPowerQuality(browser, url, { screenshot })
    console.log('通过 Edge 电能质量回放、事件定位、CSV、设备绑定、离线和权限回归。')
  } else if (process.argv.includes('--platform-authorization')) {
    await testPlatformAuthorization(browser, url, { screenshot })
    console.log('通过 Edge 平台授权同步、模块限制、账号权限预览、期限、断线和站点独立运行回归。')
  } else if (process.argv.includes('--site-scope')) {
    await testSiteScope(browser, url, { screenshot })
    console.log('通过 Edge 站点范围预览、组织关联、在线撤权、旧链接、账户改密和审计隔离回归。')
  } else if (process.argv.includes('--asset-management')) {
    await testAssetManagement(browser, url, { screenshot })
    console.log('通过 Edge 资产台账、站点定位、地图联动、权限和改动持久化回归。')
  } else {
    await testRouteMotionAndScrollbars(browser, url)
    await testSearchableControls(browser, url)
    await testStableSidebar(browser, url)
    await testWideWorkspace(browser, url)
    await testAppearanceShapes(browser, url)
    await testOptionRows(browser, url)
    await testFullscreenNavigation(browser, url)
    await testMonitoring(browser, url)
    await testNavigationAndAppearance(browser, url)
    await testPlatformFeatures(browser, url)
    await testDailyAndInspections(browser, url)
    await testStudio(browser, url)
    console.log('通过 Edge 业务端导航与外观、设备与趋势、用能报表、电费规则、工单与巡检、组态全量回归。')
  }
} finally {
  try {
    await browser?.close()
  } finally {
    if (server.exitCode === null && server.signalCode === null && server.pid) {
      const stopped = once(server, 'exit')
      server.kill()
      await stopped
    }
    await rm(temporary, { recursive: true, force: true })
  }
}




