// Run with node tests/monitor-panels-browser.mjs. All API responses are local fixtures.
import assert from 'node:assert/strict'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false, root: 'projects/enterprise-demo', publicDir: '../../public', plugins: [vue()],
  cacheDir: '../../node_modules/.vite-monitor-panels', optimizeDeps: { entries: ['index.html'] },
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, fs: { allow: [process.cwd()] } },
})
let browser
try {
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  browser = await chromium.launch({ channel: process.env.HUINENG_TEST_BROWSER_CHANNEL || 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1893, height: 910 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const timestamp = Date.now()
  const points = Array.from({ length: 40 }, (_, index) => {
    const code = index ? 'out' + index : 'in1'
    const device = index ? index + '号出线' : '1号进线'
    return [['p', '有功功率', 'kW'], ['i', '电流', 'A'], ['s', '开关状态', '']].map(([id, name, unit]) => ({
      id: code + '.' + id, device, name, unit, value: 1, time: timestamp, quality: 'good',
    }))
  }).flat()
  const delivery = { mode: 'simulation', connected: true, sentAt: timestamp, gatewayId: 'demo-gateway' }
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/api/session') return route.fulfill({ json: { mode: 'demo', user: null } })
    if (url.pathname === '/api/telemetry') return route.fulfill({ json: { timestamp, points, delivery, scenario: 'normal' } })
    if (url.pathname === '/api/history') {
      const point = url.searchParams.get('point')
      return route.fulfill({ json: {
        point, unit: points.find(p => p.id === point)?.unit, source: 'simulation',
        samples: [{ time: timestamp - 60000, value: 2 }, { time: timestamp, value: 1 }], stepMs: 300000,
      } })
    }
    return route.fulfill({ json: { events: [] } })
  })


  const go = async (route, selector) => {
    await page.goto(origin + '/#/' + route)
    await page.locator(selector).first().waitFor()
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'electric-v1')
  }
  const aligned = async (left, right, bottomOnly = false) => {
    const a = await page.locator(left).boundingBox()
    const b = await page.locator(right).boundingBox()
    assert.ok(a && b && a.height > 0 && b.height > 0, left + ' / ' + right)
    const message = left + ' / ' + right + ' ' + JSON.stringify({ a, b })
    assert.ok(a.x + a.width <= b.x && Math.abs((a.y + a.height) - (b.y + b.height)) <= 1, message)
    if (!bottomOnly) assert.ok(Math.abs(a.y - b.y) <= 1, message)
    assert.ok(a.y + a.height <= page.viewportSize().height, message)
  }
  const scrollList = async selector => {
    const moved = await page.locator(selector).evaluate(el => {
      el.scrollTop = el.scrollHeight
      const distance = el.scrollTop
      el.scrollTop = 0
      return distance
    })
    assert.ok(moved > 0, selector + ' should scroll independently')
    assert.equal(await page.locator('main').evaluate(el => el.scrollHeight - el.clientHeight), 0, selector)
  }
  for (const viewport of [{ width: 1893, height: 910 }, { width: 2560, height: 1440 }]) {
    await page.setViewportSize(viewport)
    await go('devices', '.device-workspace .probe')
    await scrollList('.device-table-scroll')
    await page.locator('.device-search input').fill('1号进线')
    await page.locator('.device-table tbody tr').nth(1).waitFor({ state: 'hidden' })
    assert.equal(await page.locator('.device-table tbody tr').count(), 1)
    await aligned('.device-list', '.probe')

    await go('points', '.points-layout .probe')
    await aligned('.device-tree', '.points-main')
    await aligned('.points-main', '.probe')

    await go('compare', '.compare-grid .review-data')
    await scrollList('.picker-list')
    await page.locator('.picker-search input').fill('1号进线')
    await page.locator('.picker-point').nth(1).waitFor({ state: 'hidden' })
    await aligned('.picker-panel', '.trend-review')

    await go('device-groups', '.dg-table tbody tr')
    await scrollList('.dg-table-scroll')
    await page.locator('.dg-table .dg-online').first().click()
    await page.locator('.dg-inspector').waitFor()
    await aligned('.dg-list', '.dg-inspector')
    await page.locator('.dg-search input').fill('1号进线')
    await page.locator('.dg-table tbody tr').nth(1).waitFor({ state: 'hidden' })
    await aligned('.dg-nav', '.dg-list', true)

    await go('sites', '.inventory-device-table')
    await scrollList('.inventory-device-list .inventory-table-scroll')
    await page.locator('.inventory-device-table button').first().click()
    await page.locator('.inventory-detail').waitFor()
    await aligned('.inventory-directory', '.inventory-device-list', true)

    await go('product-models', '.inventory-model-detail')
    await aligned('.inventory-directory', '.inventory-model-detail')
    await page.locator('.inventory-model-detail').evaluate(el => { el.scrollTop = el.scrollHeight })
    await page.locator('.inventory-model-choice').nth(1).click()
    await page.locator('.inventory-model-choice[aria-pressed="true"]:nth-child(2)').waitFor()
    assert.equal(await page.locator('.inventory-model-detail').evaluate(el => el.scrollTop), 0)

    await go('device-topology', '.topology-electrical')
    await aligned('.topology-directory', '.topology-electrical', true)
    await go('station-monitoring', '.se-events')
    await aligned('.se-events', '.se-device', true)
    await go('station-monitoring?mode=replay', '.station-monitor-grid')
    await aligned('.station-monitor-grid > :first-child', '.station-monitor-grid > :last-child')
  }
  await page.setViewportSize({ width: 390, height: 844 })
  for (const [route, left, right] of [
    ['compare', '.picker-panel', '.trend-review'],
    ['device-groups', '.dg-nav', '.dg-content'],
    ['sites', '.inventory-directory', '.inventory-content'],
    ['product-models', '.inventory-directory', '.inventory-content'],
    ['device-topology', '.topology-directory', '.topology-content'],
    ['station-monitoring', '.se-directory', '.se-device'],
  ]) {
    await go(route, right)
    const a = await page.locator(left).boundingBox()
    const b = await page.locator(right).boundingBox()
    assert.ok(a && b && a.y + a.height <= b.y && b.height > 0, route)
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth + 1), route)
  }
  assert.deepEqual(errors, [])
  console.log('Passed monitoring panel alignment, independent scrolling, filters and narrow layouts.')
} finally {
  await browser?.close()
  await server.close()
}
