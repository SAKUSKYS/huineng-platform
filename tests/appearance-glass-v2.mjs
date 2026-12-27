import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'

const output = new URL('../.qa/appearance-glass-v3/', import.meta.url)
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
const databaseName = 'huineng.appearance.media.v1'
const errors = []
const button = (page, name) => page.getByRole('button', { name, exact: true })
const setting = (page, group, name) => button(page.getByRole('group', { name: group, exact: true }), name)
const style = (page, name) => page.getByRole('radio', { name, exact: true })
const switchStyle = (page, name) => style(page, name).press('Space')
const fileInput = page => page.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]')
const status = (page, text) => page.getByRole('status').filter({ hasText: text }).waitFor()
const shot = (page, file) => page.screenshot({ path: fileURLToPath(new URL(file, output)), animations: 'disabled' })
const backdrop = page => page.locator('.workbench').evaluate(element => getComputedStyle(element).backgroundImage)
const photo = page => page.locator('html[data-glass-v2-wallpaper="on"]')
const squareGlass = page => page.locator('html[data-shape="glass-v3"][data-glass-v3-corners="square"]')
const corner = (page, name) => setting(page, '边角', name)
const preference = page => page.evaluate(() => window.huinengAppearance.read())
const radius = locator => locator.evaluate(element => getComputedStyle(element).borderRadius)
const settingsSurface = page => page.getByRole('region', { name: '显示外观', exact: true })

