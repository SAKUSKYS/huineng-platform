// Read-only smoke test for both local gateway instances. Set HUINENG_TEST_DIST to serve a private Vite build in Edge.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const build = process.env.HUINENG_TEST_DIST
const capture = process.env.PROJECT_CAPTURES
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  for (const port of [18731, 18741]) {
    const base = 'http://127.0.0.1:' + port
    const room = port === 18741
    const errors = []
    const page = await browser.newPage({ viewport: { width: 1366, height: 840 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => errors.push(error.message))
    const shot = async name => {
      if (capture) await page.screenshot({ path: join(capture, port + '-' + name + '.png') })
    }
    let offline = false
    await page.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== base) return route.abort()
      if (request.method() !== 'GET') {
        errors.push('Unexpected write attempted ' + url.pathname)
        return route.abort()
      }
      if (url.pathname === '/api/telemetry' && offline) {
        const response = await route.fetch()
        const frame = await response.json()
        frame.delivery.connected = false
        frame.scenario = 'offline'
        return route.fulfill({ response, json: frame })
      }
      if (!build || url.pathname.startsWith('/api/')) return route.continue()
      if (url.pathname === '/') {
        const index = await readFile(join(build, 'index.html'), 'utf8')
        const manifest = (await (await route.fetch()).text()).match(/<script id="project-modules".*?<\/script>/s)[0]
        return route.fulfill({ contentType: 'text/html', body: index.replace(/<script id="project-modules".*?<\/script>/s, manifest) })
      }
      return route.fulfill({ path: join(build, url.pathname.slice(1)) })
    })
    const go = query => page.goto(base + '/#/station-monitoring' + query)
    const button = name => page.getByRole('button', { name, exact: true })
    const select = id => page.locator('[data-cabinet="' + id + '"] button').click()
    const stats = page.getByRole('region', { name: '趋势极值统计' })
    const plotted = id => page.locator('[data-series="' + id + '"] path').first().waitFor({state: 'attached'})
    const overflow = async () => assert.equal(await page.evaluate(() =>
      [...document.querySelectorAll('html,.station-monitoring,.se-device,.se-board')].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className).join(',')), '')
    await go('')
    await plotted('hv-t1.ia')
    assert.equal(await page.locator('[data-cabinet]').count(), 9)
    assert.equal(await stats.locator('tbody tr').count(), 3)
    await overflow()
    await shot('monitor')
    await stats.locator('button').first().click()
    await page.locator('.comparison-reference').waitFor()
    await button('采样明细').click()
    await page.getByRole('region', { name: '采样明细' }).locator('tbody tr').first().waitFor()
    await button('收起明细').click()
    const downloaded = page.waitForEvent('download')
    await button('导出 CSV').click()
    const csv = await readFile(await (await downloaded).path(), 'utf8')
    assert.match(csv, /hv-t1.ia/)
    assert.match(csv, /hv-t1.ic/)
    assert.match(csv, /样本均值/)
    if (!room) await page.getByLabel('临时主变容量').fill('500')
    await chooseField(page, '趋势指标', 'load')
    await plotted('hv-t1.kva')
    await page.getByText('视在功率 ÷ ' + (room ? '630' : '500') + ' kVA').waitFor()
    await select('in1')
    await chooseField(page, '趋势指标', 'vab')
    await plotted('in1.vca')
    await button('1 小时').click()
    await plotted('in1.vbc')
    await select('hv-pt')
    await plotted('hv-pt.uca')
    await chooseField(page, '趋势指标', 'branches')
    await plotted('out1.p')
    assert.equal(await stats.locator('tbody tr').count(), 4)
    await button('全站表格').click()
    assert.equal(await page.locator('.se-wide-table tbody tr').count(), 9)
    await overflow()
    await page.locator('.se-wide-table tbody tr button').last().click()
    await plotted('out4.ia')
    await button('查看离线样例').click()
    await page.locator('[data-monitor-device="transformer"]').waitFor()
    await button('返回站点数据').click()
    await plotted('hv-t1.ia')
    await button('异常记录').click()
    await page.getByRole('heading', { name: '网关仿真告警' }).waitFor()
    await button('电气安全').click()
    await page.getByRole('region', { name: '电气安全读数' }).locator('tbody a').first().click()
    await plotted('hv-in.temp')
    await page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
    await shot('light')
    const cutoff = new Date(Date.now() - 600000 + 8 * 3600000).toISOString().slice(0,16)
    await page.getByLabel('趋势截止时间（北京时间）').fill(cutoff)
    await button('回到最新').waitFor()
    await plotted('hv-in.temp')
    await button('回到最新').click()
    await go('?tab=electrical&device=out2&metric=temp&hours=6')
    await plotted('out2.temp')
    await page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'glass-v2' }))
    await page.setViewportSize({ width: 390, height: 844 })
    await overflow()
    await shot('mobile')
    offline = true
    await page.locator('.se-board').getByText(/采集中断/).waitFor()
    assert.ok((await page.locator('.se-device .station-monitor-reading strong').allInnerTexts()).every(text => text.includes('—')))
    assert.deepEqual(errors, [])
    await page.close()
    console.log(port, 'electrical monitoring passed')
  }
} finally {
  await browser.close()
}
