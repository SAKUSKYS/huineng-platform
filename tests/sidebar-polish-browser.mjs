// Run with node tests/sidebar-polish-browser.mjs from the platform root.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const dist = process.env.HUINENG_TEST_DIST
const vite = await createServer({
  ...(dist ? { configFile: false, publicDir: false, root: resolve(dist) } : {}),
  cacheDir: resolve('node_modules/.vite-sidebar-test'),
  server: { host: '127.0.0.1', port: 0, hmr: false },
})
let browser
try {
  await vite.listen()
  const url = vite.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge' })
  const page = await browser.newPage({ viewport: { width: 930, height: 540 }, reducedMotion: 'no-preference' })
  const errors = []
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.message))
  // Navigation must work while station data is unavailable. Never proxy to a running station.
  await page.route('**/*', route => {
    const request = new URL(route.request().url())
    if (request.origin !== new URL(url).origin) return route.abort()
    if (request.pathname === '/api/session') return route.fulfill({ json: { mode: 'demo', user: null } })
    if (request.pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: { error: 'offline' } })
    return route.continue()
  })

  const nav = page.locator('.platform-nav')
  const box = nav.locator('.nav-scroll')
  const input = nav.locator('.nav-lookup input')
  const toggle = page.locator('.topbar-toggle')
  const top = () => box.evaluate(el => el.scrollTop)
  const settled = () => nav.evaluate(async el => {
    await Promise.allSettled(el.getAnimations({ subtree: true }).map(a => a.finished))
  })
  async function expectCurrent(route) {
    const link = box.locator('a[aria-current][href="#/' + route + '"]')
    await link.waitFor()
    await settled()
    assert.ok(await link.evaluate(el => {
      const viewport = el.closest('.nav-scroll').getBoundingClientRect()
      const row = el.getBoundingClientRect()
      return row.top >= viewport.top - 1 && row.bottom <= viewport.bottom + 1
    }), route + ' 当前入口应完整可见')
  }

  await page.goto(url + '#/project-hub')
  await expectCurrent('project-hub')
  await page.evaluate(() => { location.hash = '#/example' })
  await expectCurrent('example')
  await nav.getByRole('button', { name: '告警运维' }).click()
  await settled()
  assert.ok(await page.evaluate(() => localStorage.getItem('huineng.enterpriseGroups').split('|').includes('图形配置')),
    '临时展开当前组不能覆盖其他折叠偏好')

  await box.evaluate(el => { el.scrollTop = 195 })
  const before = await top()
  assert.ok(before > 0)
  await input.fill('无匹配项')
  await nav.locator('.nav-empty').waitFor()
  await input.press('Escape')
  assert.equal(await top(), before)
  await input.fill('图纸模板')
  await nav.getByRole('button', { name: '清空搜索' }).click()
  assert.equal(await top(), before)
  assert.ok(await input.evaluate(el => document.activeElement === el))
  await input.fill('事故追忆')
  await nav.locator('.nav-matches a').click()
  await expectCurrent('alarms')
  assert.equal(new URL(page.url()).hash, '#/alarms?view=replay')
  const visibleTop = await top()
  await nav.locator('a[href="#/automation"]').click()
  await expectCurrent('automation')
  assert.equal(await top(), visibleTop, '切换可见入口应保持滚动位置')
  await page.goBack()
  await expectCurrent('alarms')
  assert.equal(await top(), visibleTop)

  await toggle.click()
  await nav.waitFor({ state: 'hidden' })
  await page.evaluate(() => { location.hash = '#/example' })
  await box.locator('a[aria-current][href="#/example"]').waitFor({ state: 'attached' })
  await toggle.click()
  await expectCurrent('example')
  const active = box.locator('[aria-current]')
  const indicatorDuration = () => active.evaluate(el => parseFloat(getComputedStyle(el, '::before').transitionDuration))
  assert.ok(await indicatorDuration() > 0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await indicatorDuration(), 0)

  for (const shape of ['electric-v1', 'square', 'round', 'flat', 'glass', 'glass-v2', 'glass-v3', 'industrial']) {
    await page.evaluate(shape => window.huinengAppearance.write({ shape }), shape)
    const aligned = await nav.evaluate(el => {
      const rows = [...el.querySelectorAll('.nav-home,.nav-group-toggle,.nav-settings')]
      const first = rows[0].getBoundingClientRect()
      const icon = rows[0].querySelector('svg').getBoundingClientRect()
      return rows.every(row => row.getBoundingClientRect().width === first.width &&
        row.querySelector('svg').getBoundingClientRect().left === icon.left && row.scrollWidth <= row.clientWidth)
    })
    assert.ok(aligned, shape + ' 一级菜单应对齐且无遮挡')
  }
  await page.setViewportSize({ width: 390, height: 660 })
  await nav.waitFor({ state: 'hidden' })
  await toggle.click()
  await box.evaluate(el => { el.scrollTop = 64 })
  await page.keyboard.press('Escape')
  await nav.waitFor({ state: 'hidden' })
  await toggle.click()
  assert.equal(await top(), 64, '重新打开抽屉应保留手动滚动位置')
  await input.fill('无匹配项')
  await input.press('Escape')
  assert.equal(await input.inputValue(), '')
  await input.press('Escape')
  await nav.waitFor({ state: 'hidden' })
  assert.ok(await toggle.evaluate(el => document.activeElement === el))
  assert.deepEqual(errors, [])
  console.log('Sidebar navigation checks passed.')
} finally {
  await browser?.close()
  await vite.close()
}
