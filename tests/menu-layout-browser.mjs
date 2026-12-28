import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const dist = process.env.HUINENG_TEST_DIST
const server = await createServer({
  configFile: dist ? false : fileURLToPath(new URL('../vite.config.ts', import.meta.url)), root: dist,
  cacheDir: fileURLToPath(new URL('../.qa/menu-layout-cache', import.meta.url)),
  server: { host:'127.0.0.1', port:0, hmr:false },
})
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
    ? { executablePath:process.env.HUINENG_TEST_BROWSER } : { channel:'msedge' })
  const page = await browser.newPage({ viewport:{width:1893,height:910}, reducedMotion:'reduce', serviceWorkers:'block' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(10000)
  await page.route('**/*', route => {
    const req = route.request(), path = new URL(req.url()).pathname
    if (!req.url().startsWith(base)) return route.abort()
    if (!path.startsWith('/api/')) return route.continue()
    if (req.method() !== 'GET') errors.push(req.method() + ' ' + path)
    if (path === '/api/session') return route.fulfill({ json:{ mode:'demo', user:null } })
    if (path === '/api/telemetry') return route.fulfill({ json:{ timestamp:Date.now(), points:[] } })
    return route.fulfill({ json:{ events:[] } })
  })

  const menu = page.getByRole('region', { name:'左栏菜单' })
  const nav = page.getByRole('navigation', { name:'业务导航' })
  const click = name => menu.getByRole('button', { name, exact:true }).click()
  const group = id => menu.locator('[data-menu-group="' + id + '"]')
  const row = id => menu.locator('[data-menu-page="' + id + '"]')
  const rename = async (original, name) => {
    await click('重命名' + original)
    const input = menu.getByRole('textbox')
    await input.fill(name)
    await input.press('Enter')
  }
  const reload = async () => { await click('应用菜单'); await page.reload(); await menu.waitFor() }
  await page.goto(base + '#/settings?tab=menu')
  await group('monitor').locator('.menu-pick').click()
  for (const [width,height] of [[1893,910], [2560,1440]]) {
    await page.setViewportSize({width,height})
    const name = row('points').locator('.entry-name label')
    const toggle = row('points').getByRole('checkbox')
    const box = await toggle.boundingBox()
    const gap = (await name.boundingBox()).x - box.x - box.width
    assert.ok(gap >= 0 && gap <= 32)
    await name.click()
    assert.equal(await toggle.isChecked(), false)
    await name.click()
    assert.equal(await toggle.isChecked(), true)
    const first = menu.locator('.page-row').first(), last = menu.locator('.page-row').last()
    assert.ok((await first.boundingBox()).x < (await last.boundingBox()).x)
    const id = await first.getAttribute('data-menu-page')
    await first.locator('.menu-grip').dragTo(last)
    assert.equal(await last.getAttribute('data-menu-page'), id)
    await click('撤销更改')
  }
  await page.setViewportSize({width:1366,height:850})
  await click('用能与碳排')
  await rename('企业总览', '站点首页')
  await rename('用能与碳排', '能效管理')
  await rename('分时电费', '电价核算')
  await click('上移用能与碳排')
  await click('上移分时电费')
  assert.equal(await menu.locator('[data-menu-group]').nth(1).getAttribute('data-menu-group'), 'resource')
  assert.equal(await menu.locator('.page-row').nth(2).getAttribute('data-menu-page'), 'tariffs')
  await group('resource').locator('.menu-grip').dragTo(group('monitor'))
  await row('tariffs').locator('.menu-grip').dragTo(row('energy'))
  const search = menu.getByRole('searchbox', { name:'搜索菜单' })
  for (const text of ['分时电费','电价核算','用能与碳排','能效管理']) {
    await search.fill(text)
    await row('tariffs').getByRole('checkbox', { name:'电价核算' }).waitFor()
    assert.equal(await row('points').count(), 0)
  }
  await search.fill('')
  await click('光储与微网')
  await click('全部隐藏')
  assert.equal(await menu.locator('.page-row input:checked').count(), 0)
  assert.equal(await nav.locator('.nav-home').innerText(), '企业总览', '草稿不应立即影响侧栏')
  await reload()
  assert.equal(await nav.locator('.nav-home').innerText(), '站点首页')
  assert.equal(await nav.locator('.nav-group-toggle').first().innerText(), '能效管理')
  assert.equal(await nav.locator('#platform-group-renewable').count(), 0)
  await nav.getByRole('button', { name:'能效管理' }).click()
  assert.equal(await nav.locator('#platform-group-resource a').first().getAttribute('href'), '#/tariffs')
  const lookup = nav.getByLabel('搜索菜单')
  for (const text of ['分时电费','电价核算','用能与碳排']) {
    await lookup.fill(text)
    await nav.locator('#platform-group-resource').getByRole('link', { name:'电价核算' }).waitFor()
  }
  await lookup.fill('')
  await click('恢复默认')
  await click('撤销更改')
  await click('能效管理')
  assert.equal(await menu.locator('.page-row').first().getAttribute('data-menu-page'), 'tariffs')
  await click('光储与微网')
  await click('全部显示')
  assert.equal(await menu.locator('.page-row input:not(:checked)').count(), 0)
  await reload()
  await nav.getByRole('button', { name:'光储与微网' }).waitFor()
  await page.setViewportSize({ width:320, height:844 })
  await click('能效管理')
  await click('下移分时电费')
  assert.equal(await menu.locator('.page-row').nth(1).getAttribute('data-menu-page'), 'tariffs')
  assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
  await click('恢复默认')
  await reload()
  await click('用能与碳排')
  assert.equal(await menu.locator('.page-row').first().getAttribute('data-menu-page'), 'energy')
  await row('tariffs').getByRole('checkbox', { name:'分时电费' }).waitFor()
  assert.deepEqual(errors, [])
  console.log('通过菜单改名、排序、搜索、整组显隐、保存重载、撤销、重置和窄屏回归。')
} finally {
  await browser?.close()
  await server.close()
}
