import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const dist = process.env.HUINENG_TEST_DIST
const server = await createServer({
  ...(dist ? { configFile: false, publicDir: false, root: resolve(dist) } : {}),
  cacheDir: resolve('node_modules/.vite-history-directory'),
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
})
const points = ['1号进线', '1号出线', '2号出线'].flatMap((device, index) =>
  [['p', '有功功率', 'kW'], ['i', '电流', 'A'], ['u', '线电压', 'V']].map(([code, name, unit]) => ({
    id: (index ? 'out' + index : 'in1') + '.' + code, device, name, unit, value: 32, time: Date.now(), quality: 'good',
  })))

let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
    ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const errors = []
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== new URL(base).origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const now = Date.now()
    if (url.pathname === '/api/session') return route.fulfill({ json: { mode: 'demo', user: null } })
    if (url.pathname === '/api/alarms') return route.fulfill({ json: { source: 'simulation', events: [] } })
    if (url.pathname === '/api/telemetry') return route.fulfill({ json: { source: 'simulation', timestamp: now, points } })
    if (url.pathname === '/api/history') {
      const samples = Array.from({ length: 97 }, (_, i) => ({ time: now - (96 - i) * 900000, value: 32 + Math.sin(i / 7) * 4 }))
      return route.fulfill({ json: { point: url.searchParams.get('point'), unit: 'kW', source: 'simulation', samples } })
    }
    return route.fulfill({ status: 404, json: {} })
  })

  const directory = page.getByRole('complementary', { name: '趋势测点目录' })
  const search = directory.getByRole('searchbox', { name: '搜索设备或测点' })
  const clear = directory.getByRole('button', { name: '清空测点搜索' })
  const count = directory.locator('.directory-title small')
  const focused = () => search.evaluate(input => input === document.activeElement)
  const params = () => new URLSearchParams(new URL(page.url()).hash.split('?')[1])
  await mkdir('.qa/history-directory', { recursive: true })
  for (const viewport of [{ width: 1893, height: 910 }, { width: 2560, height: 1440 }, { width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport)
    await page.goto(base + '#/history?point=in1.p&hours=24')
    await page.evaluate(() => document.fonts.ready)
    await directory.getByText('9 项', { exact: true }).waitFor()
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'electric-v1')
    if (viewport.width >= 1800) {
      const width = (await directory.boundingBox()).width
      assert.ok(width >= 260 && width <= 320)
    }
    const box = directory.locator('.directory-search')
    const bounds = await box.evaluate(el => {
      const rect = el.getBoundingClientRect()
      const title = el.previousElementSibling.getBoundingClientRect()
      const panel = el.parentElement.getBoundingClientRect()
      return { gap: rect.top - title.bottom, height: rect.height, left: rect.left - panel.left, right: panel.right - rect.right,
        overflow: document.documentElement.scrollWidth - innerWidth, width: rect.width }
    })
    console.log(viewport.width, bounds)
    assert.ok(bounds.gap >= 8 && bounds.height >= 36)
    assert.ok(bounds.left >= 8 && bounds.right >= 8 && Math.abs(bounds.left - bounds.right) <= 1)
    assert.ok(bounds.overflow <= 0)
    const border = () => box.evaluate(el => getComputedStyle(el).borderColor)
    await search.blur()
    const idle = await border()
    await box.click({ position: { x: 16, y: 18 } })
    assert.ok(await focused())
    assert.notEqual(await border(), idle)
    await search.fill('有功')
    assert.equal(await count.innerText(), '3 / 9 项')
    assert.equal(await directory.locator('.directory-point').count(), 3)
    assert.equal(params().get('q'), '有功')
    assert.ok(await box.evaluate(el => el.scrollWidth <= el.clientWidth))
    await page.screenshot({ path: '.qa/history-directory/' + viewport.width + '.png', animations: 'disabled' })
    await clear.click()
    assert.ok(await focused())
    assert.equal(await search.inputValue(), '')
    assert.equal(await count.innerText(), '9 项')
    assert.equal(await clear.count(), 0)
    assert.equal(params().has('q'), false)
    await search.fill('OUT2.P')
    assert.equal(await count.innerText(), '1 / 9 项')
    await directory.locator('.directory-point').click()
    await search.fill('未匹配目录')
    await directory.getByText('没有匹配的测点').waitFor()
    await search.press('Escape')
    assert.ok(await focused())
    assert.equal(await count.innerText(), '9 项')
    assert.equal(params().has('q'), false)
    assert.equal(params().get('point'), 'out2.p')
    assert.equal(params().get('hours'), '24')
    assert.equal(await directory.locator('.directory-device').count(), 3)
    assert.equal(await directory.locator('.directory-point[aria-pressed=true]').count(), 1)
  }
  assert.deepEqual(errors, [])
  console.log('History directory search and clear checks passed.')
} finally {
  await browser?.close()
  await server.close()
}
