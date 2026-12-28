// Use actual compiled CSS for both a conditionally mounted dialog and a persistent dialog.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
const dist = process.env.HUINENG_TEST_DIST || 'projects/enterprise-demo/build'
const browser = await chromium.launch({ channel: process.env.HUINENG_TEST_BROWSER_CHANNEL || 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1893, height: 910 }, reducedMotion: 'no-preference', serviceWorkers: 'block' })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.hostname !== 'dialogs.test') return route.abort()
    const path = url.pathname
    if (!path.startsWith('/api/')) return route.fulfill({ path: join(dist, path === '/' ? 'index.html' : path) })
    if (path === '/api/session') return route.fulfill({ json: { mode: 'authenticated', user: {
      id: 'qa', name: 'qa', administrator: true, permissions: ['monitor.view', 'devices.view', 'alarms.view'], siteScope: 'all',
    } } })
    return route.fulfill({ json: { timestamp: Date.now(), scenario: 'normal', events: [], points: [
      { id: 'in1.p', device: '进线', name: '有功功率', unit: 'kW', time: Date.now(), value: 70, quality: 'good' },
    ] } })
  })
  await page.addInitScript(() => {
    window.transitions = []
    document.addEventListener('transitionrun', e => {
      if (e.target.matches('dialog')) window.transitions.push([e.target.open, e.propertyName, e.pseudoElement])
    })
  })
  await page.goto('https://dialogs.test/#/settings?tab=checks')
  const details = page.locator('.check-scroll').getByRole('button', { name: '详情' }).first()
  const inbox = page.locator('.inbox-trigger')
  for (const [trigger, selector] of [[details, 'dialog.ops-dialog'], [inbox, 'dialog.message-inbox']]) {
    await page.evaluate(() => { window.transitions = [] })
    await trigger.click()
    const dialog = page.locator(selector)
    await dialog.waitFor()
    await dialog.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)))
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    const events = await page.evaluate(() => window.transitions)
    for (const open of [true, false]) {
      const phase = events.filter(([opening]) => opening === open)
      for (const key of ['translate', 'opacity', 'scale']) {
        assert.ok(phase.some(([, prop, pseudo]) => key === prop && !pseudo), selector + JSON.stringify(events))
      }
      assert.ok(phase.some(([, prop, pseudo]) => prop === 'opacity' && pseudo === '::backdrop'), JSON.stringify(events))
    }
    assert.ok(await trigger.evaluate(el => document.activeElement === el))
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('html[data-motion="reduce"]').waitFor()
  await details.click()
  assert.equal(await page.locator('.ops-dialog').evaluate(el => el.getAnimations().length), 0)
  await page.keyboard.press('Escape')
  await page.locator('.ops-dialog').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  console.log('Passed modal and backdrop entry/exit, focus restoration and reduced motion.')
} finally {
  await browser.close()
}
