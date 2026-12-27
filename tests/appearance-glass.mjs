import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'

const output = new URL('../.qa/appearance-glass/', import.meta.url)
await mkdir(output, { recursive: true })
const dist = process.env.HUINENG_TEST_DIST
const server = await createServer({ configFile: false, root: dist, plugins: dist ? [] : [vue()],
  cacheDir: fileURLToPath(new URL('cache/', output)), server: { host: '127.0.0.1', port: 0, hmr: false },
})
await server.listen()
const url = server.resolvedUrls.local[0]
const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
  ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
const key = 'huineng.appearance.v1'
const errors = []
const html = page => page.locator('html')
const button = (page, name) => page.getByRole('button', { name, exact: true })
const shape = (page, name) => page.getByRole('radio', { name, exact: true })
const groupButton = (page, group, label) => button(page.getByRole('group', { name: group, exact: true }), label)
const choose = (page, name) => shape(page, name).press('Space')
const shot = (page, file) => page.screenshot({ path: fileURLToPath(new URL(file, output)), animations: 'disabled' })
const pageState = page => html(page).evaluate(element => ({
  theme: element.dataset.theme, shape: element.dataset.shape, accent: element.dataset.accent,
  frost: element.dataset.glassFrost, opacity: element.dataset.glassOpacity, motion: element.dataset.motion,
}))

async function fixture(initial, width = 1366) {
  const context = await browser.newContext({ viewport: { width, height: width < 450 ? 844 : 900 }, reducedMotion: 'reduce' })
  context.on('page', page => {
    page.setDefaultTimeout(9000)
    page.on('pageerror', error => errors.push(error.stack))
  })
  await context.addInitScript(({ key, initial }) => {
    if (window.location.protocol !== 'http:' || window.top !== window) return
    if (localStorage.getItem('glass-fixture-initialized')) return
    if (initial) localStorage.setItem(key, JSON.stringify(initial))
    localStorage.setItem('glass-fixture-initialized', '1')
  }, { key, initial })
  await context.route('**/api/**', route => {
    const request = route.request()
    assert.equal(request.method(), 'GET')
    switch (new URL(request.url()).pathname) {
      case '/api/session': return route.fulfill({ json: { mode: 'demo', canSetup: true, user: null } })
      case '/api/telemetry': return route.fulfill({ json: { scenario: 'normal', timestamp: Date.now(), points: [] } })
      case '/api/alarms': return route.fulfill({ json: { source: 'simulation', events: [] } })
      case '/api/work-orders': return route.fulfill({ json: { orders: [] } })
      case '/api/inspection-records': return route.fulfill({ json: { records: [] } })
      default: return route.fulfill({ status: 404, json: { error: '验收未模拟该服务' } })
    }
  })
  return { context, page: await context.newPage() }
}

async function inspect(width) {
  const seeded = await fixture({ mode: 'dark', accent: 'blue', shape: 'glass', glassFrost: 'high', glassOpacity: 'clear' }, width)
  const { page, context } = seeded
  await page.goto(url + '#/settings')
  await page.getByRole('heading', { name: '设置', exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => [document.documentElement.clientWidth, document.documentElement.scrollWidth]), [width, width])
  assert.equal(await page.locator('.glass-shape-preview').getAttribute('data-opacity'), 'clear')
  await context.close()
}

