// Run with HUINENG_TEST_DIST pointing to an enterprise build, or use the local Vite source.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const dist = process.env.HUINENG_TEST_DIST
const server = await createServer({
  root: dist, configFile: dist ? false : fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../.qa/settings-panels-cache/', import.meta.url)),
  server: { host: '127.0.0.1', port: 0, hmr: false },
})
await server.listen()
const base = server.resolvedUrls.local[0]
const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
  ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
const errors = []
const rows = (n, make) => Array.from({ length: n }, (_, i) => make(i))
const models = rows(11, i => {
  const deviceId = i ? 'out' + i : 'in1'
  return { deviceId, name: i ? '出线 ' + i : '1号进线', schema: 'fixture',
    points: rows(i ? 16 : 36, j => ({ pointId: deviceId + (j ? '.m' + j : '.p'),
      name: j ? '测点 ' + j : '有功功率', unit: 'kW', editable: true })) }
})

function fixture(path) {
  const now = Date.now()
  const delivery = { mode: 'simulation', gatewayId: 'fixture', connected: true, sentAt: now }
  switch (path) {
    case '/api/session': return { mode: 'authenticated', canSetup: false, user: {
      id: 'qa', name: '站点管理员', username: 'qa', administrator: true, mustChangePassword: false, siteScope: 'all',
      permissions: ['monitor.view', 'devices.view', 'analysis.view', 'alarms.view', 'notifications.manage'],
    } }
    case '/api/telemetry': return { scenario: 'normal', timestamp: now, delivery,
      points: models.flatMap(m => m.points.map(p => ({ id: p.pointId, device: m.name, name: p.name,
        unit: p.unit, time: now, quality: 'good', value: 10 }))) }
    case '/api/alarms': return { source: 'simulation', events: [] }
    case '/api/assets': return { assets: [], areas: [], devices: [], positions: [] }
    case '/api/point-table': return { gatewayId: delivery.gatewayId, version: 1, entries: [], history: [], models }
    case '/api/api-catalog': return { scope: 'project', items: rows(40, i => ({
      group: '平台业务', name: '接口 ' + i, method: 'GET', path: '/api/fixture-' + i, access: '只读', params: [], fields: [],
    })) }
    case '/api/project-runtime': return {
      project: { id: 'qa', instanceId: 'qa', name: '配电站', version: '1' }, timeline: [], events: [],
      serverTime: now, startedAt: now - 60000, checkedAt: now, intervalMs: 10000, storageOk: true,
      components: rows(20, i => ({ id: i ? 'link' + i : 'gateway', group: 'connection', name: '连接 ' + i,
        status: 'ok', detail: '在线', summary: '在线', latencyMs: 1, lastSeenAt: now, since: now - 60000, metrics: [] })),
    }
    case '/api/edge-collection': return { ...delivery, serverTime: now, intervalMs: 2000, outbox: null,
      backfill: { frames: 40, ranges: rows(40, i => ({ start: now - 5000 * (i + 1), end: now - 5000 * i, count: 1, receivedAt: now })) } }
  }
}

async function openPage(viewport, reducedMotion = 'reduce') {
  const page = await browser.newPage({ viewport, reducedMotion, hasTouch: viewport.width < 680, serviceWorkers: 'block' })
  page.setDefaultTimeout(9000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const request = route.request()
    if (!request.url().startsWith(base)) return route.abort()
    const path = new URL(request.url()).pathname
    if (!path.startsWith('/api/')) return route.continue()
    if (request.method() !== 'GET') errors.push(request.method() + ' ' + path)
    const json = fixture(path)
    return route.fulfill({ status: json ? 200 : 404, json: json ?? {} })
  })

  return page
}

