import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { command, openTemporarySite } from './customer-tools.mjs'

const customer = 'http://127.0.0.1:18731'
const provider = 'http://127.0.0.1:18732'
const storeKey = 'huineng.demo.platform-config.v1.LOCAL-PARK'
const oldSnapshot = {
  type: 'huineng:platform-config-snapshot', version: 1, customerId: 'LOCAL-PARK', revision: 7,
  publication: { version: 7, publishedAt: 1800000000000,
    configuration: { displayName: '旧配置中的客户名', routes: ['overview', 'points', 'energy'], templateId: null } },
}

async function expectBrand(page) {
  await page.locator('.brand-titles strong').waitFor()
  assert.equal(await page.locator('.brand-titles strong').textContent(), '汇能智能')
  assert.equal(await page.title(), '汇能智能 · 综合能源监测平台')
  assert.equal(await page.locator('iframe[src*="platform-config"]').count(), 0)
  assert.equal(await page.evaluate(key => localStorage.getItem(key), storeKey), JSON.stringify(oldSnapshot))
}

export async function testCustomerPlatformConfig(browser, url, { screenshot }) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' })
  const errors = []
  const requests = []
  let frontend
  try {
    await openTemporarySite(context, url)
    if (!process.env.HUINENG_TEST_DIST) {
      frontend = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false } })
      await frontend.listen()
      await context.route(customer + '/**', async route => {
        const address = new URL(route.request().url())
        if (address.pathname.startsWith('/api/')) return route.fallback()
        const response = await route.fetch({ url: new URL(address.pathname + address.search, frontend.resolvedUrls.local[0]).href })
        return route.fulfill({ response })
      })
    }
    await context.addInitScript(({ origin, key, old }) => {
      if (location.origin !== origin || sessionStorage.getItem('fixtureReady')) return
      sessionStorage.setItem('fixtureReady', 'yes')
      localStorage.setItem(key, JSON.stringify(old))
      localStorage.setItem('huineng.menu-visibility.v1.demo', JSON.stringify(['points']))
    }, { origin: customer, key: storeKey, old: oldSnapshot })
    await context.route(provider + '/**', route => {
      requests.push(new URL(route.request().url()).pathname)
      if (requests.at(-1) !== '/authorization-bridge.html') return route.abort()
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><script>
        let revision = 1, modules = ['monitoring']
        function send() {
          parent.postMessage(${JSON.stringify(oldSnapshot)}, '${customer}')
          parent.postMessage({
            type: 'huineng:authorization-snapshot', version: 1, customerId: 'LOCAL-PARK', revision,
            authorization: { status: 'active', startsAt: null, endsAt: '2099-12-31', modules, quotas: { sites: null, users: null } }
          }, '${customer}')
        }
        window.grant = enabled => { revision++; modules = enabled ? ['monitoring', 'analytics'] : ['monitoring']; send() }
        addEventListener('message', event => {
          if (event.source === parent && event.origin === '${customer}' && event.data.type === 'huineng:authorization-request') send()
        })
      </script>` })
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => errors.push(error.message))
    const nav = target => page.locator('.platform-nav a[href="#/' + target + '"]')
    await page.goto(customer + '/')
    await page.waitForURL('**/#/project-hub')
    await page.locator('main.enterprise-overview').waitFor()
    await expectBrand(page)
    assert.equal(await nav('points').count(), 0, '保留个人隐藏项')
    assert.equal(await nav('storage').count(), 1, '旧缓存不再收窄项目菜单')
    assert.equal(await nav('solar-monitoring').count(), 1)
    assert.equal(await nav('project-hub').count(), 1)
    await page.locator('.nav-group-toggle').filter({ hasText: '用能与碳排' }).click()
    await nav('energy').locator('.nav-feature-lock').waitFor()
    await nav('energy').click()
    const denied = page.getByRole('heading', { name: '数据分析暂不可用' })
    await denied.waitFor()
    const bridge = page.frame({ url: provider + '/authorization-bridge.html' })
    await bridge.evaluate(() => window.grant(true))
    await page.locator('#energy-title').waitFor()
    await bridge.evaluate(() => window.grant(false))
    await denied.waitFor()
    await expectBrand(page)
    await page.locator('.project-hub-switch').click()
    await page.locator('.hub-choices button').first().waitFor()
    assert.equal(await page.locator('.hub-choices button').count(), 4)
    await page.goto(customer + '/?scenes=storage#/project-hub?view=projects')
    await page.locator('.hub-choices button').first().waitFor()
    assert.equal(await nav('solar-monitoring').count(), 0)
    assert.equal(await nav('storage').count(), 1)
    await expectBrand(page)
    await screenshot(page, 'customer-local-project-menu.png')
    assert.ok(requests.length > 0)
    assert.deepEqual([...new Set(requests)], ['/authorization-bridge.html'])
    const admin = { username: 'configuration.admin', name: '菜单验收', password: 'Config-Admin-Test-27' }
    const account = await command(context, url, '/api/session/setup', admin)
    const viewer = { username: 'configuration.viewer', name: '菜单查看', password: 'Config-Viewer-Test-27' }
    await command(context, url, '/api/accounts', { ...viewer, groupId: 'viewer', denials: ['analysis.view'] }, account)
    await command(context, url, '/api/session/logout', {}, account)
    const start = await command(context, url, '/api/session/login', viewer)
    await command(context, url, '/api/session/password', { currentPassword: viewer.password, newPassword: 'Config-Viewer-Next-27' }, start)
    await page.goto(customer + '/#/energy')
    await page.getByRole('heading', { name: '没有此页面的访问权限', level: 1 }).waitFor()
    await expectBrand(page)
    assert.equal(await nav('energy').count(), 0)
    assert.equal(await page.locator('.project-hub-switch, iframe[src*="authorization-bridge"]').count(), 0)
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
    await frontend?.close()
  }
}
