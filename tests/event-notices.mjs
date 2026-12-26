import assert from 'node:assert/strict'

const stack = (page) => page.locator('[data-notice-stack]')
const cards = (page) => stack(page).locator('[data-notice-key]:not([inert])')
const notice = (page, kind) => cards(page).and(page.locator(`[data-notice-kind="${kind}"]`)).first()
const open = (card) => card.locator('[data-notice-open]')
const dismiss = (card) => card.locator('[data-notice-close]')
const button = (page, name) => page.getByRole('button', { name, exact: true })
const alarmDetail = (page) => page.getByRole('dialog', { name: '告警处置详情' })

async function loadMonitoringPage(page, url) {
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/alarms' && response.ok()),
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/telemetry' && response.ok()),
    url ? page.goto(url) : page.reload(),
  ])
}

async function changeScenario(page, url, scenario) {
  const response = await page.request.post(`${url}api/scenario`, {
    headers: { 'X-Role': 'editor' }, data: { scenario },
  })
  assert.ok(response.ok(), await response.text())
}

async function readAlarm(page, url, id) {
  assert.ok(id, '通知应携带事件 ID')
  const response = await page.request.get(`${url}api/alarm?id=${encodeURIComponent(id)}`)
  assert.ok(response.ok(), await response.text())
  return response.json()
}

async function checkCorner(page, vertical) {
  const { edge, width, top, bottom, hit, overflow } = await stack(page).evaluate((element, vertical) => {
    const rect = element.getBoundingClientRect()
    const x = Math.round(rect.x + rect.width / 2)
    const y = vertical === 'top' ? Math.floor(innerHeight * 0.8) : Math.floor(innerHeight * 0.25)
    return {
      edge: innerWidth - rect.right, width: rect.width, top: rect.top, bottom: innerHeight - rect.bottom,
      hit: Boolean(document.elementFromPoint(x, y)?.closest('[data-notice-stack]')),
      overflow: document.documentElement.scrollWidth > innerWidth,
    }
  }, vertical)
  assert.ok(edge >= 0 && edge <= 24 && width <= 350, '通知限于靠右角落')
  assert.ok(vertical === 'top' ? top >= 0 && top <= 175 : bottom >= 0 && bottom <= 60, '通知应留在可见角落')
  assert.equal(hit, false, '通知外部可正常交互')
  assert.equal(overflow, false, '通知不能造成横向溢出')
  assert.equal(await page.locator('dialog[open], .dialog-backdrop').count(), 0)
}

async function closeAll(page) {
  const first = cards(page).first()
  while (await first.count()) await dismiss(first).click()
}

async function waitForAlarmPoll(page) {
  const response = await page.waitForResponse(response => new URL(response.url()).pathname === '/api/alarms' && response.ok(), { timeout: 13000 })
  await response.finished()
}

