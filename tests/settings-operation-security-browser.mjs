// Isolated settings UI. All API reads and submissions terminate in the browser fixture.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const output = new URL('../.qa/settings-operation-security/', import.meta.url)
await mkdir(output, { recursive: true })
const dist = process.env.HUINENG_TEST_DIST
const server = await createServer({
  configFile: dist ? false : fileURLToPath(new URL('../vite.config.ts', import.meta.url)), root: dist,
  cacheDir: fileURLToPath(new URL('cache/', output)), server: { host: '127.0.0.1', port: 0, hmr: false },
})
await server.listen()
const base = server.resolvedUrls.local[0]
const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
  ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
const page = await browser.newPage({ viewport: { width: 1893, height: 910 }, serviceWorkers: 'block' })
page.setDefaultTimeout(9000)
const errors = [], submissions = []
page.on('pageerror', e => errors.push(e.message))
const user = { id: 'qa', name: '站点管理员', username: 'qa', administrator: true,
  permissions: ['monitor.view', 'devices.view', 'notifications.manage'], siteScope: 'all', mustChangePassword: false }
const profile = {
  method: 'password', passwordSet: false, canConfigure: true, loginRequired: true, canManage: false,
  phone: '', smsReady: false, templates: { controlSms: { body: '操作验证码' } },
}
let finish
const pending = new Promise(resolve => { finish = resolve })
await page.route('**/*', route => {
  const request = route.request()
  if (!request.url().startsWith(base)) return route.abort()
  const path = new URL(request.url()).pathname
  if (!path.startsWith('/api/')) return route.continue()
  const send = json => route.fulfill({ json })
  if (path === '/api/session') return send(profile.loginRequired
    ? { mode: 'authenticated', user, canSetup: false, csrfToken: 'fixture' }
    : { mode: 'demo', user: null, canSetup: true })
  if (path === '/api/telemetry') return send({ scenario: 'normal', timestamp: Date.now(), points: [] })
  if (path === '/api/alarms') return send({ source: 'simulation', events: [] })
  if (path !== '/api/operation-security') return route.fulfill({ status: 404, json: {} })
  if (request.method() === 'GET') return send(profile)
  submissions.push(request.postDataJSON())
  if (submissions.length === 1) return route.fulfill({ status: 403, json: { error: '登录密码不正确。' } })
  return pending.then(() => send(Object.assign(profile, { passwordSet: true })))
})

const settings = page.locator('.op-settings')
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const popup = settings.locator('dialog.password-dialog')
const field = name => popup.getByLabel(name, { exact: true })
const opener = settings.locator('button[aria-haspopup="dialog"]')
const submit = popup.locator('button[type=submit]')
const fresh = 'fixture-next'
async function open() {
  await opener.click()
  await popup.locator('input:focus').waitFor()
  assert.equal(await popup.evaluate(node => node.matches(':modal')), true)
  assert.equal(await popup.evaluate(node => node.scrollWidth > node.clientWidth), false)
  assert.equal(await popup.locator('input').evaluateAll(nodes => nodes.every(e => e.type === 'password' && !e.value)), true)
}
async function closed() {
  await popup.waitFor({ state: 'detached' })
  assert.ok(await opener.evaluate(node => document.activeElement === node), '关闭后焦点应返回操作密码按钮')
}
async function capture(width) {
  await page.screenshot({ path: fileURLToPath(new URL(width + '.png', output)), animations: 'disabled' })
}
try {
  await page.goto(base + '#/settings?tab=operation-security')
  await page.locator('html[data-shape="electric-v1"]').waitFor()
  await open()
  assert.ok(await field('登录密码').evaluate(e => e === document.activeElement))
  await capture(1893)
  await field('登录密码').fill('fixture-old')
  for (const value of ['short', '        ', 'fixture-old']) {
    await field('新操作密码').fill(value)
    await field('确认操作密码').fill(value)
    assert.ok(await submit.isDisabled())
  }
  await field('新操作密码').fill(fresh)
  await popup.getByText('两次输入不一致').waitFor()
  assert.ok(await submit.isDisabled())
  await page.keyboard.press('Escape')
  await closed()
  await open()
  await field('新操作密码').fill(fresh)
  await button(popup, '取消').click()
  await closed()
  assert.equal(submissions.length, 0)
  await open()
  for (const value of ['fixture-invalid', 'fixture-current']) {
    await field('登录密码').fill(value)
    await field('新操作密码').fill(fresh)
    await field('确认操作密码').fill(fresh)
    const sent = page.waitForRequest(r => r.method() === 'POST' && r.url() === base + 'api/operation-security')
    await submit.click()
    assert.equal((await sent).headers()['x-csrf-token'], 'fixture')
    if (value === 'fixture-invalid') {
      await popup.getByRole('alert').filter({ hasText: '登录密码不正确。' }).waitFor()
      await popup.locator('input:focus').waitFor()
      assert.ok(await popup.locator('input').evaluateAll(nodes => nodes.every(e => !e.value)))
    }
  }
  await page.keyboard.press('Escape')
  assert.ok(await submit.isDisabled())
  assert.ok(await popup.evaluate(e => e.open))
  finish()
  await settings.getByText('操作密码已保存。').waitFor()
  await closed()
  assert.equal(submissions.length, 2)
  assert.deepEqual(submissions[1], { action: 'password', currentPassword: 'fixture-current', newPassword: fresh })
  assert.ok(await page.evaluate(value => !JSON.stringify([localStorage, sessionStorage]).includes(value), fresh))
  await page.setViewportSize({ width: 390, height: 844 })
  await open()
  assert.ok(await field('原操作密码').evaluate(e => e === document.activeElement))
  await capture(390)
  await popup.locator('.ops-dialog-head button').click()
  await closed()
  await button(settings, '绑定手机').click()
  await settings.getByLabel('操作密码', { exact: true }).waitFor()
  assert.equal(await popup.count(), 0)

  Object.assign(profile, { passwordSet: false, loginRequired: false })
  await page.reload()
  await open()
  assert.equal(await popup.locator('input').count(), 2)
  assert.ok(await field('新操作密码').evaluate(e => e === document.activeElement))
  await field('新操作密码').fill(fresh)
  await field('确认操作密码').fill(fresh)
  assert.ok(await submit.isEnabled())
  await page.evaluate(() => { location.hash = '#/settings?tab=menu' })
  await popup.waitFor({ state: 'detached' })
  assert.equal(submissions.length, 2)

  profile.canConfigure = false
  await page.goto(base + '#/settings?tab=operation-security')
  await settings.getByText('当前账号仅可查看本站通知模板。').waitFor()
  assert.equal(await opener.count(), 0)
  assert.deepEqual(errors, [])
  console.log('操作密码弹窗、焦点、校验、提交与权限检查通过')
} finally {
  finish()
  await browser.close()
  await server.close()
}