async function fixture(initial, width = 1366, denied = false) {
  const context = await browser.newContext({ viewport: { width, height: width < 460 ? 900 : 930 }, reducedMotion: 'reduce' })
  context.on('page', page => {
    page.setDefaultTimeout(9000)
    page.on('pageerror', error => errors.push(error.stack))
  })
  await context.addInitScript(({ key, initial, denied }) => {
    if (window.location.protocol !== 'http:' || window.top !== window) return
    if (!localStorage.getItem('glass-v3-fixture')) {
      if (initial) localStorage.setItem(key, JSON.stringify(initial))
      localStorage.setItem('glass-v3-fixture', '1')
    }
    if (denied) Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('Test storage denied', 'SecurityError') } })
  }, { key, initial, denied })
  await context.route('**/api/**', route => {
    const request = route.request()
    assert.equal(request.method(), 'GET', '本机图片操作不请求服务端写入')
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

async function testImage(page, suffix = 'png', color = '#7f9ebf') {
  const mimeType = suffix === 'jpg' ? 'image/jpeg' : 'image/' + suffix
  const image = await page.evaluate(({ mimeType, color }) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 900
    const context = canvas.getContext('2d')
    context.fillStyle = color
    context.fillRect(0, 0, 1600, 900)
    context.fillStyle = '#455187'
    context.fillRect(0, 500, 1600, 400)
    return canvas.toDataURL(mimeType, .8).split(',')[1]
  }, { mimeType, color })
  return { name: 'local-fixture.' + suffix, mimeType, buffer: Buffer.from(image, 'base64') }
}

async function pageDimensions(page, width) {
  const bounds = await page.evaluate(() => [document.documentElement.clientWidth, document.documentElement.scrollWidth])
  assert.deepEqual(bounds, [width, width])
}

const wallpaperChecksum = page => page.evaluate(async () => {
  const cssUrl = document.documentElement.style.getPropertyValue('--glass-v2-wallpaper')
  const image = await fetch(cssUrl.slice(5, -2))
  const digest = await crypto.subtle.digest('SHA-256', await image.arrayBuffer())
  return [...new Uint8Array(digest)].join(',')
})

try {
  const legacy = await fixture({ mode: 'dark', shape: 'glass', accent: 'teal', glassFrost: 'high', glassOpacity: 'clear',
    glassV2Frost: 'high', glassV2Opacity: 'solid', glassV2Background: 'plain' })
  const { page, context } = legacy
  const windRequests = []
  page.on('request', request => { if (request.url().endsWith('/glass-v2-wind.jpg')) windRequests.push(request.url()) })
  await page.goto(url + '#/settings')
  await style(page, '毛玻璃 V3').waitFor()
  assert.equal(windRequests.length, 0)
  assert.equal(await style(page, '毛玻璃').isChecked(), true)
  assert.equal(await setting(page, '模糊强度', '高').getAttribute('aria-pressed'), 'true')
  assert.equal(await corner(page, '圆角').count(), 0)
  const choices = page.getByRole('group', { name: '界面风格', exact: true }).getByRole('radio')
  assert.deepEqual(await choices.evaluateAll(nodes => nodes.map(node => node.value)),
    ['electric-v1','square','round','flat','glass','glass-v2','glass-v3','industrial'])

  await switchStyle(page, '毛玻璃 V2')
  await page.locator('html[data-shape="glass-v2"][data-glass-v2-background="plain"]:not([data-glass-v3-corners])').waitFor()
  assert.equal(await page.locator('.appearance-glass legend').innerText(), '毛玻璃 V2 材质')
  assert.equal(await corner(page, '圆角').count(), 0)
  assert.equal(await setting(page, '模糊强度', '高').getAttribute('aria-pressed'), 'true')
  assert.equal(await setting(page, '底色不透明度', '近实底').getAttribute('aria-pressed'), 'true')
  assert.ok(parseFloat(await radius(settingsSurface(page))) > 0)
  await setting(page, '背景来源', '风场').click()
  assert.match(await backdrop(page), /glass-v2-wind\.jpg/)
  await fileInput(page).setInputFiles(await testImage(page, 'png', '#528e4b'))
  await photo(page).waitFor()
  const legacyWallpaper = await wallpaperChecksum(page)
  await shot(page, 'settings-v2-dark-local-1366.png')

  await switchStyle(page, '毛玻璃 V3')
  await page.locator('html[data-shape="glass-v3"][data-glass-v2-background="wind"]').waitFor()
  await photo(page).waitFor({ state: 'detached' })
  assert.equal(await page.locator('.appearance-glass legend').innerText(), '毛玻璃 V3 材质')
  assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), '#181d26')
  assert.equal(await setting(page, '模糊强度', '中').getAttribute('aria-pressed'), 'true')
  assert.equal(await corner(page, '圆角').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('html').getAttribute('data-glass-v3-corners'), 'round')
  const roundSurface = await radius(settingsSurface(page))
  assert.ok(parseFloat(roundSurface) > 0)
  assert.ok(parseFloat(await radius(corner(page, '圆角'))) > 0)
  assert.match(await backdrop(page), /glass-v2-wind\.jpg/)
  await pageDimensions(page, 1366)
  await shot(page, 'settings-dark-wind-1366.png')
  const settingsFilter = page.locator('.settings-page')
  await setting(page, '模糊强度', '高').click()
  assert.match(await settingsFilter.evaluate(element => getComputedStyle(element).backdropFilter), /blur\(20px\)/)
  await setting(page, '模糊强度', '低').click()
  assert.match(await settingsFilter.evaluate(element => getComputedStyle(element).backdropFilter), /blur\(6px\)/)
  await setting(page, '底色不透明度', '清透').click()

  const other = await context.newPage()
  await other.goto(url + '#/settings')
  await style(other, '毛玻璃 V3').waitFor()
  const beforeCorners = await preference(page)
  await corner(page, '直角').press('Enter')
  await squareGlass(page).waitFor()
  await squareGlass(other).waitFor()
  await other.getByRole('group', { name: '边角', exact: true }).locator('button[aria-pressed="true"]', { hasText: '直角' }).waitFor()
  assert.deepEqual(await preference(page), { ...beforeCorners, glassV3Corners: 'square' })
  assert.equal(await radius(settingsSurface(page)), '0px')
  assert.equal(await radius(page.getByRole('group', { name: '边角', exact: true })), '0px')
  assert.equal(await radius(corner(page, '直角')), '0px')
  await shot(page, 'settings-dark-wind-square-1366.png')
  await switchStyle(page, '毛玻璃')
  assert.equal(await corner(page, '直角').count(), 0)
  assert.equal(await setting(page, '模糊强度', '高').getAttribute('aria-pressed'), 'true')
  await button(page, '恢复材质默认').click()
  await switchStyle(page, '毛玻璃 V3')
  assert.equal(await corner(page, '直角').getAttribute('aria-pressed'), 'true')
  assert.equal(await setting(page, '模糊强度', '低').getAttribute('aria-pressed'), 'true')
  await setting(page, '背景来源', '素色').press('Enter')
  await other.locator('html[data-glass-v2-background="plain"]').waitFor()
  assert.doesNotMatch(await backdrop(page), /url\(/)
  const trigger = page.getByRole('combobox', { name: '启动首页', exact: true })
  await trigger.click()
  const dropdown = page.locator('.select-enhancer-panel')
  await dropdown.waitFor()
  assert.equal(await radius(trigger), '0px')
  assert.equal(await radius(dropdown), '0px')
  assert.match(await dropdown.evaluate(element => getComputedStyle(element).backdropFilter), /blur/)
  assert.match(await dropdown.evaluate(element => getComputedStyle(element).backgroundColor), /\/\s*0?\.\d|rgba\(/)
  const [controlBounds, popupBounds] = await Promise.all([trigger.boundingBox(), dropdown.boundingBox()])
  assert.ok(Math.abs(controlBounds.x - popupBounds.x) < 2 && popupBounds.y >= 0)
  await shot(page, 'dropdown-dark-1366.png')
  await page.keyboard.press('Escape')

  await fileInput(page).setInputFiles({ name: 'not-a-photo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') })
  await status(page, '请选择有效的 JPG')
  assert.equal(await setting(page, '背景来源', '素色').getAttribute('aria-pressed'), 'true')
  const png = await testImage(page)
  const excessive = Buffer.from(png.buffer)
  excessive.writeUInt32BE(10000, 16)
  await fileInput(page).setInputFiles({ ...png, buffer: excessive })
  await status(page, '单边不得超过')
  await fileInput(page).setInputFiles({ ...png, buffer: Buffer.alloc(13 * 1024 * 1024) })
  await status(page, '12 MB 以内')

  for (const image of [await testImage(page, 'jpg'), png, await testImage(page, 'webp')]) {
    const before = await page.locator('html').evaluate(element => element.style.getPropertyValue('--glass-v2-wallpaper'))
    await fileInput(page).setInputFiles(image)
    await photo(page).waitFor()
    await page.waitForFunction(previous => document.documentElement.style.getPropertyValue('--glass-v2-wallpaper') !== previous, before)
  }
  await photo(other).waitFor()
  assert.match(await backdrop(page), /blob:/)
  assert.notEqual(await wallpaperChecksum(page), legacyWallpaper)
  assert.equal(await setting(page, '背景来源', '本机图片').getAttribute('aria-pressed'), 'true')
  const localBackdrop = await backdrop(page)
  await button(page, '恢复材质默认').click()
  assert.equal(await corner(page, '圆角').getAttribute('aria-pressed'), 'true')
  assert.equal(await radius(settingsSurface(page)), roundSurface)
  assert.ok(parseFloat(await radius(corner(page, '圆角'))) > 0)
  assert.equal(await setting(page, '背景来源', '本机图片').getAttribute('aria-pressed'), 'true')
  assert.equal(await backdrop(page), localBackdrop)
  await corner(page, '直角').click()
  assert.equal(await backdrop(page), localBackdrop)
  await shot(page, 'settings-dark-local-1366.png')
  await switchStyle(page, '圆角')
  await photo(other).waitFor({ state: 'detached' })
  await switchStyle(page, '毛玻璃 V3')
  await photo(page).waitFor()
  await page.reload()
  await photo(page).waitFor()
  await squareGlass(page).waitFor()
  assert.equal(await corner(page, '直角').getAttribute('aria-pressed'), 'true')
  assert.equal(await setting(page, '背景来源', '本机图片').getAttribute('aria-pressed'), 'true')
  await page.emulateMedia({ forcedColors: 'active' })
  assert.doesNotMatch(await backdrop(page), /blob:/)
  await page.emulateMedia({ forcedColors: 'none' })

  const saved = await page.evaluate(async databaseName => {
    const open = indexedDB.open(databaseName)
    const database = await new Promise(resolve => { open.onsuccess = () => resolve(open.result) })
    const request = database.transaction('wallpapers').objectStore('wallpapers').get('glass-v3')
    const image = await new Promise(resolve => { request.onsuccess = () => resolve(request.result) })
    database.close()
    return { type: image.type, size: image.size }
  }, databaseName)
  assert.equal(saved.type, 'image/webp')
  assert.ok(saved.size < 2 * 1024 * 1024)

  await page.evaluate(async databaseName => {
    const open = indexedDB.open(databaseName)
    const database = await new Promise(resolve => { open.onsuccess = () => resolve(open.result) })
    const change = database.transaction('wallpapers', 'readwrite')
    change.objectStore('wallpapers').put(new Blob(['broken fixture'], { type: 'image/webp' }), 'glass-v3')
    await new Promise(resolve => { change.oncomplete = resolve })
    database.close()
  }, databaseName)
  await page.reload()
  await status(page, '本机背景已损坏')
  assert.doesNotMatch(await backdrop(page), /blob:|glass-v2-wind\.jpg/)
  await button(page, '清除本机图片').click()
  await page.locator('html[data-glass-v2-background="wind"]').waitFor()
  await photo(other).waitFor({ state: 'detached' })
  await button(page, '恢复材质默认').click()
  assert.equal(await setting(page, '模糊强度', '中').getAttribute('aria-pressed'), 'true')
  assert.equal(await corner(page, '圆角').getAttribute('aria-pressed'), 'true')
  await switchStyle(page, '毛玻璃 V2')
  await photo(page).waitFor()
  assert.equal(await wallpaperChecksum(page), legacyWallpaper)
  assert.equal(await corner(page, '圆角').count(), 0)
  assert.equal(await setting(page, '模糊强度', '高').getAttribute('aria-pressed'), 'true')
  assert.equal(await setting(page, '底色不透明度', '近实底').getAttribute('aria-pressed'), 'true')
  await switchStyle(page, '毛玻璃 V3')
  assert.equal(await setting(page, '背景来源', '风场').getAttribute('aria-pressed'), 'true')
  await page.getByRole('link', { name: '告警提醒', exact: true }).click()
  await setting(page, '本机预览', '试弹紧急').click()
  const alarm = page.locator('.event-notice[data-notice-preview][data-alarm-level="3"]:not([inert])')
  await alarm.waitFor()
  assert.match(await alarm.evaluate(element => getComputedStyle(element).backgroundColor), /\/\s*0?\.\d|rgba\(/)
  await shot(page, 'alert-dark-1366.png')
  await context.close()

  const mobile = await fixture({ mode: 'light', accent: 'blue', shape: 'glass-v3', glassV3Frost: 'high',
    glassV3Background: 'wind', glassV3Corners: 'square' }, 390)
  let resume
  const hold = new Promise(resolve => { resume = resolve })
  await mobile.context.route(dist ? '**/assets/index-*.js' : '**/src/main.ts', async route => { await hold; await route.continue() })
  await mobile.page.goto(url + '#/settings', { waitUntil: 'commit' })
  await mobile.page.waitForFunction(() => document.documentElement.dataset.shape === 'glass-v3' &&
    document.documentElement.dataset.glassV3Corners === 'square' &&
    getComputedStyle(document.documentElement).backgroundColor === 'rgb(233, 237, 242)')
  assert.equal(await mobile.page.locator('.workbench').count(), 0)
  resume()
  await style(mobile.page, '毛玻璃 V3').waitFor()
  assert.match(await mobile.page.locator('.settings-page')
    .evaluate(element => getComputedStyle(element).backdropFilter), /blur\(20px\)/)
  await pageDimensions(mobile.page, 390)
  assert.equal(await radius(settingsSurface(mobile.page)), '0px')
  assert.equal(await radius(corner(mobile.page, '直角')), '0px')
  await shot(mobile.page, 'settings-light-wind-square-390.png')
  await corner(mobile.page, '圆角').click()
  assert.equal(await radius(settingsSurface(mobile.page)), roundSurface)
  await shot(mobile.page, 'settings-light-wind-390.png')
  await mobile.context.close()

  for (const width of [320, 500, 780, 1024]) {
    const narrow = await fixture({ mode: 'dark', shape: 'glass-v3', glassV3Corners: width === 320 ? 'invalid' : undefined }, width)
    await narrow.page.goto(url + '#/settings')
    await corner(narrow.page, '圆角').waitFor()
    assert.equal(await corner(narrow.page, '圆角').getAttribute('aria-pressed'), 'true')
    await pageDimensions(narrow.page, width)
    const opacityFits = await setting(narrow.page, '底色不透明度', '近实底').evaluate(button => {
      const text = document.createRange()
      text.selectNodeContents(button)
      return text.getBoundingClientRect().width <= button.clientWidth
    })
    assert.equal(opacityFits, true, `底色不透明度选项在 ${width}px 时应完整显示`)
    await narrow.context.close()
  }
  const denied = await fixture({ shape: 'glass-v3', glassV3Background: 'plain', glassV3Corners: 'square' }, 1366, true)
  await denied.page.goto(url + '#/settings')
  await fileInput(denied.page).setInputFiles(await testImage(denied.page))
  await status(denied.page, '浏览器无法使用本机图片存储')
  assert.equal(await setting(denied.page, '背景来源', '素色').getAttribute('aria-pressed'), 'true')
  await button(denied.page, '恢复默认外观').click()
  await denied.page.locator('html[data-shape="electric-v1"]:not([data-ui]):not([data-glass-v3-corners])').waitFor()
  assert.equal((await preference(denied.page)).glassV3Corners, 'round')
  await denied.context.close()
  assert.deepEqual(errors, [])
  console.log('Glass V2 and V3 passed corner preferences, first paint and cross-tab sync, independent tuning, local wallpaper lifecycle and responsive layouts')
} finally {
  await browser.close()
  await server.close()
}
