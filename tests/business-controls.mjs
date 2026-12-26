import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'

const dist = process.env.HUINENG_TEST_DIST
const server = await createServer({
  configFile: false, root: dist, plugins: dist ? [] : [vue()],
  cacheDir: fileURLToPath(new URL('../.qa/business-controls-vite-cache/', import.meta.url)),
  server: { host: '127.0.0.1', port: 0 },
})
await server.listen()
const base = server.resolvedUrls.local[0]
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await chromium.launch({
  executablePath: process.env.HUINENG_TEST_BROWSER || (existsSync(edge) ? edge : undefined),
  args: ['--mute-audio'],
})
await mkdir('.qa', { recursive: true })

const time = Date.parse('2026-12-16T18:00:00+08:00')
const points = [
  ['in1.p', '1号进线'], ['out1.p', '动力回路'], ['out2.p', '照明回路'],
  ['out3.p', '空调回路'], ['out4.p', '备用回路'], ['out5.p', '其他回路'],
].map(([id, device]) => ({ id, device, name: '有功功率', unit: 'kW', value: 70, time, quality: 'good' }))
const account = { id: 'mock-admin', username: 'test.manager', name: '演示管理员', administrator: true,
  permissions: ['monitor.view', 'devices.view', 'analysis.view', 'alarms.view', 'alarms.manage', 'notifications.manage'], mustChangePassword: false }
const group = { id: 'viewer', name: '仅查看', builtin: true, permissions: ['monitor.view'], memberCount: 1 }
const shots = (page, name) => page.screenshot({ path: '.qa/business-controls-' + name + '.png' })
const errors = []

async function open({ width = 1366, height = 900, mode = 'dark', shape = 'square', accent = 'blue', reducedMotion = 'no-preference',
  forcedColors = 'none', admin = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion, forcedColors })
  page.setDefaultTimeout(7500)
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(appearance => localStorage.setItem('huineng.appearance.v1', JSON.stringify(appearance)), { mode, shape, accent })
  await page.route('**/api/**', route => {
    const request = route.request()
    const url = new URL(request.url())
    assert.equal(url.origin + '/', base)
    assert.equal(request.method(), 'GET')
    switch (url.pathname) {
      case '/api/session':
        return route.fulfill({ json: admin
          ? { mode: 'authenticated', user: account, canSetup: false }
          : { mode: 'demo', canSetup: true, user: null } })
      case '/api/notifications/preferences':
        return route.fulfill({ json: { levels: [1, 2, 3], includeRecovery: true, channels: {
          email: { enabled: false, available: false, address: '' }, sms: { enabled: false, available: false, address: '' },
          wecom: { enabled: false, available: false }, dingtalk: { enabled: false, available: false },
        } } })
      case '/api/telemetry': return route.fulfill({ json: { scenario: 'normal', timestamp: time, points } })
      case '/api/history': return route.fulfill({ json: { point: url.searchParams.get('point'), unit: 'kW', source: 'simulation',
        samples: [{ time: time - 240_000, value: 66 }, { time, value: 70 }] } })
      case '/api/alarms': return route.fulfill({ json: { source: 'simulation', events: [] } })
      case '/api/accounts': return route.fulfill({ json: { accounts: [
        { ...account, enabled: true, groupId: 'viewer', grants: [], denials: [] },
      ] } })
      case '/api/organization': return route.fulfill({ json: { departments: [], positions: [], sites: [] } })
      case '/api/permission-groups': return route.fulfill({ json: { groups: [group], permissions: [
        { id: 'monitor.view', label: '查看运行监控', category: '监控' },
      ] } })
      default: return route.fulfill({ json: {} })
    }
  })
  return page
}

async function go(page, hash, name) {
  await page.goto(base + '#/' + hash)
  await page.getByRole('heading', { name, level: 1, exact: true }).waitFor()
}

async function inspect(control) {
  return control.evaluate(element => {
    const input = getComputedStyle(element)
    const tick = getComputedStyle(element, '::before')
    const mark = getComputedStyle(element, '::after')
    return { appearance: input.appearance, corner: input.borderRadius, fill: input.backgroundColor, outline: input.outlineStyle,
      text: input.color, opacity: input.opacity, knobX: parseFloat(mark.left), knobWidth: parseFloat(mark.width),
      knobTop: parseFloat(mark.top), knobRadius: mark.borderRadius, tickOpacity: Number(tick.opacity), markOpacity: Number(mark.opacity),
      forced: input.forcedColorAdjust, focused: element.matches(':focus-visible') }
  })
}

async function freeze(control, duration) {
  const animations = await control.evaluate((element, time) => {
    getComputedStyle(element, '::after').opacity
    const active = element.getAnimations({ subtree: true })
    for (const animation of active) {
      if (typeof animation.effect?.getTiming().duration !== 'number') continue
      animation.pause()
      animation.currentTime = time
    }
    return active.length
  }, duration)
  assert.ok(animations > 0)
}

