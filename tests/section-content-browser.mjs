// Run after build:enterprise, or set HUINENG_TEST_DIST to an isolated enterprise build.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const dist = process.env.HUINENG_TEST_DIST || 'projects/enterprise-demo/build'
const now = Date.now()
const browser = await chromium.launch({ channel: process.env.HUINENG_TEST_BROWSER_CHANNEL || 'msedge' })
try {
  const errors = []
  let latency = 120
  const page = await browser.newPage({ viewport: { width: 1366, height: 840 }, reducedMotion: 'no-preference', serviceWorkers: 'block' })
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.hostname !== 'sections.test') return route.abort()
    const path = url.pathname
    if (!path.startsWith('/api/')) {
      return route.fulfill({ path: join(dist, path === '/' ? 'index.html' : decodeURIComponent(path)) }).catch(() => route.abort())
    }
    const send = json => route.fulfill({ json })
    if (path === '/api/session') return send({ mode: 'authenticated', user: {
      id: 'qa', name: 'qa', permissions: ['monitor.view', 'analysis.view'], siteScope: ['@current-station'],
    } })
    if (path === '/api/telemetry') return send({ timestamp: now, scenario: 'normal', points: [
      { id: 'in1.p', device: '进线', name: '有功功率', unit: 'kW', time: now, value: 75, quality: 'good' },
    ] })
    if (path === '/api/history-statistics') {
      await new Promise(resolve => setTimeout(resolve, 210))
      return route.fulfill({ status: 404, json: {} })
    }
    if (path === '/api/history' || path.startsWith('/api/analysis/')) await new Promise(resolve => setTimeout(resolve, latency))
    if (path === '/api/history') {
      const stepMs = url.searchParams.get('resolution') === '5m' ? 300000 : 240000
      const count = 86400000 / stepMs
      return send({ stepMs, unit: 'kW', point: url.searchParams.get('point'), source: 'simulation',
        samples: Array.from({ length: count + 1 }, (_, i) => ({ time: now - (count - i) * stepMs, value: 60 + i % 30 })) })
    }
    if (path.startsWith('/api/analysis/')) return send({ siteId: '@current-station', revision: 0, value: null })
    return send({ events: [] })
  })
  await page.addInitScript(() => {
    const animate = Element.prototype.animate
    window.moves = []
    window.parts = []
    Element.prototype.animate = function (frames, options) {
      const result = animate.call(this, frames, options)
      if (result.id === 'section-body') window.moves.push(this)
      if (result.id === 'component-in') window.parts.push(this)
      return result
    }
    window.fades = []
    document.addEventListener('animationstart', e => {
      if (e.animationName !== 'section-out') return
      const root = document.documentElement
      const bottom = document.querySelector('.bill-nav')?.getBoundingClientRect().bottom
      window.fades.push({ bottom, clip: getComputedStyle(root, e.pseudoElement).clipPath })
    })
  })
  await page.goto('https://sections.test/#/tariffs')
  await page.locator('.tariff-overview').waitFor()
  const tabs = page.locator('.bill-nav button')
  const settled = () => page.waitForFunction(() => !document.documentElement.hasAttribute('data-section-transition'))
  async function select(index, selector, snapshot = true) {
    await page.evaluate(() => { window.moves = []; window.fades = [] })
    await tabs.nth(index).click()
    await page.locator(selector).waitFor()
    await page.waitForFunction(key => window.moves.includes(document.querySelector(key)), selector)
    await settled()
    const { fades, count, wrong } = await page.evaluate(key => ({
      fades: window.fades, count: window.moves.filter(el => el.matches(key)).length,
      wrong: window.moves.some(el => el.matches('.energy-toolbar, nav, header, [role=status]')),
    }), selector)
    assert.equal(count, 1, selector)
    assert.equal(wrong, false)
    assert.equal(fades.length, snapshot ? 1 : 0, selector)
    if (snapshot) assert.ok(fades[0].clip.startsWith('inset(' + Math.round(fades[0].bottom) + 'px'), JSON.stringify(fades))
  }
  await select(1, '.exchange')
  await select(2, '.tariff-shift')
  await select(3, '.bill')
  await select(4, '.year')
  await page.setViewportSize({ width: 390, height: 844 })
  await select(0, '.tariff-overview')
  await tabs.evaluateAll(items => { for (const index of [1, 2, 4, 1]) items[index].click() })
  await page.locator('.exchange').waitFor()
  await settled()
  assert.equal(await tabs.nth(1).getAttribute('aria-current'), 'page')
  await page.evaluate(() => { document.startViewTransition = undefined })
  latency = 560
  await select(2, '.tariff-shift', false)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForFunction(() => document.documentElement.dataset.motion === 'reduce')
  await page.evaluate(() => { window.moves = [] })
  await tabs.nth(1).click()
  await page.locator('.exchange').waitFor()
  assert.equal(await page.evaluate(() => window.moves.length), 0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 1893, height: 910 })
  await page.evaluate(() => { location.hash = '#/history' })
  const directory = page.locator('.trend-directory')
  await directory.waitFor()
  await page.locator('.workbench').evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)))
  const before = await directory.boundingBox()
  await page.evaluate(() => { window.moves = []; location.hash = '#/history?view=statistics' })
  await page.waitForFunction(() => window.moves.includes(document.querySelector('.history-stats')))
  assert.deepEqual(await directory.boundingBox(), before)
  assert.equal(await page.evaluate(() => window.moves.some(el => el.matches('.trend-workspace, .trend-directory'))), false)
  await page.evaluate(() => { window.moves = []; window.parts = []; location.hash = '#/history' })
  await page.waitForFunction(() => window.moves.includes(document.querySelector('.trend-review')))
  assert.deepEqual(await directory.boundingBox(), before)
  assert.equal(await page.evaluate(() => window.moves.length), 1)
  assert.ok(await page.evaluate(() => window.parts.some(el => el.matches('.review-stats'))))
  assert.equal(await page.evaluate(() => window.parts.some(el => el.matches('.trend-plot, .trend-directory'))), false)
  assert.deepEqual(errors, [])
  console.log('Passed clipped section fades, delayed content, interruptions, fallback and reduced motion.')
} finally {
  await browser.close()
}
