import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { chromium } from 'playwright-core'

const dist = resolve(process.env.HUINENG_TEST_DIST || 'dist')
const screen = process.env.HUINENG_TEST_SCREENSHOTS
const html = await readFile(join(dist, 'index.html'), 'utf8')
const profile = JSON.parse(await readFile('projects/solar-station/project.json', 'utf8'))
const specialist = html.replace(/(<script id="project-modules"[^>]*>).*?(<\/script>)/, (_, before, after) =>
  before + JSON.stringify({ home: profile.home, modules: profile.modules, profile: profile.profile, name: profile.name }) + after)
assert.notEqual(specialist, html)
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const origin = 'http://solar-settings.localhost/'
const errors = []
const timestamp = Date.parse('2026-12-19T12:00:00+08:00')
let mode = 'simulation'
let id = 'room-1'
let user = 'u1'
let legacy = false
let fullHistory = false
let permissions = ['analysis.view', 'monitor.view']
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 820 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(5500)
  page.on('pageerror', e => errors.push(e.message))
  await page.clock.setFixedTime(timestamp)
  await page.route('**/*', route => {
    const req = route.request()
    const { pathname, searchParams } = new URL(req.url())
    if (!req.url().startsWith(origin) || req.method() !== 'GET') {
      errors.push(req.method() + ' ' + req.url())
      return route.abort()
    }
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: legacy ? html : specialist })
    if (pathname === '/api/session') return route.fulfill({ json: legacy ? { mode: 'demo', user: null } : {
      mode: 'authenticated', user: { id: user, username: user, name: '光伏测试', permissions, administrator: false, siteScope: ['@current-station'] },
    } })
    if (pathname === '/api/telemetry') return route.fulfill({ json: {
      timestamp, scenario: 'normal', points: [], site: { instanceId: 'instance-a', id, projectId: 'rooftop', name: '屋顶光伏' },
      delivery: legacy ? undefined : { mode, gatewayId: 'pv-test', connected: true, sentAt: timestamp, staleMs: 60000, intervalMs: 2000 },
    } })
    if (pathname === '/api/history') {
      const point = searchParams.get('point')
      const value = { 'pv1.p': 80, 'pv1.pdc': 90, 'pv1.irr': 500 }[point]
      const steps = fullHistory ? 288 : 144
      const samples = Array.from({ length: steps + 1 }, (_, n) => ({ time: timestamp - (steps - n) * 300000, value }))
      return route.fulfill({ json: { source: mode, point, unit: point === 'pv1.irr' ? 'W/m²' : 'kW', stepMs: 300000, samples, transport: 'push' } })
    }
    if (pathname.startsWith('/api/')) return route.fulfill({ json: { status: 'unconfigured' } })
    const asset = resolve(dist, '.' + decodeURIComponent(pathname))
    if (!asset.startsWith(dist + sep)) return route.abort()
    return route.fulfill({ path: asset })
  })
  const form = page.locator('form.solar-settings')
  const field = (scope, name) => scope.getByRole('spinbutton', { name })
  const button = name => form.getByRole('button', { name, exact: true })
  const link = name => form.getByRole('link', { name, exact: true })
  const save = async () => {
    await button('保存设置').click()
    await form.getByText('已保存到当前浏览器').waitFor()
  }
  async function open() {
    await page.goto(origin + '#/settings?tab=solar')
    await page.reload()
    await form.waitFor()
  }
  const snap = async name => { if (screen) await page.screenshot({ path: join(screen, 'solar-settings-' + name + '.png') }) }
  await open()
  assert.equal(await field(form, '直流装机').inputValue(), '410')
  assert.ok(await field(form, '直流装机').evaluate(el => el.readOnly))
  await button('读取近 24 小时').click()
  await form.getByText(/共同覆盖 50%/).waitFor()
  assert.equal(await button('采用读数').count(), 0)
  fullHistory = true
  await button('读取近 24 小时').click()
  await button('采用读数').click()
  assert.equal(await field(form, '峰值日照').inputValue(), '12')
  assert.equal(await field(form, '性能比').inputValue(), '39.02')
  await button('撤销更改').click()
  fullHistory = false
  await field(form, '峰值日照').fill('25')
  assert.ok(await button('保存设置').isDisabled())
  await field(form, '峰值日照').fill('4')
  await field(form, '性能比').fill('80')
  await field(form, '综合电价').fill('0.5')
  await form.getByText('有未保存的更改').waitFor()
  assert.match(await form.locator('section').innerText(), /1,312\s*kWh/)
  assert.match(await form.locator('section').innerText(), /656\s*元/)
  await save()
  await snap('gateway')
  await link('光伏分析').click()
  const plan = page.locator('.pv-plan')
  await plan.getByText('656 元', { exact: true }).waitFor()
  await plan.getByText('480 元', { exact: true }).waitFor()
  await field(plan, '综合电价').fill('1')
  await page.locator('main.solar-workspace').getByRole('link', { name: '光伏监控' }).click()
  assert.equal(await field(plan, '综合电价').inputValue(), '0.5')
  await plan.getByText('656 元', { exact: true }).waitFor()
  id = 'room-2'
  await open()
  assert.equal(await field(form, '综合电价').inputValue(), '')
  id = 'room-1'
  user = 'u2'
  await open()
  assert.equal(await field(form, '综合电价').inputValue(), '')
  user = 'u1'
  mode = 'ingest'
  await open()
  assert.equal(await field(form, '直流装机').inputValue(), '')
  assert.equal(await field(form, '综合电价').inputValue(), '')
  await field(form, '直流装机').fill('0')
  assert.ok(await button('保存设置').isDisabled())
  await field(form, '直流装机').fill('200')
  await field(form, '综合电价').fill('0')
  await field(form, '峰值日照').fill('2')
  await save()
  await link('光伏分析').click()
  await plan.getByText('320 kWh', { exact: true }).waitFor()
  assert.equal(await field(plan, '综合电价').inputValue(), '0')
  mode = 'simulation'
  await open()
  assert.equal(await field(form, '综合电价').inputValue(), '0.5')
  await button('恢复默认').click()
  await save()
  await open()
  assert.equal(await field(form, '综合电价').inputValue(), '')
  await page.evaluate(() => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('huineng.solar-estimate.')) throw new Error('quota')
      write.call(this, key, value)
    }
  })
  await field(form, '综合电价').fill('0.9')
  await button('保存设置').click()
  await form.getByText(/保存失败/).waitFor()
  await page.reload()
  assert.equal(await field(form, '综合电价').inputValue(), '')
  permissions = ['monitor.view']
  await page.reload()
  await page.locator('main.settings-page').waitFor()
  assert.equal(await form.count(), 0)
  assert.equal(await page.locator('a[href*="settings?tab=solar"]').count(), 0)
  legacy = true
  await open()
  await field(form, '交流额定').fill('88')
  await field(form, '自用电价').fill('1.2')
  await save()
  await snap('legacy')
  await link('方案测算').click()
  assert.equal(await field(page.locator('.solar-scheme-form'), '交流额定').inputValue(), '88')
  await page.getByRole('button', { name: '收益报表', exact: true }).click()
  assert.equal(await field(page.locator('.solar-price-bar'), '自用电价').inputValue(), '1.2')
  await page.setViewportSize({ width: 390, height: 844 })
  await open()
  await snap('mobile')
  assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(errors, [])
  console.log('PV settings passed: values, analysis, monitoring, legacy scheme, source/site/user boundaries, access, quota and mobile.')
} finally { await browser.close() }
