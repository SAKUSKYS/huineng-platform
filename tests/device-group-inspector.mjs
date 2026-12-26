import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const dist = resolve(process.env.HUINENG_TEST_DIST || 'dist')
const screen = process.env.HUINENG_TEST_SCREENSHOTS
const url = 'http://device-groups.localhost/'
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const time = Date.now()
const points = Array.from({ length: 22 }, (_, i) => [
  { id: 'out' + (i + 1) + '.p', name: '有功功率', unit: 'kW' },
  { id: 'out' + (i + 1) + '.i', name: '电流', unit: 'A' },
].map(entry => ({ ...entry, device: '出线回路 ' + (i + 1), quality: 'good', time, value: 12 + i }))).flat()
for (let n = 1; n <= 16; n++) {
  points.push({ id: 'out11.u' + n, name: '电压 ' + n, unit: 'V', device: '出线回路 11', quality: 'good', time, value: 220 })
}
const errors = []
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const request = route.request()
    if (!request.url().startsWith(url)) return route.abort()
    const { pathname, searchParams } = new URL(request.url())
    if (pathname === '/api/session') return route.fulfill({ json: { mode: 'demo', user: null } })
    if (pathname === '/api/telemetry') return route.fulfill({ json: { timestamp: time, scenario: 'normal', points } })
    if (pathname === '/api/history') return route.fulfill({ json: {
      point: searchParams.get('point'), unit: 'kW', samples: [{ time: time - 60000, value: 21 }, { time, value: 22 }],
    } })
    if (pathname.startsWith('/api/')) return route.fulfill({ json: { events: [] } })
    const asset = resolve(dist, pathname === '/' ? 'index.html' : '.' + decodeURIComponent(pathname))
    if (!asset.startsWith(dist + sep)) return route.abort()
    return route.fulfill({ path: asset })
  })
  const main = page.locator('.dg-page')
  const inspector = page.locator('.dg-inspector')
  const row = main.locator('.dg-table tbody tr').nth(10)
  const name = row.locator('.dg-device')
  const button = name => inspector.getByRole('button', { name, exact: true })
  for (const width of [1366, 390, 1600]) {
    const compact = width < 1481
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 })
    await page.goto(url + '#/device-groups')
    if (width !== 1366) await page.reload()
    await name.waitFor()
    await main.getByRole('searchbox').fill('回路')
    await row.getByRole('checkbox').check()
    await name.evaluate(el => el.scrollIntoView({ block: 'center' }))
    if (width === 1366) await name.evaluate(el => { el.closest('main').scrollTop += el.getBoundingClientRect().y - 718 })
    const before = await name.boundingBox()
    if (width === 1366) assert.ok(Math.abs(before.y - 718) < 2)
    const originalY = await main.evaluate(el => el.scrollTop)
    await name.click()
    await inspector.waitFor()
    assert.equal(await inspector.locator('h3').innerText(), await name.innerText())
    if (compact) {
      assert.ok(await inspector.evaluate(el => el.matches('dialog:modal')))
      assert.ok((await inspector.boundingBox()).height < page.viewportSize().height)
      assert.equal((await name.boundingBox()).y, before.y)
      assert.equal(await main.evaluate(el => el.scrollTop), originalY)
    } else {
      assert.ok((await inspector.boundingBox()).x >= (await main.locator('.dg-list').boundingBox()).x + (await main.locator('.dg-list').boundingBox()).width)
    }
    if (screen) await page.screenshot({ path: join(screen, 'device-' + width + '.png') })
    await button('趋势').click()
    await chooseField(inspector, '趋势时间范围', '24')
    await button('告警').click()
    await button('实时属性').click()
    await button(compact ? '返回列表' : '关闭设备监测').click()
    await inspector.waitFor({ state: 'detached' })
    assert.equal(await main.getByRole('searchbox').inputValue(), '回路')
    assert.ok(await row.getByRole('checkbox').isChecked())
    assert.ok(await name.evaluate(el => document.activeElement === el))
    if (compact) {
      assert.equal((await name.boundingBox()).y, before.y)
      assert.equal(await main.evaluate(el => el.scrollTop), originalY)
      await name.click()
      await inspector.waitFor()
      await page.keyboard.press('Escape')
      await inspector.waitFor({ state: 'detached' })
    }
    assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  }
  await name.click()
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.locator('dialog.dg-inspector[open]').waitFor()
  await page.mouse.click(60, 300)
  await inspector.waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  console.log('Device inspector: mobile, 1366 and 1600, focus/scroll, tabs, keyboard close, backdrop and resizing passed.')
} finally { await browser.close() }
