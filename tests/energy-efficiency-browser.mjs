import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { chooseField } from './select-fields.mjs'

const server = await createServer({ cacheDir: 'node_modules/.vite-efficiency',
  server: { host: '127.0.0.1', port: 0, hmr: false, fs: { allow: [process.cwd()] } } })
const now = Date.parse('2026-12-21T10:00:00+08:00')
const points = ['变压器进线', '空调回路'].map((device, i) => ({ id: i ? 'out1.p' : 'in1.p', device,
  name: '有功功率', unit: 'kW', value: i ? 10 : 30, time: now, quality: 'good' }))
const official = { mode: 'authenticated', user: { id: 'employee', name: '操作员', permissions: ['analysis.view'],
  siteScope: ['@current-station'], administrator: false, mustChangePassword: false } }
const exact = name => ({ name, exact: true })
const errors = []
let browser
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel:'msedge' })
  for (const formal of [true, false]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, timezoneId:'America/Los_Angeles', reducedMotion:'reduce' })
    page.setDefaultTimeout(7500)
    page.on('pageerror', error => errors.push(error.message))
    await page.clock.setFixedTime(now)
    if (!formal) await page.addInitScript(() =>
      localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode:'light', shape:'flat', accent:'blue' })))
    const records = new Map(points.map(p => [p.id, { siteId: '@current-station', revision: 0, value: null }]))
    let fail = false, calls = 0
    await page.route('**/api/**', route => {
      const { pathname, searchParams } = new URL(route.request().url())
      if (pathname === '/api/session') return route.fulfill({ json: formal ? official : { mode: 'demo' } })
      if (pathname === '/api/telemetry') return route.fulfill({ json: { timestamp: now, points } })
      if (pathname === '/api/analysis/efficiency') {
        assert.equal(formal, true)
        assert.equal(route.request().headers()['x-analysis-account'], official.user.id)
        const write = route.request().method() === 'POST' && route.request().postDataJSON()
        const record = records.get(write ? write.point : searchParams.get('point'))
        if (write) {
          assert.equal(write.siteId, record.siteId)
          if (record.revision !== write.revision) return route.fulfill({ status: 409, json: { error: '版本冲突' } })
          record.revision++
          record.value = write.value
        }
        return route.fulfill({ json: record })
      }
      if (pathname !== '/api/history') return route.fulfill({ json:{} })
      if (fail) return route.fulfill({ status: 503, json:{} })
      calls++
      assert.equal(searchParams.get('resolution'), '5m')
      assert.equal(searchParams.get('hours'), '168')
      const point = searchParams.get('point')
      const samples = Array.from({length:2017}, (_, i) => {
        const time = now - (2016 - i) * 300000
        return { time, value: point === 'out1.p' ? 10 : time < now-34*3600000 ? 42 : 30,
          backfilled: i === 1900, breakBefore: point === 'out1.p' && i === 1860 }
      })
      return route.fulfill({ json: { point, source:'ingest', gatewayId:'feed', unit:'kW', stepMs:300000, samples } })
    })
    await page.goto(origin + '#/energy?view=efficiency')
    const main = page.locator('.efficiency-page')
    const dialog = page.getByRole('dialog')
    const button = name => main.getByRole('button', exact(name))
    const press = name => dialog.getByRole('button', exact(name)).click()
    await button('设置预算').click()
    await dialog.getByLabel('24 小时预算（kWh）').fill('-1')
    await press('保存')
    await dialog.getByText(/预算须为正数/).waitFor()
    await dialog.getByLabel('24 小时预算（kWh）').fill('650')
    await dialog.getByLabel('168 小时预算（kWh）').fill('7800')
    await press('保存')
    await main.getByText('预算已更新').waitFor()
    await main.getByText('超出 70.0 kWh').waitFor()
    await button('新增项目').click()
    await dialog.getByLabel('项目名称').fill('冷却塔节能改造')
    await dialog.getByLabel('电价（元/kWh）').fill('0.65')
    await chooseField(dialog, '基准日', {label:'2026-12-18'})
    await press('保存')
    await main.getByText('项目已保存').waitFor()
    await main.getByText('基准 2026-12-18').waitFor()
    assert.equal(await main.locator('.eff-chart button').count(), 24)
    assert.match(await main.locator('.eff-numbers').innerText(), /288\.0.*187\.2/s)
    assert.equal(calls, 1)
    const save = page.waitForEvent('download')
    await button('导出 CSV').click()
    const csv = await readFile(await (await save).path(), 'utf8')
    assert.match(csv, /冷却塔节能改造.*2026-12-18.*2026-12-20.*187.2/s)
    for (const width of formal ? [1440, 1024, 800] : [390, 320]) {
      await page.setViewportSize({ width, height: 960 })
      await page.waitForTimeout(100)
      const dir = process.env.HUINENG_TEST_SCREENSHOTS
      if (dir) await page.screenshot({ path: join(dir, 'efficiency-' + width + '.png') })
      const overflow = await main.evaluate(node => [node, document.documentElement, ...node.querySelectorAll('.business-surface,.eff-grid,.eff-budgets')]
        .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => [el.className, el.scrollWidth, el.clientWidth]))
      assert.deepEqual(overflow, [], 'width ' + width)
    }
    await page.reload()
    await button('冷却塔节能改造').click()
    await main.getByText('基准 2026-12-18').waitFor()
    await chooseField(main, '计量回路', 'out1.p')
    await main.getByText('本回路暂无节能项目').waitFor()
    await main.getByText('仅比较共同观测时段', { exact: false }).waitFor()
    await chooseField(main, '计量回路', 'in1.p')
    await button('编辑 冷却塔节能改造').click()
    await dialog.getByLabel('项目名称').fill('冷却塔单元')
    if (formal) records.get('in1.p').revision++
    await press('保存')
    if (formal) {
      await dialog.getByText('其他终端已更新，请重新读取').waitFor()
      await press('取消')
      await button('重新读取').click()
    }
    await button('删除 ' + (formal ? '冷却塔节能改造' : '冷却塔单元')).click()
    await press('确认删除')
    await main.getByText('本回路暂无节能项目').waitFor()
    fail = true
    await button('刷新').click()
    await main.getByText('刷新失败 · 保留上次快照').waitFor()
    assert.ok(await button('导出 CSV').isDisabled())
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('Budget and energy project controls, coverage, reload, account conflicts, CSV, outages, 320–1440px passed.')
} finally {
  await browser?.close()
  await server.close()
}
