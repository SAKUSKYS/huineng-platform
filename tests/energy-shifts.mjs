import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { chooseField } from './select-fields.mjs'

const server = await createServer({ cacheDir: 'node_modules/.vite-energy-shifts', server: { host: '127.0.0.1', port: 0, hmr: false, fs: { allow: [process.cwd()] } } })
const room = JSON.parse(await readFile('projects/power-room/project.json', 'utf8'))
const now = Date.parse('2026-12-21T04:30:00+08:00')
const start = Date.parse('2026-12-20T06:00:00+08:00')
const points = ['in1.p', 'out1.p'].map((id, index) => ({ id, device: index ? '动力回路' : '进线总表', name: '有功功率', unit: 'kW', value: 18, time: now, quality: 'good' }))
const samples = Array.from({ length: 2017 }, (_, index) => {
  const time = now - (2016 - index) * 300000
  return { time, value: time >= start ? 18 : 12 }
})
const screenshots = process.env.HUINENG_TEST_SCREENSHOTS
const errors = []
let browser
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'msedge' })
  for (const distribution of [false, true]) {
    const page = await browser.newPage({ viewport: { width: distribution ? 390 : 1366, height: 844 }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
    page.setDefaultTimeout(7000)
    await page.clock.setFixedTime(now)
    page.on('pageerror', error => errors.push(error.message))
    if (distribution) {
      await page.addInitScript(() => localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode: 'light', shape: 'flat', accent: 'blue' })))
      await page.route(origin, async route => {
        const response = await route.fetch()
        const body = (await response.text()).replace(/<script id="project-modules"[^>]*>[\s\S]*?<\/script>/,
          '<script id="project-modules" type="application/json">' + JSON.stringify(room) + '</script>')
        return route.fulfill({ response, body })
      })
    }
    const calls = []
    await page.route('**/api/**', route => {
      const url = new URL(route.request().url())
      if (url.pathname === '/api/session') return route.fulfill({ json: { mode: 'demo', user: null } })
      if (url.pathname === '/api/telemetry') return route.fulfill({ json: { timestamp: now, scenario: 'normal', points } })
      if (url.pathname !== '/api/history') return route.fulfill({ json: {} })
      const point = url.searchParams.get('point')
      calls.push([point, url.searchParams.get('resolution')])
      return route.fulfill({ json: { point, unit: 'kW', source: 'simulation', samples, stepMs: 300000 } })
    })
    await page.goto(origin + '#/energy?tab=shifts&point=out1.p')
    if (distribution) assert.equal(JSON.parse(await page.locator('#project-modules').textContent()).profile, 'distribution')
    const main = page.locator('.shift-page')
    const button = name => main.getByRole('button', { name, exact: true })
    const rows = main.locator('tbody tr')
    const capture = async view => {
      assert.equal(await main.evaluate(node => node.scrollWidth - node.clientWidth), 0)
      if (screenshots) await page.screenshot({ path: join(screenshots, 'energy-' + view + '-' + (distribution ? 'room' : 'enterprise') + '.png') })
    }
    await rows.first().waitFor()
    assert.equal(await rows.count(), 3)
    assert.match(await rows.last().innerText(), /次日 06:00/)
    assert.deepEqual(calls, [['out1.p', '5m']])
    await capture('shifts')
    await button('甲班偏差分析').click()
    await main.locator('.shift-list').waitFor()
    assert.equal(await rows.count(), 8)
    await main.getByLabel('仅看超耗').check()
    assert.match(await rows.first().innerText(), /超耗/)
    const csv = page.waitForEvent('download')
    await button('导出 CSV').click()
    const text = await readFile(await (await csv).path(), 'utf8')
    assert.match(text, /共同覆盖/)
    assert.match(text, /动力回路/)
    assert.equal(text.trim().split('\n').length, 9)
    await capture('deviation')
    await button('诊断').first().click()
    await main.locator('.shift-detail').waitFor()
    assert.equal(await rows.count(), 4)
    await capture('diagnosis')
    await main.getByLabel('复核说明').fill('核对排产记录')
    await button('记录复核').click()
    await main.getByText('核对排产记录', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await button('排班与基准').click()
    await chooseField(main, '班次数', '2')
    await chooseField(main, '用电基准', 'target')
    await main.getByLabel('目标 kW').fill('30')
    await button('应用设置').click()
    await main.getByText('目标 30 kW · 超耗阈值 5%', { exact: true }).waitFor()
    await page.reload()
    await button('复核记录 (1)').waitFor()
    await main.getByRole('link', { name: '班组能耗' }).click()
    await main.locator('.shift-plot').waitFor()
    assert.equal(await rows.count(), 2)
    await chooseField(main, '计量回路', 'in1.p')
    await rows.nth(2).waitFor()
    await main.getByRole('link', { name: '能效对标' }).click()
    await page.locator('.energy-benchmark').waitFor()
    await page.locator('.benchmark-view-tabs').getByText('回路用能').click()
    await page.locator('.energy-analysis').waitFor()
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('Energy shifts • both profiles, assignment, comparison, drilldown, CSV, local reviews and circuit isolation passed')
} finally {
  await browser?.close()
  await server.close()
}
