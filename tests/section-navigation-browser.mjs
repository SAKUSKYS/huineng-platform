// Run with node tests/section-navigation-browser.mjs
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'

const server = await createServer({
  configFile: false, root: 'projects/enterprise-demo', publicDir: '../../public', plugins: [vue()],
  cacheDir: '../../node_modules/.vite-section-navigation', optimizeDeps: { entries: ['index.html'] },
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, fs: { allow: [process.cwd()] } },
})
let browser
try {
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  browser = await chromium.launch({ channel: process.env.HUINENG_TEST_BROWSER_CHANNEL || 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1804, height: 870 }, reducedMotion: 'no-preference' })
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const timestamp = Date.now()
  const points = ['in1.p', 'out2.p'].map((id, index) => ({
    id, device: ['1号进线', '照明回路'][index], name: '有功功率', unit: 'kW', value: 12, time: timestamp, quality: 'good',
  }))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/api/session') return route.fulfill({ json: { mode: 'demo', user: null } })
    if (url.pathname === '/api/telemetry') return route.fulfill({ json: { timestamp, points, scenario: 'normal' } })
    if (url.pathname === '/api/alarms') return route.fulfill({ json: { source: 'simulation', events: [] } })
    if (url.pathname === '/api/history') return route.fulfill({ json: {
      point: url.searchParams.get('point'), unit: 'kW', source: 'simulation', samples: [], stepMs: 300000,
    } })
    return route.fulfill({ json: {} })
  })
  await page.addInitScript(() => {
    const animate = Element.prototype.animate
    window.sections = []
    Element.prototype.animate = function (frames, options) {
      const result = animate.call(this, frames, options)
      if (result.id.startsWith('section-')) window.sections.push(result)
      return result
    }
  })

  const tabs = page.locator('.business-page > .section-tabs')
  const active = tabs.locator('[aria-current="page"]')
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const layout = () => tabs.evaluate(nav => {
    const bounds = [nav, ...nav.children].map(el => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return [x, y, width, height].map(Math.round)
    })
    const page = nav.parentElement
    return { bounds, overflow: Math.max(nav.scrollWidth - nav.clientWidth, page.scrollWidth - page.clientWidth) }
  })
  const click = async label => {
    await tabs.getByText(label, { exact: true }).click()
    await page.waitForFunction(label => document.querySelector('.section-tabs [aria-current="page"]')?.textContent === label, label)
    await frames()
  }
  await page.goto(origin + '/#/energy?view=diagnosis&point=out2.p')
  await active.waitFor()
  await page.evaluate(() => document.fonts.ready)
  await frames()
  assert.equal(await page.evaluate(() => window.sections.length), 0)
  await page.evaluate(() => {
    window.missing = 0
    function sample() {
      if (!document.querySelector('.section-tabs [aria-current="page"]')) window.missing++
      window.sampling = requestAnimationFrame(sample)
    }
    sample()
  })
  const start = await layout()
  for (const label of ['能效对标', '回路用能', '能流分析', '夜间排查', '班组能耗', '偏差分析', '节能管理', '用能诊断']) {
    await click(label)
    assert.deepEqual(await layout(), start, label)
  }
  assert.equal(await page.evaluate(() => { cancelAnimationFrame(window.sampling); return window.missing }), 0)
  const indicators = () => page.evaluate(() => window.sections.filter(a => a.id === 'section-indicator').length)
  assert.equal(await indicators(), 8)
  assert.ok(await page.evaluate(() => window.sections.some(a => a.id === 'section-body')))
  await page.goBack()
  await page.waitForFunction(() => document.querySelector('.section-tabs [aria-current]')?.textContent === '节能管理')
  await frames()
  assert.equal(await indicators(), 9)
  await page.evaluate(() => { location.hash += '&point=out2.p' })
  await frames()
  assert.equal(await indicators(), 9, '同页筛选不重播')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForFunction(() => document.documentElement.dataset.motion === 'reduce')
  await click('能效对标')
  assert.equal(await indicators(), 9)
  assert.ok(await page.evaluate(() => window.sections.every(a => !['running', 'paused'].includes(a.playState))))
  const groups = [
    ['energy', 'benchmark-view-tabs'], ['load-analysis', 'load-view-tabs'], ['reports', 'report-view-tabs'],
    ['tariffs', 'bill-nav'], ['alarms', 'alarm-analysis-tabs'], ['workorders', 'work-tabs'], ['automation', 'automation-tabs'],
  ]
  for (const width of [1804, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 850 })
    for (const [route, selector] of groups) {
      await page.evaluate(route => { location.hash = '#/' + route }, route)
      await page.locator('.' + selector + ' [aria-current="page"]').waitFor()
      await frames()
      const base = await layout()
      assert.ok(base.overflow <= 1, [width, route, base.overflow].join(' '))
      const labels = await tabs.locator('a:not([href*="/settings"]), button').allTextContents()
      for (const label of labels) {
        if (label === await active.textContent()) continue
        await click(label)
        const next = await layout()
        assert.deepEqual(next.bounds, base.bounds, [width, route, label].join(' '))
        assert.ok(next.overflow <= 1, [width, route, label, next.overflow].join(' '))
      }
    }
  }
  assert.deepEqual(errors, [])
  console.log('Passed section geometry, cold tab switches, interrupted transitions, history and reduced motion.')
} finally {
  await browser?.close()
  await server.close()
}
