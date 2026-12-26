// Run with node tests/enterprise-display.mjs. No live station or accounts required.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const cacheDir = await mkdtemp(join(tmpdir(), 'huineng-display-'))
const server = await createServer({ cacheDir, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } })
let browser
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  const channel = process.env.BROWSER_CHANNEL || 'msedge'
  browser = await chromium.launch({ channel, headless: true })
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(12000)
  let session = { mode: 'demo', canSetup: false, user: null }
  await page.route('**/api/**', route => new URL(route.request().url()).pathname === '/api/session'
    ? route.fulfill({ json: session }) : route.fulfill({ status: 503, json: {} }))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.lastCopy = text } },
    })
  })
  const top = page.locator('.topbar')
  const nav = page.locator('.platform-nav')
  const screen = page.locator('.overview-screen')
  const enter = page.getByRole('link', { name: '进入值守' })
  const exit = page.getByRole('link', { name: '退出值守' })
  const copy = page.getByRole('button', { name: '复制值守地址', exact: true })
  async function checkDisplay() {
    await exit.waitFor()
    await top.waitFor({ state: 'hidden' })
    await nav.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => document.fullscreenElement === null), true)
    assert.equal(await screen.evaluate(el => el.getBoundingClientRect().top), 0)
  }

  await page.goto(origin + '#/screen?hours=6&from=%23%2Flive')
  await top.waitFor()
  await nav.waitFor()
  assert.equal(await nav.getByRole('link', { name: '监控大屏', exact: true }).getAttribute('aria-current'), 'page')
  await page.getByRole('link', { name: '返回上一页' }).waitFor()
  assert.equal(await enter.getAttribute('href'), '#/display?hours=6')
  await copy.click()
  assert.equal(await page.evaluate(() => window.lastCopy), origin + '#/display?hours=6')
  await enter.click()
  await checkDisplay()
  await page.getByRole('button', { name: '1 小时', exact: true }).click()
  assert.equal(new URL(page.url()).hash, '#/display?hours=1')
  await page.reload()
  await checkDisplay()
  assert.equal(await page.getByRole('button', { name: '1 小时', exact: true }).getAttribute('aria-pressed'), 'true')
  await exit.click()
  await top.waitFor()
  await nav.waitFor()
  assert.equal(new URL(page.url()).hash, '#/screen?hours=1')
  await page.getByRole('button', { name: '全屏显示' }).click()
  await page.getByRole('button', { name: '退出全屏' }).click()
  await top.waitFor()
  await nav.waitFor()
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('blocked') } })
  await copy.click()
  assert.equal(await page.getByLabel('请手动复制值守地址').inputValue(), origin + '#/display?hours=1')
  for (const width of [1920, 1280, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width > 1440 ? 1080 : 800 })
    await enter.waitFor()
    assert.ok(await screen.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'screen overflow ' + width)
    await enter.click()
    await checkDisplay()
    assert.ok(await screen.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'display overflow ' + width)
    await exit.click()
    await top.waitFor()
  }

  const user = { id: 'viewer', name: 'viewer', administrator: false, permissions: [], siteScope: 'all' }
  for (const [permissions, siteScope, message] of [
    [[], 'all', '没有此页面的访问权限'],
    [['monitor.view'], [], '当前账号没有可访问的站点'],
  ]) {
    session = { mode: 'authenticated', user: { ...user, permissions, siteScope } }
    await page.goto(origin + '#/display')
    await page.reload()
    await page.getByRole('heading', { name: message }).waitFor()
    await top.waitFor()
    assert.equal(await screen.count(), 0)
  }
  session = { mode: 'demo', canSetup: false, user: null }
  await page.route(origin, async route => {
    const response = await route.fetch()
    const html = (await response.text()).replace(/<script id="project-modules"[^>]*>[\s\S]*?<\/script>/, '')
    const project = '<script id="project-modules" type="application/json">{"home":"overview","modules":["overview"]}</script>'
    await route.fulfill({ response, body: html.replace('</head>', project + '</head>') })
  })
  await page.reload()
  await page.getByRole('heading', { name: '没有此页面的访问权限' }).waitFor()
  assert.equal(await screen.count(), 0)
  assert.deepEqual(errors, [])
  console.log('Display routing, navigation, copy, refresh, layout and permission checks passed')
} finally {
  await browser?.close()
  await server.close()
  await rm(cacheDir, { recursive: true, force: true })
}
