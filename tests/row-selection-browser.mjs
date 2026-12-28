// Run with node tests/row-selection-browser.mjs. All API responses are local fixtures.
import assert from 'node:assert/strict'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false, root: 'projects/enterprise-demo', publicDir: '../../public', plugins: [vue()],
  cacheDir: '../../node_modules/.vite-row-selection', optimizeDeps: { entries: ['index.html'] },
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, fs: { allow: [process.cwd()] } },
})
let browser
try {
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  browser = await chromium.launch({ channel: process.env.HUINENG_TEST_BROWSER_CHANNEL || 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1680, height: 930 }, reducedMotion: 'reduce', hasTouch: true })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const timestamp = Date.now()
  const points = [
    ['in1.p', '1号进线', '有功功率', 'kW'], ['out1.s', '2号出线', '开关状态', ''],
    ['out1.p', '2号出线', '有功功率', 'kW'], ['out1.i', '2号出线', '电流', 'A'],
    ['out2.f', '3号出线', '频率', 'Hz'],
  ].map(([id, device, name, unit]) => ({ id, device, name, unit, value: 1, time: timestamp, quality: 'good' }))
  const delivery = { mode: 'simulation', connected: true, sentAt: timestamp, gatewayId: 'demo-gateway' }
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/api/session') return route.fulfill({ json: { mode: 'demo', user: null } })
    if (url.pathname === '/api/telemetry') return route.fulfill({ json: { timestamp, points, delivery, scenario: 'normal' } })
    if (url.pathname === '/api/history') {
      const point = url.searchParams.get('point')
      return route.fulfill({ json: {
        point, unit: points.find(p => p.id === point)?.unit, source: 'simulation',
        samples: [{ time: timestamp - 60000, value: 2 }, { time: timestamp, value: 1 }], stepMs: 300000,
      } })
    }
    return route.fulfill({ json: { events: [] } })
  })

  const go = path => page.goto(origin + '/#/' + path)
  const device = code => page.locator('.device-table [data-device="' + code + '"]')
  const point = id => page.locator('[data-runtime-point="' + id + '"]')
  const expectPoint = async id => assert.equal(await page.locator('.probe-title span').innerText(), id)
  await go('devices')
  const row = device('out1')
  const status = row.locator('.device-quality')
  await expectPoint('in1.p')
  await page.locator('html[data-theme="dark"][data-shape="electric-v1"][data-accent="blue"]').waitFor()
  const labels = page.getByRole('button', { name: '设备标签', exact: true })
  const favorites = page.getByRole('button', { name: '仅看星标', exact: true })
  const actionStyle = button => button.evaluate(el => {
    const css = getComputedStyle(el)
    return [css.backgroundColor, css.color, css.borderColor, css.borderStyle, css.borderRadius, css.gap, css.minHeight]
  })
  for (const size of [{ width: 1893, height: 910 }, { width: 2560, height: 1440 }]) {
    await page.setViewportSize(size)
    assert.deepEqual(await actionStyle(labels), await actionStyle(favorites))
    const box = await labels.boundingBox()
    const icon = await labels.locator('svg').boundingBox()
    assert.ok(box.height >= 36 && box.x + box.width <= size.width)
    assert.ok(Math.abs(box.y + box.height / 2 - icon.y - icon.height / 2) <= 1)
  }
  await page.setViewportSize({ width: 1680, height: 930 })
  const idle = await actionStyle(labels)
  await labels.hover()
  assert.notDeepEqual(await actionStyle(labels), idle)
  const search = page.getByRole('searchbox', { name: '搜索设备' })
  await search.focus()
  await page.keyboard.press('Shift+Tab')
  assert.ok(await labels.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle === 'solid'))
  await search.fill('no-matching-device')
  assert.ok(await labels.isDisabled())
  assert.ok(await labels.evaluate(el => Number(getComputedStyle(el).opacity) < 1))
  await search.clear()
  assert.ok(await labels.isEnabled())
  assert.equal(await status.evaluate(el => getComputedStyle(el).cursor), 'pointer')
  await status.click({ position: { x: 2, y: 3 } })
  await expectPoint('out1.p')
  assert.ok(await row.evaluate(el => el.classList.contains('focused')))
  await row.locator('.quick-values button').nth(1).locator('b').click()
  await expectPoint('out1.i')
  await row.locator('.device-switch button').press('Enter')
  await expectPoint('out1.s')
  await row.locator('.device-star svg').click()
  assert.equal(await row.locator('.device-star').getAttribute('aria-pressed'), 'true')
  await expectPoint('out1.s')
  await status.click({ modifiers: ['Shift'] })
  await expectPoint('out1.s')
  const sample = row.locator('td.device-sample span')
  const box = await sample.boundingBox()
  await page.mouse.move(box.x + 1, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 45, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
  assert.ok(await page.evaluate(() => getSelection().toString().length > 0))
  await expectPoint('out1.s')
  await page.evaluate(() => getSelection().removeAllRanges())
  await sample.click()
  await expectPoint('out1.p')
  await device('out2').locator('.device-status').click()
  await expectPoint('out2.f')
  await page.locator('.probe-close').click()
  await row.locator('.device-identity small').click()
  await expectPoint('out1.p')
  await row.locator('.device-identity a strong').click()
  await page.waitForURL('**/#/device?device=out1*')

  await go('points')
  await point('out1.i').locator('.measure-value').click()
  await expectPoint('out1.i')
  await point('in1.p').locator('.pick-point').press('Space')
  await expectPoint('in1.p')
  await go('device-groups')
  const group = page.locator('.dg-table [data-device="out1"]')
  await group.getByRole('checkbox').check()
  assert.equal(await page.locator('.dg-inspector').count(), 0)
  await group.locator('.dg-online').click()
  assert.equal(await page.locator('.dg-inspector h3').innerText(), '2号出线')
  assert.ok(await group.getByRole('checkbox').isChecked())

  await go('station-monitoring?mode=replay')
  const monitor = page.locator('[data-monitor-device]').nth(1)
  await monitor.locator('td').last().click()
  assert.equal(await monitor.getAttribute('data-selected'), 'true')
  await go('station-monitoring')
  await page.locator('[data-cabinet="out1"] td').first().click()
  await page.locator('[data-cabinet="out1"][data-selected="true"]').waitFor()
  await page.getByRole('button', { name: '全站表格' }).click()
  await page.locator('.se-wide-table tbody tr').filter({ hasText: '1号进线' }).locator('td').first().click()
  await page.locator('[data-cabinet="in1"][data-selected="true"]').waitFor()
  await page.getByRole('button', { name: '采样明细' }).click()
  const history = page.locator('.eh-detail tbody tr').first()
  await history.locator('td').first().click()
  assert.equal(await history.getAttribute('data-selected'), 'true')
  await history.getByRole('button').click()
  assert.equal(await history.getAttribute('data-selected'), 'false')

  await go('power-quality?mode=replay&tab=events')
  await page.locator('[data-pq-event] td').first().click()
  await page.locator('#pq-panel-trend').waitFor()
  await page.locator('#pq-tab-harmonics').click()
  const harmonic = page.locator('[data-order]').nth(1)
  await harmonic.locator('td').last().click()
  assert.equal(await harmonic.getByRole('button').getAttribute('aria-pressed'), 'true')
  await page.locator('#pq-tab-spectrum').click()
  await page.locator('.pq-spectrum-table summary').click()
  const order = page.locator('.pq-spectrum-table tbody tr').nth(1)
  await order.locator('td').last().click()
  assert.equal(await order.getByRole('button').getAttribute('aria-pressed'), 'true')

  await page.setViewportSize({ width: 390, height: 844 })
  await go('devices')
  await row.locator('.device-status').tap()
  const modal = page.getByRole('dialog', { name: '测点速览' })
  await modal.waitFor()
  await expectPoint('out1.p')
  await page.keyboard.press('Escape')
  await modal.waitFor({ state: 'hidden' })
  await row.locator('.quick-values button').nth(1).tap()
  await expectPoint('out1.i')
  await page.keyboard.press('Escape')
  await modal.waitFor({ state: 'hidden' })
  await go('points')
  await point('out1.s').locator('.point-quality').tap()
  await modal.waitFor()
  await expectPoint('out1.s')
  assert.deepEqual(errors, [])
  console.log('Passed row selection, independent controls, text selection, keyboard and touch checks.')
} finally {
  await browser?.close()
  await server.close()
}