const settle = control => control.evaluate(element => element.getAnimations({ subtree: true }).forEach(animation => animation.finish()))
async function checkSize(control, size = 16) {
  const { width, height } = await control.boundingBox()
  assert.deepEqual([width, height], [size, size])
  assert.equal((await inspect(control)).appearance, 'none')
}

try {
  const desktop = await open()
  await go(desktop, 'settings?tab=alerts', '设置')
  const sound = desktop.getByRole('switch', { name: '提示音', exact: true })
  const popup = desktop.getByRole('switch', { name: '角落弹窗', exact: true })
  const subscription = desktop.getByRole('checkbox', { name: '订阅邮件', exact: true })
  await sound.waitFor()
  const switchLayout = await sound.boundingBox()
  assert.deepEqual([switchLayout.width, switchLayout.height], [40, 22])
  const off = await inspect(sound)
  assert.deepEqual([off.appearance, off.corner, off.knobRadius, off.knobWidth], ['none', '999px', '50%', 14])
  assert.equal(off.knobX, 3)
  assert.equal(off.knobTop, 10)
  assert.equal(await sound.isChecked(), false)
  await popup.focus()
  await desktop.keyboard.press('Tab') // Duration and placement sit between the popup and sound switches.
  await desktop.keyboard.press('Tab')
  await desktop.keyboard.press('Tab')
  assert.equal((await inspect(sound)).focused, true)
  await desktop.keyboard.press('Space')
  assert.equal(await sound.isChecked(), true)
  await freeze(sound, 65)
  const knobMid = await inspect(sound)
  assert.ok(knobMid.knobX > 3 && knobMid.knobX < 21, JSON.stringify(knobMid))
  await shots(desktop, 'switch-mid-dark')
  await settle(sound)
  const on = await inspect(sound)
  assert.equal(on.knobX, 21)
  assert.notEqual(off.fill, on.fill)
  assert.deepEqual(await sound.boundingBox(), switchLayout)
  await shots(desktop, 'switch-on-dark')
  await desktop.keyboard.press('Space')
  await freeze(sound, 55)
  const returnMid = await inspect(sound)
  assert.ok(returnMid.knobX > 3 && returnMid.knobX < 21)
  await settle(sound)
  assert.equal((await inspect(sound)).knobX, 3)

  await desktop.getByRole('link', { name: '站外通知', exact: true }).click()
  await subscription.waitFor()
  await checkSize(subscription)
  const checkLayout = await subscription.boundingBox()
  await subscription.focus()
  await desktop.keyboard.press('Space')
  await freeze(subscription, 44)
  const checkMid = await inspect(subscription)
  assert.ok(checkMid.tickOpacity > 0 && checkMid.tickOpacity < 1, JSON.stringify(checkMid))
  assert.equal(checkMid.markOpacity, 0)
  assert.equal(checkMid.focused, true)
  await shots(desktop, 'checkbox-mid-dark')
  await settle(subscription)
  assert.equal((await inspect(subscription)).tickOpacity, 1)
  assert.deepEqual(await subscription.boundingBox(), checkLayout)
  await shots(desktop, 'checkbox-checked-dark')

  await desktop.getByRole('link', { name: '告警提醒', exact: true }).click()
  const action = desktop.getByRole('button', { name: '试弹紧急', exact: true })
  const pressBounds = await action.boundingBox()
  const marker = await action.locator('i').boundingBox()
  assert.ok(Math.abs(marker.y + marker.height / 2 - pressBounds.y - pressBounds.height / 2) < 1)
  await desktop.mouse.move(pressBounds.x + pressBounds.width / 2, pressBounds.y + pressBounds.height / 2)
  await desktop.mouse.down()
  await freeze(action, 60)
  assert.deepEqual(await action.boundingBox(), pressBounds)
  assert.ok(Number((await action.evaluate(el => getComputedStyle(el).filter)).match(/brightness\(([^)]+)\)/)?.[1]) > 1)
  await shots(desktop, 'button-pressed-dark')
  await desktop.mouse.up()
  await settle(action)
  assert.deepEqual(await action.boundingBox(), pressBounds)
  await desktop.locator('[data-notice-close]').first().click()

  await go(desktop, 'compare', '曲线对比')
  const checkboxes = desktop.locator('.picker-point input')
  await checkboxes.nth(5).waitFor()
  await checkSize(checkboxes.first())
  assert.equal(await checkboxes.first().isChecked(), true)
  await checkboxes.nth(3).check()
  await checkboxes.nth(4).check()
  assert.equal(await checkboxes.nth(5).isDisabled(), true)
  assert.equal((await inspect(checkboxes.nth(5))).opacity, '0.55')
  const range = desktop.getByRole('button', { name: '6 小时', exact: true })
  const rangeBounds = await range.boundingBox()
  await desktop.mouse.move(rangeBounds.x + rangeBounds.width / 2, rangeBounds.y + rangeBounds.height / 2)
  await desktop.mouse.down()
  assert.deepEqual(await range.boundingBox(), rangeBounds)
  await desktop.mouse.up()

  await go(desktop, 'device-groups', '设备分组')
  const selectAll = desktop.getByRole('checkbox', { name: '全选筛选结果', exact: true })
  const rows = desktop.locator('.dg-table tbody input[type="checkbox"]')
  await rows.nth(1).waitFor()
  await rows.first().check()
  assert.equal(await selectAll.evaluate(el => el.indeterminate), true)
  await settle(selectAll)
  await settle(rows.first())
  const half = await inspect(selectAll)
  assert.deepEqual([half.tickOpacity, half.markOpacity], [0, 1])
  await shots(desktop, 'indeterminate-groups')
  await selectAll.focus()
  await desktop.keyboard.press('Space')
  assert.equal(await selectAll.evaluate(el => el.indeterminate), false)
  assert.equal(await selectAll.isChecked(), true)
  await settle(selectAll)
  assert.deepEqual([(await inspect(selectAll)).tickOpacity, (await inspect(selectAll)).markOpacity], [1, 0])

  await go(desktop, 'automation?new=1', '联动规则')
  const modal = desktop.getByRole('dialog')
  const period = modal.getByRole('checkbox', { name: '指定本机时段', exact: true })
  await checkSize(period)
  await period.focus()
  await desktop.keyboard.press('Space')
  assert.equal(await period.isChecked(), true)
  await modal.getByLabel('开始').waitFor()

  const member = await open({ admin: true, mode: 'light', shape: 'round', accent: 'teal' })
  await go(member, 'accounts', '账号管理')
  await member.getByRole('button', { name: '查看权限' }).click()
  await member.getByRole('dialog').getByText('查看运行监控', { exact: true }).waitFor()
  await member.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  await go(member, 'permission-groups', '账号管理')
  await member.getByRole('button', { name: '查看权限' }).click()
  await member.getByRole('dialog').getByText('查看运行监控', { exact: true }).waitFor()
  assert.equal(await member.getByRole('dialog').getByRole('checkbox').count(), 0)
  await member.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  await member.getByRole('button', { name: '新增权限组', exact: true }).click()
  const permission = member.getByRole('dialog').getByRole('checkbox', { name: '查看运行监控' })
  await checkSize(permission)
  await permission.check()
  assert.equal(await permission.isChecked(), true)
  assert.equal((await inspect(permission)).corner, '4px')
  await shots(member, 'permissions-light')

  const mobile = await open({ width: 390, height: 844, mode: 'light', shape: 'square', accent: 'purple', reducedMotion: 'reduce' })
  await go(mobile, 'settings?tab=alerts', '设置')
  const mobileSwitch = mobile.getByRole('switch', { name: '提示音' })
  await mobileSwitch.click()
  const phoneOn = await inspect(mobileSwitch)
  assert.equal(phoneOn.knobX, 21)
  assert.equal(phoneOn.corner, '999px')
  assert.notEqual(phoneOn.fill, on.fill)
  assert.equal(await mobileSwitch.evaluate(el => el.getAnimations({ subtree: true }).length), 0)
  const mobileCheck = mobile.getByRole('checkbox', { name: '恢复事件' }).first()
  await mobileCheck.uncheck()
  await mobileCheck.check()
  assert.equal((await inspect(mobileCheck)).tickOpacity, 1)
  assert.equal(await mobileCheck.evaluate(el => el.getAnimations({ subtree: true }).length), 0)
  assert.equal(await mobile.locator('.settings-page').evaluate(el => el.scrollWidth <= el.clientWidth), true)
  await shots(mobile, 'mobile-light-reduced')

  const contrast = await open({ forcedColors: 'active', reducedMotion: 'reduce' })
  await go(contrast, 'settings?tab=alerts', '设置')
  const highSwitch = contrast.getByRole('switch', { name: '提示音' })
  const highCheck = contrast.getByRole('checkbox', { name: '订阅邮件' })
  await highSwitch.waitFor()
  const highOff = await inspect(highSwitch)
  await highSwitch.check()
  const highOn = await inspect(highSwitch)
  assert.equal(highOn.forced, 'none')
  assert.notEqual(highOn.fill, highOff.fill)
  assert.notEqual(highOn.fill, highOn.text)
  await contrast.getByRole('link', { name: '站外通知', exact: true }).click()
  await highCheck.check()
  assert.equal((await inspect(highCheck)).tickOpacity, 1)
  await shots(contrast, 'forced-colors')
  assert.deepEqual(errors, [])
  console.log('Edge verified switch travel, checkmark and indeterminate motion, stable button geometry, mobile, reduced motion and forced colors.')
} finally {
  await browser.close()
  await server.close()
}
