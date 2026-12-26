// node tests/async-page-browser.mjs <temporary vite build directory>
// Each case has a fresh browser context. No service, customer account or live data is used.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { snapshot } from './enterprise-analysis.mjs'

const web = resolve(process.argv[2] || 'projects/enterprise-demo/build')
assert.ok(existsSync(join(web, 'index.html')), 'Supply a built enterprise web directory')
const browser = await chromium.launch({ channel: process.env.HUINENG_TEST_BROWSER_CHANNEL || 'msedge' })
const origin = 'https://async-page.test'
const errors = []

async function run(test) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(5500)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', entry => {
    if (entry.type() === 'error' && /^(?:TypeError|ReferenceError|RangeError|SyntaxError):/.test(entry.text())) {
      errors.push(entry.text())
    }
  })
  let documents = 0
  let intercept = () => false
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (url.origin !== origin) return route.abort()
    if (path === '/') documents++
    if (path.startsWith('/api/')) {
      const json = path === '/api/session' ? { mode: 'demo', user: null, canSetup: true } :
        path === '/api/telemetry' ? { timestamp: Date.now(), points: [], source: 'simulation' } :
        path === '/api/alarms' ? { events: [] } :
        path === '/api/enterprise-operations' ? { ...snapshot, sites: snapshot.sites.slice(0, 3) } : {}
      return route.fulfill({ json })
    }
    if (await intercept(path)) return route.fulfill({ status: 404, body: 'Missing test asset' })
    const file = join(web, path === '/' ? 'index.html' : path)
    return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 })
  })
  const go = hash => page.evaluate(value => { window.location.hash = value }, hash)
  try {
    await test(page, go, rule => { intercept = rule })
    assert.equal(documents, 1, 'A retry or tab switch reloaded the document')
  } finally {
    await page.close()
  }
}

try {
  await run(async (page, go, fail) => {
    let blocked = true
    fail(path => blocked && /\/MeteringPage-.*\.js$/.test(path))
    await page.goto(origin + '/#/metering')
    // Both the modulepreload hint and the actual import can request the script.
    // Restore access after the first import failed but before the scheduled retry.
    await page.locator('.platform-content > .async-page-status[role=status]').waitFor()
    blocked = false
    await page.locator('.metering-page').waitFor()
    assert.equal(await page.locator('.async-page-status').count(), 0)
    await go('#/settings')
    await page.locator('.settings-appearance').waitFor()
    await go('#/metering')
    await page.locator('.metering-page').waitFor()
  })

  await run(async (page, go, fail) => {
    let broken = true
    fail(path => broken && /\/MeteringPage-.*\.js$/.test(path))
    await page.goto(origin + '/#/metering')
    const problem = page.locator('.platform-content > .async-page-status[role=alert]')
    await problem.waitFor()
    await problem.getByRole('button', { name: '重新加载站点' }).waitFor()
    broken = false
    await problem.getByRole('button', { name: '重试', exact: true }).click()
    await page.locator('.metering-page').waitFor()
    await go('#/project-hub')
    await page.locator('.enterprise-trends').waitFor()
    await page.locator('a[href="#/project-hub?view=analysis"]').first().click()
    await page.locator('.enterprise-analysis').waitFor()
    await go('#/metering')
    await page.locator('.metering-page').waitFor()
    assert.equal(await problem.count(), 0)
  })

  await run(async (page, go, fail) => {
    let failures = 0
    fail(path => /\/SettingsAppearance-.*\.css$/.test(path) && ++failures === 1)
    await page.goto(origin + '/#/settings')
    await page.locator('.settings-appearance').waitFor()
    assert.equal(failures, 2, 'Failed Vite stylesheet must be requested again')
    assert.equal(await page.evaluate(() => {
      const links = document.querySelectorAll('link[rel=stylesheet][href*="SettingsAppearance-"]')
      return links.length === 1 && links[0].sheet?.cssRules.length > 0
    }), true)
    await go('#/settings?tab=alerts')
    await page.locator('.settings-body .notification-panel').waitFor()
    await go('#/settings')
    await page.locator('.settings-appearance').waitFor()
    assert.equal(failures, 2)
  })

  await run(async (page, go, fail) => {
    let blocked = true
    fail(path => blocked && /\/SettingsAppearance-.*\.css$/.test(path))
    await page.goto(origin + '/#/settings')
    const problem = page.locator('.settings-body .async-page-status[role=alert]')
    await problem.waitFor()
    assert.equal(await page.locator('.settings-appearance').count(), 0, 'Do not mount without CSS')
    await go('#/metering')
    await page.locator('.metering-page').waitFor()
    blocked = false
    await go('#/settings')
    await page.locator('.settings-appearance').waitFor()
    assert.equal(await page.evaluate(() => {
      const links = document.querySelectorAll('link[rel=stylesheet][href*="SettingsAppearance-"]')
      return links.length === 1 && links[0].sheet?.cssRules.length > 0
    }), true, 'Re-entering a page must retain its CSS recovery state')
  })

  await run(async (page, go, fail) => {
    let release
    const gate = new Promise(resolve => { release = resolve })
    fail(async path => {
      if (/\/MeteringPage-.*\.js$/.test(path)) await gate
      return false
    })
    await page.goto(origin + '/#/project-hub?view=analysis')
    const analysis = page.locator('.enterprise-analysis')
    await analysis.waitFor()
    await go('#/metering')
    await page.locator('.platform-content > .async-page-status[role=status]').waitFor()
    await go('#/project-hub?view=analysis')
    await analysis.waitFor()
    const done = page.waitForResponse(response => /\/MeteringPage-.*\.js$/.test(response.url()))
    release()
    await done
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await analysis.isVisible(), true, 'Previous route completed after navigation')
    assert.equal(await page.locator('.metering-page, .async-page-status').count(), 0)
    await go('#/metering')
    await page.locator('.metering-page').waitFor()
  })

  await run(async (page, go, fail) => {
    let release
    const gate = new Promise(resolve => { release = resolve })
    fail(async path => {
      if (/\/SettingsAlerts-.*\.js$/.test(path)) await gate
      return false
    })
    await page.goto(origin + '/#/settings')
    await page.locator('.settings-appearance').waitFor()
    await go('#/settings?tab=alerts')
    const loading = page.locator('.settings-body .async-page-status[role=status]')
    await loading.waitFor()
    await go('#/settings')
    await loading.waitFor({ state: 'hidden' })
    release()
    const alerts = page.locator('.settings-body .notification-panel')
    await alerts.waitFor({ state: 'attached' })
    assert.equal(await alerts.isVisible(), false)
    await go('#/settings?tab=alerts')
    await alerts.waitFor()
    await go('#/project-hub?view=analysis')
    await page.locator('.enterprise-analysis').waitFor()
    assert.equal(await page.locator('.async-page-status').count(), 0)
  })
  assert.deepEqual(errors, [])
  console.log('Passed: automatic and manual recovery, CSS retry and re-entry, stale routes, hidden settings, analysis')
} finally {
  await browser.close()
}
