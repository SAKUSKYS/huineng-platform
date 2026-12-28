// Exercise the production async loader. Only isolated test responses are served.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const dist = process.env.HUINENG_TEST_DIST || 'projects/enterprise-demo/build'
const browser = await chromium.launch({ channel: process.env.HUINENG_TEST_BROWSER_CHANNEL || 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1893, height: 910 }, reducedMotion: 'no-preference', serviceWorkers: 'block' })
  const errors = []
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.hostname !== 'workspace.test') return route.abort()
    const path = url.pathname
    if (!path.startsWith('/api/')) {
      if (path.includes('SettingsMonitoring')) await new Promise(resolve => setTimeout(resolve, 110))
      return route.fulfill({ path: join(dist, path === '/' ? 'index.html' : decodeURIComponent(path)) })
    }
    if (path === '/api/session') return route.fulfill({ json: { mode: 'authenticated', user: {
      id: 'qa', name: 'qa', administrator: true, permissions: ['monitor.view', 'devices.view', 'analysis.view'], siteScope: 'all',
    } } })
    return route.fulfill({ json: { timestamp: Date.now(), scenario: 'normal', points: [], events: [] } })
  })
  await page.addInitScript(() => {
    window.fades = []
    window.moves = []
    window.gaps = []
    const animate = Element.prototype.animate
    Element.prototype.animate = function (frames, options) {
      const result = animate.call(this, frames, options)
      if (result.id === 'settings-body') window.moves.push({ frames, duration: options.duration })
      return result
    }
    document.addEventListener('animationstart', e => {
      if (e.animationName !== 'section-out') return
      const style = getComputedStyle(document.documentElement, e.pseudoElement)
      window.fades.push({ clip: style.clipPath, mask: style.maskImage, direction: style.animationDirection })
    })
    function inspect() {
      const body = document.querySelector('.settings-body')
      if (body && window.watching && !body.innerText.trim() && !document.documentElement.dataset.sectionTransition) {
        window.gaps.push(location.hash)
      }
      requestAnimationFrame(inspect)
    }
    requestAnimationFrame(inspect)
  })
  await page.goto('https://workspace.test/#/settings?tab=menu')
  await page.locator('html[data-shape="electric-v1"] .menu-settings').waitFor()
  const directory = page.locator('.settings-sections')
  const rect = await directory.boundingBox()
  const click = id => directory.locator('a[href$="tab=' + id + '"]').click()
  const clear = () => page.evaluate(() => { window.fades = []; window.moves = []; window.watching = true })
  const idle = () => page.waitForFunction(() => !document.documentElement.dataset.sectionTransition &&
    !document.getAnimations().some(a => a.id === 'settings-body'))
  async function verify(title, direction, captured = true) {
    await page.locator('.observing h2').filter({ hasText: title }).waitFor()
    await idle()
    const { fades, moves, gaps } = await page.evaluate(() => ({ fades: window.fades, moves: window.moves, gaps: window.gaps }))
    assert.deepEqual(gaps, [])
    assert.equal(fades.length, captured ? 1 : 0, title)
    if (captured) {
      assert.ok(parseFloat(fades[0].clip.split(' ').at(-1)) >= rect.x + rect.width, fades[0].clip)
      assert.match(fades[0].mask, /linear-gradient/)
      assert.equal(fades[0].direction, direction < 0 ? 'reverse' : 'normal')
      assert.ok(await page.evaluate(() => !document.documentElement.hasAttribute('data-section-back')))
    }
    assert.equal(moves.length, 1)
    assert.ok(moves[0].duration >= 200 && moves[0].duration <= 360)
    assert.equal(Math.sign(parseFloat(moves[0].frames[0].translate.split(' ')[1])), direction)
    assert.deepEqual(await directory.boundingBox(), rect)
  }
  await clear()
  await click('monitoring')
  await verify('实时测点', 1)
  await clear()
  await click('distribution')
  await verify('配电监测', 1)
  await clear()
  await page.goBack()
  await verify('实时测点', -1)
  await clear()
  await page.evaluate(() => {
    for (const key of ['patrol', 'menu', 'distribution']) document.querySelector('.settings-sections a[href$="tab=' + key + '"]').click()
  })
  await page.locator('.observing h2').filter({ hasText: '配电监测' }).waitFor()
  await idle()
  await clear()
  await page.evaluate(() => { location.hash = '#/devices' })
  await page.locator('.platform-content h1').filter({ hasText: '设备台账' }).waitFor()
  await idle()
  assert.equal(await page.evaluate(() => window.fades.length), 1)
  await page.goBack()
  await page.locator('.observing').waitFor()
  await idle()
  await page.evaluate(() => { location.hash = '#/storage' })
  const storage = page.locator('.ess .microgrid-workspace-tabs')
  await storage.waitFor()
  await idle()
  await clear()
  await storage.getByRole('button', { name: '日内计划与试算' }).click()
  await storage.locator('button[aria-pressed=true]').filter({ hasText: '日内计划与试算' }).waitFor()
  await idle()
  const boundary = await storage.evaluate(el => Math.round(el.getBoundingClientRect().bottom))
  const clips = await page.evaluate(() => window.fades.map(f => f.clip))
  assert.equal(clips.length, 1)
  assert.ok(clips[0].startsWith('inset(' + boundary + 'px'))
  await clear()
  await page.evaluate(() => { location.hash += '&hours=168' })
  await page.waitForTimeout(350)
  assert.deepEqual(await page.evaluate(() => window.fades), [])
  await page.evaluate(() => { location.hash = '#/settings?tab=distribution' })
  await page.locator('.observing').waitFor()
  await idle()
  await page.evaluate(() => { document.startViewTransition = undefined })
  await clear()
  await click('monitoring')
  await verify('实时测点', -1, false)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('html[data-motion="reduce"]').waitFor()
  await clear()
  await click('distribution')
  await page.locator('.observing h2').filter({ hasText: '配电监测' }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.moves), [])
  assert.deepEqual(errors, [])
  console.log('Passed electric workspace transitions, cold/warm settings, history, interruption, fallback and reduced motion.')
} finally {
  await browser.close()
}
