import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({ cacheDir: fileURLToPath(new URL('../.qa/station-notifications-cache', import.meta.url)),
  server: { host: '127.0.0.1', port: 0, hmr: false } })
await server.listen()
const base = server.resolvedUrls.local[0]
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await chromium.launch({ executablePath: process.env.HUINENG_TEST_BROWSER || (existsSync(edge) ? edge : undefined) })
const dir = fileURLToPath(new URL('../.qa/station-notifications/', import.meta.url))
const errors = []
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const channel = (page, name) => page.getByRole('group', { name, exact: true })
const settings = (sms = false) => ({ channels: { email: false, sms, wecom: false, dingtalk: false }, levels: [1, 3], includeRecovery: true })
const station = (id, name, sms) => ({ id, name, status: 'online', revision: 2, updatedAt: null, updatedBy: null, settings: settings(sms),
  message: 'must-not-display@example.test' })

async function fixture(enterprise, denied = false) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 820 }, reducedMotion: 'reduce' })
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(6500)
  if (!enterprise) await page.route(base, async route => {
    const response = await route.fetch()
    const body = (await response.text()).replace(/(<script id="project-modules"[^>]*>)([^<]+)/,
      (_, prefix, content) => prefix + JSON.stringify({ ...JSON.parse(content), name: '配电试验站', profile: 'distribution', home: 'overview',
        modules: JSON.parse(content).modules.filter(id => id !== 'project-hub') }))
    await route.fulfill({ response, body })
  })
  const one = station('first', '配电试验站')
  const two = station('second', '光伏试验站', true)
  const locked = { ...station('locked', '储能试验站'), status: 'protected', revision: null, settings: null }
  const sites = enterprise ? [one, two, locked] : [one]
  const calls = []
  let conflict = enterprise
  const flags = { mismatch: false }
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const respond = json => route.fulfill({ json })
    if (path === '/api/session') return respond(denied ? { mode: 'authenticated', user: { id: 'limited', username: 'limited',
      name: '普通账号', permissions: ['alarms.view','notifications.manage'], administrator: false, mustChangePassword: false } }
      : { mode: 'demo', csrfToken: 'test-token', user: null, canSetup: true })
    if (path === '/api/alarms') return respond({ source: 'simulation', events: [] })
    if (path === '/api/telemetry') return respond({ scenario: 'normal', timestamp: Date.now(), points: [] })
    if (path === '/api/notifications/preferences') return respond({ channels: Object.fromEntries(Object.entries(one.settings.channels)
      .map(([id, available]) => [id, { available, enabled: false }])), levels: [1, 3], includeRecovery: true,
      stationSettings: one.settings, effective: settings() })
    if (!path.endsWith('-notifications')) return respond({})
    calls.push({ path, method: request.method(), headers: request.headers(), body: request.postDataJSON() })
    if (request.method() === 'GET') return respond({ sites })
    const body = request.postDataJSON()
    const targets = enterprise ? body.targets : [{ id: one.id, revision: body.revision }]
    return respond({ sites: targets.map(({ id }) => {
      const site = sites.find(s => s.id === id)
      if (!site) return null
      site.revision++
      if (id === 'second' && conflict) {
        conflict = false
        site.settings.levels = [3]
        return { ...site, status: 'conflict' }
      }
      if (!flags.mismatch) site.settings = body.settings
      return { ...site, status: 'saved', updatedBy: enterprise ? 'enterprise' : 'station' }
    }) })
  })
  await page.goto(base + '#/settings?tab=station-notifications')
  await page.getByRole('heading', { level: 1, name: '设置' }).waitFor()
  if (!denied) await page.getByText('配电试验站', { exact: true }).first().waitFor()
  return { page, calls, flags }
}

try {
  await mkdir(dir, { recursive: true })
  const { page, calls, flags } = await fixture(true)
  assert.equal(await page.getByLabel('选择储能试验站').isDisabled(), true)
  await page.getByLabel('全选可配置站点').check()
  await button(channel(page, '邮件'), '开启').click()
  await page.screenshot({ path: dir + 'enterprise.png' })
  await button(page, '预览变更').click()
  await page.getByText('邮件　关闭 → 开启', { exact: true }).first().waitFor()
  assert.equal(calls.length, 1)
  assert.equal(await page.getByText(/must-not-display/).count(), 0)
  await page.screenshot({ path: dir + 'preview.png' })
  await button(page, '确认保存 2 站').click()
  await page.getByText('版本冲突', { exact: true }).waitFor()
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.slice(1).map(call => call.body), [false, true].map((sms, i) => {
    const next = settings(sms)
    next.channels.email = true
    return { targets: [{ id: i ? 'second' : 'first', revision: 2 }], settings: next }
  }))
  await button(page, '预览变更').click()
  await button(page, '确认保存 1 站').click()
  await page.getByText(/保存并核对成功 1 \/ 1/).waitFor()
  assert.deepEqual(calls.at(-1).body.settings.levels, [3])
  assert.deepEqual(calls.at(-1).body.targets, [{ id: 'second', revision: 3 }])
  assert.ok(calls.every(c => c.path === '/api/enterprise-notifications' && c.headers['x-role'] === 'operator'))
  assert.ok(calls.slice(1).every(c => c.headers['x-csrf-token'] === 'test-token'))
  flags.mismatch = true
  await page.getByLabel('选择配电试验站').check()
  await button(channel(page, '邮件'), '关闭').click()
  await button(page, '预览变更').click()
  await page.getByText('将暂停本站全部站外订阅').waitFor()
  await button(page, '确认保存 1 站').click()
  await page.getByText('未能确认', { exact: true }).waitFor()
  assert.ok(await page.getByLabel('选择配电试验站').isDisabled())
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.getByLabel('选择配电试验站').waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  await page.screenshot({ path: dir + 'enterprise-mobile.png' })
  await page.close()

  const single = await fixture(false)
  await single.page.getByRole('heading', { name: '本站告警策略' }).waitFor()
  const delivery = single.page.getByRole('link', { name: '站外通知', exact: true })
  await delivery.click()
  await single.page.getByLabel('接收邮箱').fill('personal@example.test')
  await single.page.goBack()
  await single.page.getByRole('checkbox', { name: '邮件', exact: true }).check()
  await single.page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
  await single.page.screenshot({ path: dir + 'single.png' })
  await button(single.page, '预览变更').click()
  await button(single.page, '确认保存 1 站').click()
  await single.page.getByText('已保存', { exact: true }).waitFor()
  assert.equal(single.calls.length, 2)
  assert.equal(single.calls[1].path, '/api/station-notifications')
  const next = settings()
  next.channels.email = true
  assert.deepEqual(single.calls[1].body, { revision: 2, settings: next })
  await delivery.click()
  await single.page.getByText(/本站允许\s+邮件/).waitFor()
  assert.equal(await single.page.getByLabel('接收邮箱').inputValue(), 'personal@example.test')
  await single.page.close()
  const denied = await fixture(true, true)
  assert.equal(denied.calls.length, 0)
  assert.equal(await denied.page.getByRole('link', { name: /子站告警策略/ }).count(), 0)
  assert.deepEqual(errors, [])
  console.log('站级通知多站、冲突、单站、过滤、越权与回读校验通过')
} finally {
  await browser.close()
  await server.close()
}
