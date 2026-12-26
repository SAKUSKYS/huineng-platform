import assert from 'node:assert/strict'
import { command } from './customer-tools.mjs'

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const heading = (scope, name, level = 1) => scope.getByRole('heading', { name, exact: true, level })
const admin = { username: 'settings.admin', name: '设置验收', password: 'Settings-Admin-Test-27' }
const viewer = { username: 'settings.viewer', name: '只读设置', password: 'Settings-Viewer-Test-27' }

export async function testSettingsPage(browser, url, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, reducedMotion: 'reduce' })
  const errors = []
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(9000)
    page.on('pageerror', error => errors.push(error.message))
    const requests = []
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/notifications/preferences') requests.push(request.method())
    })
    const nav = page.getByRole('navigation', { name: '业务导航' })
    const tabs = page.getByRole('navigation', { name: '设置分区' })
    const tab = name => tabs.getByRole('link', { name, exact: true })
    await page.goto(url + '#/devices')
    await heading(page, '设备台账').waitFor()
    await nav.getByRole('link', { name: '设置', exact: true }).click()
    await heading(page, '设置').waitFor()
    assert.equal(await nav.getByRole('link', { name: '设置', exact: true }).count(), 1)
    assert.equal(await nav.getByRole('link', { name: '通知设置', exact: true }).count(), 0)
    assert.equal(await tab('账号与安全').count(), 0)
    await page.getByRole('radio', { name: '圆角', exact: true }).check()
    assert.equal(await page.locator('html').getAttribute('data-shape'), 'round')
    await page.getByRole('radio', { name: '无框直角', exact: true }).check()
    await screenshot(page, 'settings-appearance-1920.png')

    await tab('站外通知').click()
    const address = page.getByLabel('接收邮箱')
    await address.fill('preview-settings@example.test')
    await tab('告警提醒').click()
    await heading(page, '本机提醒', 2).waitFor()
    await screenshot(page, 'settings-alerts-1920.png')
    await page.goBack()
    assert.equal(await address.inputValue(), 'preview-settings@example.test')
    assert.deepEqual(requests, ['GET'], '切换分区保持草稿且不会保存订阅')
    await screenshot(page, 'settings-delivery-1920.png')
    await page.goto(url + '#/notifications')
    await heading(page, '站外订阅', 2).waitFor()
    await tab('菜单').click()
    await page.getByRole('searchbox', { name: '搜索菜单' }).waitFor()

    await page.setViewportSize({ width: 390, height: 844 })
    for (const [name, file] of [['外观', 'appearance'], ['告警提醒', 'alerts'], ['站外通知', 'delivery'], ['菜单', 'menu']]) {
      await tab(name).click()
      assert.equal(await tab(name).getAttribute('aria-current'), 'page')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
      await screenshot(page, `settings-${file}-390.png`)
    }
    await button(page, '展开导航').click()
    await nav.getByRole('link', { name: '设置', exact: true }).click()
    await nav.waitFor({ state: 'hidden' })

    const account = await command(context, url, '/api/session/setup', admin)
    await command(context, url, '/api/accounts', {
      ...viewer, groupId: 'viewer', denials: ['notifications.manage'], siteScope: [],
    }, account)
    await command(context, url, '/api/session/logout', {}, account)
    const firstLogin = await command(context, url, '/api/session/login', viewer)
    await command(context, url, '/api/session/password', { currentPassword: viewer.password, newPassword: 'Settings-Viewer-Next-27' }, firstLogin)
    requests.length = 0
    await page.goto(url + '#/notifications')
    await page.reload()
    await page.getByText('当前账号没有管理站外通知的权限。', { exact: true }).waitFor()
    await heading(page, '本机提醒', 2).waitFor()
    assert.equal(await tab('站外通知').count(), 0)
    assert.deepEqual(requests, [])
    await tab('告警提醒').click()
    await heading(page, '本机提醒', 2).waitFor()
    await tab('账号与安全').click()
    const password = page.getByLabel('当前密码')
    await password.fill('Temporary-Field-Test')
    await tab('外观').click()
    assert.equal(await password.count(), 0)
    await tab('账号与安全').click()
    assert.equal(await password.inputValue(), '')
    await page.goto(url + '#/account')
    await heading(page, '个人账号').waitFor()
    await heading(page, '修改密码', 2).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
