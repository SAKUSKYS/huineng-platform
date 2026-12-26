import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chooseField, selectField } from './select-fields.mjs'

const dist = process.env.HUINENG_TEST_DIST
const server = await createServer({ configFile: false, root: dist, plugins: dist ? [] : [vue()],
  cacheDir: fileURLToPath(new URL('../.qa/settings-alerts-vite-cache/', import.meta.url)),
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/.qa/**'] } },
})
await server.listen()
const base = server.resolvedUrls.local[0]
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await chromium.launch({ executablePath: process.env.HUINENG_TEST_BROWSER || (existsSync(edge) ? edge : undefined), args: ['--mute-audio'] })
const output = new URL('../.qa/settings-alerts/', import.meta.url)
const key = 'huineng.popup-preferences.v1'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const section = (page, name) => page.getByRole('navigation', { name: '设置分区' }).getByRole('link', { name, exact: true })
const stack = page => page.locator('[data-notice-stack]')
const preview = page => stack(page).locator('[data-notice-preview]:not([inert])')
const normal = page => stack(page).locator('[data-notice-alarm="settings-regression"]:not([inert])')
const close = card => card.locator('[data-notice-close]')
const duration = '弹窗停留时间'
const position = '弹窗位置'
const errors = []

async function open({ mobile = false, blocked = false } = {}) {
  const context = await browser.newContext({ viewport: { width: mobile ? 390 : 1366, height: mobile ? 844 : 768 }, reducedMotion: 'reduce' })
  const page = await context.newPage()
  const fixture = { events: [], writes: [], deliveryReads: 0, failDelivery: false, alarmReads: 0 }
  let channels = { email: { available: true, enabled: true, address: 'fixture@example.com' }, sms: { available: false, enabled: false, address: '' },
    wecom: { available: false, enabled: false }, dingtalk: { available: false, enabled: false } }
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(({ key, blocked }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ enabled: true, soundEnabled: false, levels: [1, 2], includeRecovery: false }))
    if (blocked) {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (name, value) {
        if (name === key) throw new DOMException('Blocked storage', 'QuotaExceededError')
        return write.call(this, name, value)
      }
    }
  }, { key, blocked })
  await page.route('**/api/**', route => {
    const request = route.request()
    const address = new URL(request.url())
    assert.equal(address.origin + '/', base)
    if (request.method() !== 'GET') fixture.writes.push([address.pathname, request.postDataJSON()])
    switch (address.pathname) {
      case '/api/session': return route.fulfill({ json: blocked ? { mode: 'authenticated', canSetup: false, user: {
        id: 'limited', username: 'limited', name: '只读账号', administrator: false, permissions: [], siteScope: [], mustChangePassword: false,
      } } : { mode: 'demo', canSetup: true, user: null } })
      case '/api/telemetry': return route.fulfill({ json: { scenario: 'normal', timestamp: Date.now(), points: [] } })
      case '/api/alarms': fixture.alarmReads++; return route.fulfill({ json: { source: 'simulation', events: fixture.events } })
      case '/api/notifications/preferences': {
        if (request.method() === 'GET') fixture.deliveryReads++
        if (fixture.failDelivery) return route.fulfill({ status: 503, json: { error: '订阅服务暂不可用' } })
        const input = request.method() === 'PUT' ? request.postDataJSON() : null
        if (input) channels = Object.fromEntries(Object.entries(input.channels).map(([id, channel]) => [id, { ...channels[id], ...channel }]))
        return route.fulfill({ json: { levels: input?.levels ?? [1, 2, 3], includeRecovery: input?.includeRecovery ?? true, channels } })
      }
      default: return route.fulfill({ json: {} })
    }
  })
  await page.goto(base + '#/settings?tab=alerts')
  await page.getByRole('heading', { name: '本机提醒' }).waitFor()
  return { page, context, fixture }
}

async function save(page) {
  await button(page, '保存本机设置').click()
  await page.getByText('已保存本机设置。', { exact: true }).waitFor()
}

try {
  await mkdir(output, { recursive: true })
  const { page, fixture } = await open()
  assert.equal(await selectField(page, duration).inputValue(), 'auto')
  assert.equal(await selectField(page, position).inputValue(), 'auto')
  assert.equal(await page.getByRole('slider', { name: '提示音音量' }).inputValue(), '100')
  assert.equal(await page.getByRole('checkbox', { name: '恢复事件', exact: true }).isChecked(), false)
  assert.equal(fixture.deliveryReads, 0)
  await page.clock.install()
  await button(page, '试弹普通').click()
  await page.clock.runFor(8000)
  assert.equal(await preview(page).count(), 1)
  await page.clock.runFor(2500)
  await preview(page).waitFor({ state: 'detached' })

  await chooseField(page, duration, '5')
  await chooseField(page, position, 'bottom')
  await page.getByRole('slider', { name: '提示音音量' }).fill('35')
  await button(page, '试弹普通').click()
  assert.equal(await preview(page).count(), 1)
  assert.equal(await preview(page).locator('xpath=ancestor::aside').getAttribute('data-position'), 'bottom')
  await preview(page).hover()
  await page.clock.runFor(6500)
  assert.equal(await preview(page).count(), 1)
  await close(preview(page)).focus()
  await page.mouse.move(3, 3)
  await page.clock.runFor(6500)
  assert.equal(await preview(page).count(), 1)
  await button(page, '试弹紧急').focus()
  await page.clock.runFor(5200)
  await preview(page).waitFor({ state: 'detached' })
  await save(page)
  await page.reload()
  assert.equal(await selectField(page, duration).inputValue(), '5')
  const settings = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), key)
  assert.deepEqual(settings, { enabled: true, soundEnabled: false, levels: [1, 2], includeRecovery: false, duration: '5', position: 'bottom', volume: 35 })

  assert.ok(fixture.alarmReads > 0)
  fixture.events = [{ id: 'settings-regression', pointId: 'in1.p', device: '隔离测试回路', message: '持续时间回归样例',
    level: 2, start: await page.evaluate(() => Date.now()), end: null }]
  await page.clock.runFor(12_100)
  await normal(page).waitFor()
  await button(page, '试弹普通').click()
  await button(page, '试弹严重').click()
  assert.equal(await preview(page).count(), 2)
  assert.equal(await normal(page).count(), 1)
  await page.clock.runFor(5100)
  await normal(page).waitFor({ state: 'detached' })
  assert.equal(fixture.events[0].end, null)
  assert.deepEqual(fixture.writes, [])

  for (const kind of ['紧急', '严重', '普通', '普通', '紧急', '普通']) await button(page, '试弹' + kind).click()
  const queued = page.locator('[data-notice-waiting]')
  const visible = await preview(page).count()
  assert.ok(visible >= 3 && visible < 6)
  assert.match(await queued.innerText(), new RegExp(String(6 - visible)))
  const keys = await preview(page).evaluateAll(els => els.map(el => el.dataset.noticeKey))
  assert.equal(new Set(keys).size, visible)
  await page.screenshot({ path: fileURLToPath(new URL('多条告警.png', output)) })
  await preview(page).first().hover()
  await page.clock.runFor(5100)
  assert.equal(await queued.count(), 0)
  assert.equal(await preview(page).count(), 1 + 6 - visible, '悬停一条不影响其他条目，排队通知显示后才开始计时')
  assert.equal(await preview(page).first().getAttribute('data-notice-key'), keys[0])
  await page.mouse.move(3, 3)
  await page.clock.runFor(5300)
  assert.equal(await preview(page).count(), 0)

  await chooseField(page, duration, 'manual')
  await button(page, '试弹紧急').click()
  await page.clock.runFor(32_000)
  assert.equal(await preview(page).count(), 1)
  await page.screenshot({ path: fileURLToPath(new URL('提醒设置-1366.png', output)) })
  await close(preview(page)).click()
  await preview(page).waitFor({ state: 'detached' })
  await section(page, '站外通知').click()
  assert.equal(await page.getByLabel('接收邮箱').inputValue(), 'fixture@example.com')
  await page.getByLabel('接收邮箱').fill('new@example.com')
  fixture.failDelivery = true
  await button(page, '保存订阅').click()
  await page.getByRole('alert').filter({ hasText: '订阅服务暂不可用' }).waitFor()
  assert.equal(await page.getByLabel('接收邮箱').inputValue(), 'new@example.com')
  fixture.failDelivery = false
  await button(page, '保存订阅').click()
  await page.getByText('已保存订阅设置。', { exact: true }).waitFor()
  assert.deepEqual(Object.keys(fixture.writes.at(-1)[1]).sort(), ['channels', 'includeRecovery', 'levels'])
  await page.goto(base + '#/notifications')
  await page.getByRole('heading', { name: '站外订阅' }).waitFor()

  const limited = await open({ mobile: true, blocked: true })
  assert.equal(await section(limited.page, '站外通知').count(), 0)
  await chooseField(limited.page, duration, '15')
  await button(limited.page, '保存本机设置').click()
  await limited.page.getByRole('alert').filter({ hasText: '浏览器无法保存设置' }).waitFor()
  assert.equal(await button(limited.page, '保存本机设置').isEnabled(), true)
  await limited.page.reload()
  assert.equal(await selectField(limited.page, duration).inputValue(), 'auto')
  assert.equal(await limited.page.evaluate(() => document.documentElement.scrollWidth), 390)
  await limited.page.screenshot({ path: fileURLToPath(new URL('提醒设置-390.png', output)) })
  for (const width of [390, 320]) {
    await limited.page.setViewportSize({ width, height: width === 390 ? 844 : 568 })
    for (const kind of ['紧急', '严重', '普通', '普通']) {
      await button(limited.page, '试弹' + kind).click({ timeout: 1800 })
    }
    const active = preview(limited.page)
    const initial = await active.count()
    assert.equal(initial, 3)
    assert.match(await limited.page.locator('[data-notice-waiting]').innerText(), /1 条/)
    const boxes = await active.evaluateAll(cards => cards.map(card => card.getBoundingClientRect().toJSON()))
    assert.ok(boxes.every((rect, i) => rect.x >= 0 && rect.right <= width && (!i || rect.top > boxes[i - 1].bottom)))
    await limited.page.screenshot({ path: fileURLToPath(new URL('多条试弹-' + width + '.png', output)) })
    for (let n = 0; n < 4; ++n) await close(active.first()).click()
    assert.equal(await active.count(), 0)
  }
  await limited.page.goto(base + '#/settings?tab=delivery')
  await limited.page.getByText('当前账号没有管理站外通知的权限。').waitFor()
  assert.equal(limited.fixture.deliveryReads, 0)
  assert.deepEqual(errors, [])
  console.log('告警设置 Edge 回归通过（真实事件及试弹计时、悬停与焦点暂停、手动关闭、迁移、失败、权限、390px）。')
} finally {
  await browser.close()
  await server.close()
}
