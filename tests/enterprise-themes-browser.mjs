// Isolate asset requests and sample responses. Test from a built project, without running a gateway.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const dist = process.env.HUINENG_TEST_DIST || 'projects/enterprise-demo/build'
const browser = await chromium.launch({ channel: process.env.HUINENG_TEST_BROWSER_CHANNEL || 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1893, height: 910 }, reducedMotion: 'no-preference' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(6500)
  const step = 900000, timestamp = Math.floor(Date.now() / step) * step
  const sites = ['distribution', 'solar', 'storage'].map((profile, i) => ({
    id: profile, name: profile, profile, status: 'online', source: 'simulation',
    updatedAt: timestamp, powerKw: 71.2 + i, onlineDevices: 2, totalDevices: 2, alarms: [],
    today: { coverage: 1 }, yesterday: { coverage: 1 },
    trend: [11, 12, null, 15, 17].map((powerKw, n) => ({ time: timestamp - (4 - n) * step, powerKw })),
  }))
  await page.route('**/*', route => {
    const { hostname, pathname } = new URL(route.request().url())
    if (hostname !== 'themes.test') return route.abort()
    if (!pathname.startsWith('/api/')) return route.fulfill({ path: join(dist, pathname === '/' ? 'index.html' : decodeURIComponent(pathname)) })
    if (pathname === '/api/session') return route.fulfill({ json: { mode: 'demo', user: null, canSetup: false } })
    if (pathname === '/api/enterprise-operations') return route.fulfill({ json: { timestamp, sites } })
    return route.fulfill({ json: { points: [], events: [], timestamp } })
  })
  await page.goto('http://themes.test/#/project-hub')
  const first = page.locator('.enterprise-metrics > button').first()
  await first.click()
  const apply = preference => page.evaluate(value => window.huinengAppearance.write(value), preference)
  const reading = first.locator('strong')
  const refresh = async () => {
    await Promise.all([
      page.waitForResponse('**/api/enterprise-operations'),
      page.locator('.enterprise-heading button').first().click(),
    ])
    await page.locator('.enterprise-heading button:not(:disabled)').first().waitFor()
  }
  for (const shape of ['electric-v2', 'clarity']) {
    await apply({ shape, motion: 'system' })
    await first.locator('.metric-value').waitFor()
    // A missing interval must split the trace. The other styles have no small charts.
    assert.equal(await first.locator('.station-sparkline g').count(), shape === 'clarity' ? 2 : 0)
    const boxes = await page.locator('.enterprise-trends').evaluate(el =>
      ['.enterprise-metrics', '.power-curves', '.online-metric', '.patrol-column'].map(s => {
        const { x, y } = el.querySelector(s).getBoundingClientRect()
        return { x, y }
      }))
    assert.equal(boxes[0].y === boxes[1].y, shape === 'clarity')
    assert.equal(boxes[0].x === boxes[1].x, shape === 'electric-v2')
    assert.ok(boxes[2].y < boxes[3].y)
    sites[0].powerKw = 71.3
    await refresh()
    await reading.getByRole('img', { name: '71.3' }).waitFor()
    assert.equal(await reading.locator('[data-old="2"]').count(), 1)
    sites[0].status = 'offline'
    sites[0].powerKw = null
    await refresh()
    await reading.getByText('—', { exact: true }).waitFor()
    assert.equal(await first.locator('.station-sparkline, [data-old]').count(), 0)
    await apply({ motion: 'reduce' })
    sites[0].status = 'online'
    sites[0].powerKw = 71.2
    await refresh()
    assert.equal(await reading.textContent(), '71.2kW')
    assert.equal(await page.locator('.metric-slot').count(), 0)
    await page.locator('.enterprise-metrics > button').last().click()
    await page.locator('.scene-viewport img[src$="battery-park.webp"]').waitFor()
    await first.click()
    for (const width of [1366, 390, 1893]) {
      await page.setViewportSize({ width, height: 910 })
      assert.equal(await page.locator('.enterprise-overview').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    }
  }
  await apply({ shape: 'electric-v1', motion: 'system' })
  assert.equal(await page.locator('.station-sparkline, .metric-slot').count(), 0)
  assert.deepEqual(errors, [])
  console.log('PASS enterprise themes: layout, gap preservation, digits, offline state, reduced motion and V1 fallback')
} finally { await browser.close() }