async function directoryScroll(viewport) {
  const page = await openPage(viewport, 'no-preference')
  const mobile = viewport.width < 680
  const axis = mobile ? 'scrollLeft' : 'scrollTop'
  const directory = page.locator('.settings-sections .sections')
  const input = page.getByRole('searchbox', { name:'搜索设置' })
  const settle = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const offset = () => directory.evaluate((el, axis) => el[axis], axis)
  const end = async () => {
    const position = await directory.evaluate((el, axis) => {
      el[axis] = axis === 'scrollTop' ? el.scrollHeight : el.scrollWidth
      return el[axis]
    }, axis)
    assert.ok(position > 100, '需要溢出的设置目录')
    return position
  }
  const visible = () => directory.evaluate(box => {
    const row = box.querySelector('[aria-current]')?.getBoundingClientRect()
    const area = box.getBoundingClientRect()
    return row && row.top >= area.top - 1 && row.bottom <= area.bottom + 1 &&
      row.left >= area.left - 1 && row.right <= area.right + 1
  })
  await page.goto(base + '#/settings?tab=menu')
  await page.locator('.menu-settings-footer').waitFor()
  await directory.locator('a[href$="tab=point-table"]').waitFor({state:'attached'})
  const position = await end()
  await page.waitForResponse(r => new URL(r.url()).pathname === '/api/telemetry')
  await settle()
  assert.equal(await offset(), position, '测点更新不能抢走目录滚动位置')
  await input.fill('配置检查')
  await input.press('Escape')
  await settle()
  assert.equal(await offset(), position, '退出搜索应恢复浏览位置')
  await directory.evaluate((el, axis) => {
    window.offsets = []
    el.addEventListener('scroll', () => window.offsets.push(el[axis]))
  }, axis)
  const checks = directory.locator('a[href$="tab=checks"]')
  if (mobile) await checks.tap()
  else await checks.click()
  await page.locator('.checks .check-scroll').waitFor()
  await settle()
  assert.ok(await visible())
  assert.equal(await offset(), position)
  assert.deepEqual(await page.evaluate(() => window.offsets), [], '不得短暂滚向上一个选项')
  await page.goBack()
  await page.locator('.menu-settings-footer').waitFor()
  await settle()
  assert.ok(await visible(), '浏览器返回应确保当前选项可见')
  await input.fill('配置检查')
  await input.press('Enter')
  await page.locator('.checks .check-scroll').waitFor()
  await settle()
  assert.equal(await input.inputValue(), '')
  assert.ok(await visible(), '从搜索结果进入后应定位到新选项')
  await page.goto(base + '#/settings?tab=runtime')
  await page.locator('.runtime .list .check').first().waitFor()
  assert.ok(await visible(), '从深链接打开时应可看到当前选项')
  if (mobile) {
    const list = page.locator('.runtime .list')
    const previous = await list.evaluate(el => {
      el.scrollLeft = el.scrollWidth
      return el.scrollLeft
    })
    assert.ok(previous > 100)
    await page.setViewportSize({ ...viewport, height: viewport.height - 80 })
    await settle()
    assert.equal(await list.evaluate(el => el.scrollLeft), previous, '仅改变视口高度时保留组件列表位置')
  }
  await page.close()
  console.log(viewport.width + '×' + viewport.height + ' 设置目录刷新、选择、搜索、返回与定位通过')
}

async function inspect(viewport) {
  const page = await openPage(viewport)
  async function panel(name, selector, scroller) {
    await page.locator('.settings-sections').getByRole('link', { name, exact: true }).click()
    const root = page.locator('.settings-body ' + selector)
    if (scroller) await root.locator(scroller).waitFor()
    const size = await root.evaluate(element => {
      const nav = document.querySelector('.settings-sections').getBoundingClientRect()
      const rect = element.getBoundingClientRect()
      const overflow = ['.settings-page', '.settings-body'].some(css => {
        const node = document.querySelector(css)
        return node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1
      })
      return { top: rect.top - nav.top, bottom: rect.bottom - nav.bottom, gap: innerHeight - nav.bottom, overflow }
    })
    assert.ok(Math.abs(size.top) <= 1 && Math.abs(size.bottom) <= 1 && size.gap >= 0 && size.gap <= 24 && !size.overflow,
      viewport.width + ' ' + name + ' ' + JSON.stringify(size))
    if (scroller) assert.ok(await root.locator(scroller).evaluate(node => {
      node.scrollTop = node.scrollHeight
      return node.scrollTop > 0 && ['auto', 'scroll'].includes(getComputedStyle(node).overflowY)
    }), name + ' 应在列表内滚动')
  }

  await page.goto(base + '#/settings?tab=menu')
  await page.locator('html[data-shape="electric-v1"] .menu-settings-footer').waitFor()
  await panel('菜单', '.menu-settings')
  await panel('配置检查', '.checks', '.check-scroll')
  const checks = page.locator('.check-scroll')
  const before = await checks.boundingBox()
  const gap = await checks.evaluate(node =>
    document.querySelector('.settings-sections').getBoundingClientRect().bottom - node.getBoundingClientRect().bottom)
  assert.ok(gap >= 0 && gap <= 48, '检查列表下方仅预留说明栏高度')
  assert.ok(await checks.locator('tbody tr').count() >= 196)
  await page.getByLabel('搜索检查结果').fill('in1.p')
  assert.equal(await checks.locator('tbody tr').count(), 1)
  assert.deepEqual(await checks.boundingBox(), before, '筛选后检查表应保持原高度')
  await panel('实时测点', '.observing', '.point-choices')
  await panel('接入调试', '.commission:not(.checks, .inventory)')
  await panel('站点档案', '.inventory')
  await page.getByRole('button', { name: /变量列表/ }).click()
  const table = page.locator('.inventory .scroll')
  assert.equal(await table.locator('tbody tr').count(), 196)
  assert.ok(await table.evaluate(node => node.scrollHeight > node.clientHeight &&
    Math.abs(node.getBoundingClientRect().bottom - document.querySelector('.settings-sections').getBoundingClientRect().bottom) <= 2))
  await panel('采集模型与点表', '.point-config', '.sheet')
  await panel('现场采集', '.edge', '.record-list')
  await panel('项目运行状态', '.runtime', '.list')
  await panel('API 调用', '.api-workspace', '.ac-list')
  await page.close()
  console.log(viewport.width + '×' + viewport.height + ' 电气 V1 设置面板对齐与滚动通过')
}

try {
  await directoryScroll({ width: 1893, height: 910 })
  await directoryScroll({ width: 390, height: 844 })
  await inspect({ width: 1893, height: 910 })
  await inspect({ width: 2560, height: 1440 })
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  await server.close()
}
