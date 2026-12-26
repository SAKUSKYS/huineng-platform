// Run with node tests/project-hub-navigation.mjs. HUINENG_TEST_DIST can point at an isolated build.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { snapshot } from './enterprise-analysis.mjs'

const dist = process.env.HUINENG_TEST_DIST
const vite = await createServer({
  ...(dist ? { configFile: false, publicDir: false, root: resolve(dist) } : {}),
  cacheDir: resolve('node_modules/.vite-project-hub-navigation'),
  server: { host: '127.0.0.1', port: 0, hmr: false },
})
const operations = { ...snapshot, sites: snapshot.sites.slice(0, 3) }
const errors = []
let browser
try {
  await vite.listen()
  const origin = vite.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  let switching = false
  let documents = 0
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== 'GET' || url.origin !== new URL(origin).origin) {
      errors.push('Unexpected request: ' + request.method() + ' ' + url.pathname)
      return route.abort()
    }
    if (request.resourceType() === 'document') documents++
    if (url.pathname.startsWith('/api/')) {
      const json = url.pathname === '/api/session' ? { mode: 'demo', user: null }
        : url.pathname === '/api/enterprise-operations' || url.pathname === '/api/project-directory'
          ? operations : { events: [], alarms: [], points: [], sites: [], items: [] }
      return route.fulfill({ json })
    }
    // On the old build a failed second CSS/JS request left only the 3/3 header.
    if (switching && /\/enterprise-?analysis[.-]/i.test(url.pathname)) {
      errors.push('Unexpected lazy analysis request: ' + url.pathname)
      return route.abort()
    }
    return route.continue()
  })
  await page.addInitScript(() => {
    window.blankHubFrames = 0
    function checkFrame() {
      const header = document.querySelector('.enterprise-heading')
      if (header?.querySelector('.site-state') && !header.nextElementSibling) window.blankHubFrames++
      requestAnimationFrame(checkFrame)
    }
    requestAnimationFrame(checkFrame)
  })
  const heading = page.locator('.enterprise-heading')
  async function overview() {
    await page.locator('.enterprise-metrics button').nth(2).waitFor()
    await page.locator('.enterprise-list').waitFor()
    assert.match(await heading.innerText(), /3\s*\/\s*3 站在线/)
  }
  async function analysis() {
    await page.locator('.enterprise-analysis .ea-breakdown').waitFor()
    assert.equal(await page.locator('.ea-name').count(), 4)
    assert.equal(await page.locator('.enterprise-analysis').evaluate(el => getComputedStyle(el).display), 'grid')
    assert.equal(await page.evaluate(() => window.blankHubFrames), 0)
  }
  const hub = origin + '#/project-hub'
  await page.goto(hub)
  await overview()
  const initialDocuments = documents
  switching = true
  for (let i = 0; i < 3; i++) {
    await heading.getByRole('link', { name: '多站分析' }).click()
    await analysis()
    await page.locator('.analysis-settings').getByRole('button', { name: '费用试算' }).click()
    await heading.getByRole('link', { name: '返回总览' }).click()
    await overview()
  }
  await heading.getByRole('link', { name: '多站分析' }).click()
  await analysis()
  switching = false
  await page.locator('.project-hub-switch').click()
  await page.locator('.hub-grid article').nth(2).waitFor()
  await page.goBack()
  await analysis()
  assert.equal(documents, initialDocuments, 'switching views must not reload the page')
  await page.goto('about:blank')
  await page.goto(hub + '?view=analysis')
  await analysis()
  await page.reload()
  await analysis()
  await page.setViewportSize({ width: 390, height: 844 })
  await heading.getByRole('link', { name: '返回总览' }).click()
  await overview()
  await heading.getByRole('link', { name: '多站分析' }).click()
  await analysis()
  assert.deepEqual(errors, [])
  console.log('Project hub: desktop and mobile switching, project list, history, deep link and refresh passed.')
} finally {
  await browser?.close()
  await vite.close()
}