export async function testEventNotices(browser, url, { navigate, selectItem, screenshot }) {
  const desktop = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  const errors = []
  const writes = []
  try {
    await desktop.addInitScript(() => {
      globalThis.noticeTransitions = []
      document.addEventListener('transitionrun', ({ target, propertyName }) => {
        if (target.matches('[data-notice-key]')) globalThis.noticeTransitions.push(propertyName)
      }, true)
    })
    const editor = await desktop.newPage()
    const monitor = await desktop.newPage()
    const phone = await mobile.newPage()
    for (const page of [editor, monitor, phone]) {
      page.setDefaultTimeout(8000)
      page.on('pageerror', error => errors.push(error.message))
      page.on('request', request => {
        if (request.method() !== 'GET') writes.push(request.url())
      })
    }

    await Promise.all([
      loadMonitoringPage(editor, `${url}#/editor`),
      loadMonitoringPage(monitor, `${url}#/screen`),
    ])
    await editor.bringToFront()
    await selectItem(editor, 'main-current')
    const name = editor.getByRole('textbox', { name: '名称' })
    const draft = '未保存 · 通知回归验证'
    await name.fill(draft)
    await name.press('Enter')
    await editor.getByText('有未保存修改', { exact: true }).waitFor()
    await name.focus()
    await changeScenario(editor, url, 'overload')

    const current = notice(editor, 'alarm')
    await Promise.all([current.waitFor(), notice(monitor, 'alarm').waitFor()])
    await editor.waitForFunction(() => globalThis.noticeTransitions.includes('opacity'))
    assert.equal(await name.evaluate(element => document.activeElement === element), true)
    assert.equal(new URL(editor.url()).hash, '#/editor')
    await checkCorner(editor, 'top')
    await screenshot(editor, 'event-notices-desktop.png')
    const id = await current.getAttribute('data-notice-alarm')
    const original = await readAlarm(editor, url, id)
    assert.equal(original.end, null)
    assert.equal(original.acknowledgedAt, null)

    await navigate(editor, '一次接线图', '实时监测')
    assert.equal(await notice(editor, 'alarm').getAttribute('data-notice-alarm'), id)
    await navigate(editor, '组态工作台', '图形配置')
    await open(current).click()
    await alarmDetail(editor).getByText('未确认', { exact: true }).waitFor()
    assert.equal(new URLSearchParams(new URL(editor.url()).hash.split('?')[1]).get('alarm'), id)
    await alarmDetail(editor).getByRole('button', { name: '关闭详情' }).click()
    await editor.waitForURL(`${url}#/editor`)
    await editor.getByText('有未保存修改', { exact: true }).waitFor()
    assert.equal(await name.inputValue(), draft)
    assert.equal(await editor.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true }))), false)

    const dismissedId = await current.getAttribute('data-notice-alarm')
    await dismiss(current).click()
    assert.equal((await readAlarm(editor, url, dismissedId)).acknowledgedAt, null)
    const nextId = await current.getAttribute('data-notice-alarm')
    assert.ok(nextId && nextId !== id, '关闭一条后仍可单独查看其他告警')
    await open(current).click()
    await alarmDetail(editor).waitFor()
    assert.equal(new URLSearchParams(new URL(editor.url()).hash.split('?')[1]).get('alarm'), nextId)
    await alarmDetail(editor).getByRole('button', { name: '关闭详情' }).click()
    await editor.waitForURL(`${url}#/editor`)
    await closeAll(editor)
    await waitForAlarmPoll(editor)
    assert.equal(await cards(editor).count(), 0)

    await monitor.bringToFront()
    await loadMonitoringPage(monitor)
    await waitForAlarmPoll(monitor)
    assert.equal(await cards(monitor).count(), 0, '刷新不应重复弹出已观察过的事件')
    await button(monitor, '全屏显示').click()
    const exit = button(monitor, '退出全屏')
    await exit.waitFor()
    await changeScenario(monitor, url, 'normal')
    const recovered = notice(monitor, 'recovery')
    await recovered.waitFor()
    assert.equal(await stack(monitor).evaluate(element => document.fullscreenElement?.contains(element)), true)
    await checkCorner(monitor, 'top')
    await screenshot(monitor, 'event-notices-fullscreen.png')
    await exit.click()
    await button(monitor, '全屏显示').waitFor()
    const recoveredId = await recovered.getAttribute('data-notice-alarm')
    assert.ok((await readAlarm(monitor, url, recoveredId)).end)
    await open(recovered).click()
    await alarmDetail(monitor).getByText(/^已恢复/).waitFor()
    await alarmDetail(monitor).getByRole('button', { name: '关闭详情' }).click()
    await monitor.waitForURL(`${url}#/screen`)

    await loadMonitoringPage(phone, `${url}#/live`)
    await waitForAlarmPoll(phone)
    assert.equal(await cards(phone).count(), 0, '新标签页跳过历史恢复事件')
    await changeScenario(phone, url, 'offline')
    const offline = notice(phone, 'communication-lost')
    await offline.waitFor()
    const stationId = await offline.getAttribute('data-notice-alarm')
    assert.equal((await readAlarm(phone, url, stationId)).pointId, null)
    assert.equal(await offline.evaluate(element => element.getAnimations().length), 0)
    await checkCorner(phone, 'bottom')
    await screenshot(phone, 'event-notices-mobile.png')
    await button(phone, '展开导航').click()
    await phone.getByRole('navigation', { name: '业务导航' }).waitFor()
    await button(phone, '收起导航').click()
    await dismiss(offline).click()
    await changeScenario(phone, url, 'normal')
    const online = notice(phone, 'communication-restored')
    await online.waitFor()
    assert.equal(await online.getAttribute('data-notice-alarm'), stationId)
    assert.ok((await readAlarm(phone, url, stationId)).end)
    await dismiss(online).click()

    await phone.route('**/api/telemetry', route => route.abort())
    await offline.waitFor()
    assert.equal(await offline.getAttribute('data-notice-alarm'), null)
    await dismiss(offline).click()
    await phone.unroute('**/api/telemetry')
    await online.waitFor()
    assert.equal(await online.getAttribute('data-notice-alarm'), null)
    await open(online).click()
    await phone.waitForURL(`${url}#/alarms`)
    assert.equal(await alarmDetail(phone).count(), 0)
    assert.deepEqual(writes, [], '关闭和查看通知都不会发出写请求')
    assert.deepEqual(errors, [])
  } finally {
    await Promise.all([desktop.close(), mobile.close()])
  }
}

