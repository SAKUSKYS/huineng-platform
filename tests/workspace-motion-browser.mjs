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
    window.departures = []
    window.gaps = []
    window.travel = []
    const animate = Element.prototype.animate
    Element.prototype.animate = function (frames, options) {
      const result = animate.call(this, frames, options)
      if (result.id === 'component-out') window.departures.push(result.id)
      if (['settings-body','component-in','route-row'].includes(result.id))
        window.moves.push({ id:result.id, frames, duration: options.duration, delay: options.delay,
          target:this.className, visible:!!this.getClientRects().length, inDirectory:!!this.closest('.settings-sections') })
      return result
    }
    document.addEventListener('animationstart', e => {
      if (e.animationName === 'panel-out') window.departures.push(e.pseudoElement)
      if (e.animationName !== 'section-out') return
      const style = getComputedStyle(document.documentElement, e.pseudoElement)
      window.fades.push({ clip: style.clipPath, mask: style.maskImage })
    })
    function inspect() {
      const body = document.querySelector('.settings-body')
      if (body && window.watching && !body.innerText.trim() && !document.documentElement.dataset.sectionTransition) {
        window.gaps.push(location.hash)
      }
      const panel = body?.querySelector('.observing .preference-grid > section')
      if (window.watching && panel && panel.offsetWidth && Number(getComputedStyle(panel).opacity) > .55) {
        window.travel.push(panel.offsetWidth - panel.getBoundingClientRect().width)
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
  const clear = () => page.evaluate(() => {
    window.fades = []; window.moves = []; window.departures = []; window.travel = []; window.watching = true
  })
  const idle = () => page.waitForFunction(() => !document.documentElement.dataset.sectionTransition &&
    !document.getAnimations().some(a => ['settings-body','component-in','route-row'].includes(a.id)))
  async function verify(title, sign = 1, captured = true) {
    await page.locator('.observing h2').filter({ hasText: title }).waitFor()
    await idle()
    const { fades, moves, gaps, departures } = await page.evaluate(() => ({
      fades: window.fades, moves: window.moves, gaps: window.gaps, departures: window.departures }))
    assert.deepEqual(gaps, [])
    assert.equal(fades.length, captured ? 1 : 0, title)
    if (captured) {
      assert.ok(parseFloat(fades[0].clip.split(' ').at(-1)) >= rect.x + rect.width, fades[0].clip)
      assert.equal(fades[0].mask, 'none')
      assert.ok(departures.some(name => name.includes('hn-leave-')), JSON.stringify(departures))
    } else assert.ok(departures.includes('component-out'))
    const panels = moves.filter(m => m.id === 'settings-body')
    assert.equal(panels.length, 1)
    assert.match(panels[0].target, /observing/)
    const groups = moves.filter(m => m.id === 'component-in')
    assert.ok(groups.length >= 2 && groups[0].delay < groups[1].delay)
    assert.ok(moves.every(m => m.visible && !m.inDirectory && m.duration + m.delay <= 700))
    assert.ok(groups.every(m => parseFloat(m.frames[0].translate) * sign >= 3))
    assert.ok(groups.every(m => m.frames.at(-1).translate === '0% 0'))
    const rows = moves.filter(m => m.id === 'route-row')
    assert.ok(rows.length >= 3 && rows.at(-1).delay - rows[0].delay >= 50)
    const travel = await page.evaluate(() => window.travel)
    assert.ok(Math.max(...travel) > 15, '可见时仍有明显位移，避免只有淡入')
    assert.ok(Math.abs(travel.at(-1)) < 1, '结束后恢复实际宽度')
    assert.ok(await page.evaluate(() => !document.querySelector('[style*="view-transition-name"]')))
    assert.deepEqual(await directory.boundingBox(), rect)
  }
  await clear()
  await click('monitoring')
  await verify('实时测点')
  await clear()
  await click('distribution')
  await verify('配电监测')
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
  assert.deepEqual(await page.evaluate(() => window.departures), [])
  assert.deepEqual(errors, [])
  console.log('Passed electric workspace transitions, cold/warm settings, history, interruption, fallback and reduced motion.')
} finally {
  await browser.close()
}