try {
  const legacy = await fixture({ mode: 'light', accent: 'teal', shape: 'square', motion: 'system' })
  const { page, context } = legacy
  await page.goto(url + '#/settings')
  await shape(page, '毛玻璃').waitFor()
  assert.deepEqual(await pageState(page), {
    theme: 'light', shape: 'square', accent: 'teal', frost: 'balanced', opacity: 'balanced', motion: 'reduce',
  })
  assert.equal(await page.getByRole('group', { name: '模糊强度' }).count(), 0)
  await choose(page, '毛玻璃')
  assert.equal((await pageState(page)).shape, 'glass')
  assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), '#e0eaf1')
  const settingsGap = await page.locator('.settings-sections').evaluate(tabs => {
    const body = tabs.nextElementSibling.getBoundingClientRect()
    const nav = tabs.getBoundingClientRect()
    return matchMedia('(max-width: 1150px)').matches ? body.top - nav.bottom : body.left - nav.right
  })
  assert.ok(settingsGap >= 8 && settingsGap <= 12, '玻璃设置页签与面板需要可见间距')
  const defaultFill = await page.locator('.settings-appearance-surface').first().evaluate(element => getComputedStyle(element).backgroundColor)
  await groupButton(page, '模糊强度', '高').press('Enter')
  await groupButton(page, '底色不透明度', '清透').click()
  assert.equal(await page.locator('.glass-shape-preview').getAttribute('data-frost'), 'high')
  assert.equal(await page.locator('.glass-shape-preview').getAttribute('data-opacity'), 'clear')
  const clearFill = await page.locator('.settings-appearance-surface').first().evaluate(element => getComputedStyle(element).backgroundColor)
  assert.notEqual(clearFill, defaultFill)
  await groupButton(page, '底色不透明度', '近实底').click()
  assert.notEqual(await page.locator('.settings-appearance-surface').first().evaluate(element => getComputedStyle(element).backgroundColor), clearFill)
  await choose(page, '深色')
  await choose(page, '紫罗兰')
  assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), '#0f1c2b')
  await shot(page, 'settings-dark-1366.png')

  const second = await context.newPage()
  await second.goto(url + '#/settings')
  await shape(second, '毛玻璃').waitFor()
  assert.deepEqual(await pageState(second), {
    theme: 'dark', shape: 'glass', accent: 'purple', frost: 'high', opacity: 'solid', motion: 'reduce',
  })
  await groupButton(page, '模糊强度', '低').click()
  await html(second).and(second.locator('[data-glass-frost="low"]')).waitFor()
  await choose(page, '圆角')
  await html(second).and(second.locator('[data-shape="round"]')).waitFor()
  await choose(second, '无框直角')
  await html(page).and(page.locator('[data-shape="flat"]')).waitFor()
  await choose(page, '毛玻璃')
  assert.equal(await groupButton(page, '模糊强度', '低').getAttribute('aria-pressed'), 'true')
  assert.equal(await groupButton(page, '底色不透明度', '近实底').getAttribute('aria-pressed'), 'true')
  await button(page, '恢复材质默认').click()
  assert.deepEqual(await pageState(page), {
    theme: 'dark', shape: 'glass', accent: 'purple', frost: 'balanced', opacity: 'balanced', motion: 'reduce',
  })
  await page.getByRole('combobox', { name: '启动首页', exact: true }).click()
  const dropdown = page.locator('.select-enhancer-panel')
  await dropdown.waitFor()
  assert.notEqual(await dropdown.evaluate(element => getComputedStyle(element).backdropFilter), 'none')
  await shot(page, 'dropdown-dark-1366.png')
  await page.keyboard.press('Escape')
  await button(page, '站内消息').click()
  const inbox = page.getByRole('dialog', { name: '站内消息' })
  await inbox.waitFor()
  assert.notEqual(await inbox.evaluate(element => getComputedStyle(element).backdropFilter), 'none')
  await shot(page, 'inbox-dark-1366.png')
  await page.keyboard.press('Escape')

  await page.getByRole('link', { name: '告警提醒', exact: true }).click()
  const preview = page.getByRole('group', { name: '本机预览' })
  for (const [name, level, color] of [
    ['普通', 1, 'rgb(21, 89, 173)'], ['严重', 2, 'rgb(249, 216, 73)'], ['紧急', 3, 'rgb(182, 23, 40)'],
  ]) {
    await button(preview, '试弹' + name).click()
    const card = page.locator(`.event-notice[data-notice-preview][data-alarm-level="${level}"]:not([inert])`)
    await card.waitFor()
    assert.equal(await card.evaluate(element => getComputedStyle(element).backgroundColor), color)
    if (level === 3) await shot(page, 'alert-dark-1366.png')
    await card.locator('[data-notice-close]').click()
  }
  await page.getByRole('link', { name: '外观', exact: true }).click()
  await page.emulateMedia({ forcedColors: 'active' })
  await page.getByRole('combobox', { name: '启动首页', exact: true }).click()
  assert.equal(await dropdown.evaluate(element => getComputedStyle(element).backdropFilter), 'none')
  await page.keyboard.press('Escape')
  await page.emulateMedia({ forcedColors: 'none' })
  await page.goto(url + '#/devices')
  const deviceSearch = page.getByRole('searchbox', { name: '搜索设备', exact: true })
  await deviceSearch.waitFor()
  const placeholder = await deviceSearch.evaluate(element => {
    const pseudo = getComputedStyle(element, '::placeholder')
    return { color: pseudo.color, opacity: pseudo.opacity }
  })
  assert.deepEqual(placeholder, { color: 'rgb(185, 204, 217)', opacity: '1' })
  await page.goto(url + '#/settings')
  await button(page, '恢复默认外观').click()
  await html(second).and(second.locator('[data-shape="electric-v1"][data-accent="blue"]:not([data-ui])')).waitFor()
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), null)
  await context.close()

  const mobile = await fixture({ mode: 'system', accent: 'teal', shape: 'glass', glassFrost: 'high', glassOpacity: 'clear' }, 390)
  const modulePath = dist ? '**/assets/index-*.js' : '**/src/main.ts'
  let resume
  const hold = new Promise(resolve => { resume = resolve })
  await mobile.context.route(modulePath, async route => { await hold; await route.continue() })
  await mobile.page.emulateMedia({ colorScheme: 'light' })
  await mobile.page.goto(url + '#/settings', { waitUntil: 'commit' })
  await html(mobile.page).and(mobile.page.locator('[data-theme="light"][data-shape="glass"]')).waitFor()
  assert.equal(await html(mobile.page).evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(224, 234, 241)')
  assert.equal(await mobile.page.locator('.workbench').count(), 0, '启动脚本应在应用模块前应用外观')
  resume()
  await shape(mobile.page, '毛玻璃').waitFor()
  assert.deepEqual(await mobile.page.evaluate(() => [document.documentElement.clientWidth, document.documentElement.scrollWidth]), [390, 390])
  await shot(mobile.page, 'settings-light-390.png')
  await mobile.page.emulateMedia({ colorScheme: 'dark' })
  await html(mobile.page).and(mobile.page.locator('[data-theme="dark"]')).waitFor()
  await mobile.context.close()
  await inspect(320)
  await inspect(1024)

  const invalid = await fixture({ mode: 'dark', shape: 'glass', glassFrost: 'invalid', glassOpacity: 'invalid' })
  await invalid.page.goto(url + '#/settings')
  await shape(invalid.page, '毛玻璃').waitFor()
  assert.equal(await groupButton(invalid.page, '模糊强度', '中').getAttribute('aria-pressed'), 'true')
  assert.equal(await groupButton(invalid.page, '底色不透明度', '均衡').getAttribute('aria-pressed'), 'true')
  await invalid.context.close()
  assert.deepEqual(errors, [])
  console.log('Glass appearance passed: old preferences, cross-tab synchronization, first paint, controls, alarm colors and 320/390/1024/1366 layouts')
} finally {
  await browser.close()
  await server.close()
}