export async function testNotificationSettings(browser, url, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  const page = await context.newPage()
  const errors = []
  const writes = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (request.method() !== 'GET') writes.push([request.method(), new URL(request.url()).pathname])
  })
  page.setDefaultTimeout(8000)
  try {
    await page.goto(`${url}#/alarms?status=recovered`)
    await page.getByRole('heading', { name: '告警中心', level: 1 }).waitFor()
    await page.goto(`${url}#/notifications`)
    await page.getByRole('heading', { name: '设置', level: 1 }).waitFor()
    await page.getByText('待平台开通').nth(3).waitFor()
    assert.equal(await page.getByText('待平台开通').count(), 4)
    const section = name => page.getByRole('navigation', { name: '设置分区' }).getByRole('link', { name, exact: true })
    await section('告警提醒').click()
    assert.equal(await page.getByRole('switch', { name: '提示音' }).isChecked(), false)
    await screenshot(page, 'notification-settings-desktop.png')
    const previews = [[3, '紧急'], [2, '严重'], [1, '普通']]
    const colors = []
    for (const [level, name] of previews) {
      await button(page, '试弹' + name).click()
      const preview = cards(page).and(page.locator(`[data-alarm-level="${level}"]`))
      await preview.getByText(/本机预览/).waitFor()
      assert.equal(await open(preview).count(), 0)
      const shade = await preview.evaluate(element => {
        const style = getComputedStyle(element)
        const swatch = document.createElement('span')
        swatch.style.backgroundColor = style.getPropertyValue('--alarm-level-solid').trim()
        element.append(swatch)
        const color = getComputedStyle(swatch).backgroundColor
        swatch.remove()
        return { solid: color, rendered: style.backgroundColor }
      })
      assert.equal(shade.solid, shade.rendered, `${name}使用统一等级的卡片底色`)
      colors.push(shade.rendered)
      if (level === 3) await screenshot(page, 'notification-preview-urgent.png')
      await dismiss(preview).click()
    }
    assert.equal(new Set(colors).size, 3)
    assert.deepEqual(writes, [], '试弹不会写入通知或触发投递')

    await page.getByRole('switch', { name: '角落弹窗' }).uncheck()
    await page.getByRole('checkbox', { name: '普通本机提醒' }).uncheck()
    await button(page, '保存本机设置').click()
    await page.getByText('已保存本机设置。').waitFor()
    await section('站外通知').click()
    await page.getByLabel('接收邮箱').fill('operator@example.com')
    await page.getByLabel('接收手机号').fill('+8613800138000')
    for (const name of ['邮件', '短信', '企业微信', '钉钉']) await page.getByRole('checkbox', { name: `订阅${name}`, exact: true }).check()
    await page.getByRole('checkbox', { name: '订阅普通告警' }).uncheck()
    await button(page, '保存订阅').click()
    await page.getByText('已保存订阅设置。').waitFor()
    assert.deepEqual(writes, [['PUT', '/api/notifications/preferences']])

    await page.reload()
    await page.getByText('待平台开通').nth(3).waitFor()
    assert.equal(await page.getByLabel('接收邮箱').inputValue(), 'operator@example.com')
    assert.equal(await page.getByRole('checkbox', { name: '订阅企业微信', exact: true }).isChecked(), true)
    assert.equal(await page.getByRole('checkbox', { name: '订阅普通告警' }).isChecked(), false)
    await section('告警提醒').click()
    assert.equal(await page.getByRole('checkbox', { name: '普通本机提醒' }).isChecked(), false)
    assert.equal(await page.getByRole('switch', { name: '角落弹窗' }).isChecked(), false)
    await changeScenario(page, url, 'offline')
    await waitForAlarmPoll(page)
    assert.equal(await cards(page).count(), 0, '关闭本机弹窗后不再弹出真实事件')
    await changeScenario(page, url, 'normal')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('heading', { name: '本机提醒' }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await screenshot(page, 'notification-settings-mobile.png')
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
