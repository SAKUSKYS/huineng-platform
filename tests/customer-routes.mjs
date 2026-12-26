import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { command } from './customer-tools.mjs'
import { accounts, customers } from './svg-layout.mjs'

const admin = { username: 'routes.admin', name: '页面验收', password: 'Routes-Admin-Test-271' }
const mobile = { width: 390, height: 844 }
const desktop = { width: 1366, height: 768 }
const routeName = fragment => fragment.split('?')[0]
const viewVariants = [
  ['load-analysis?tab=demand', '需量分析'], ['asset-management?tab=map&focus=solar', '资产管理'],
  ['alarms?view=statistics', '告警中心'], ['alarms?view=replay', '告警中心'], ['alarms?view=faults', '告警中心'],
  ['reports?view=custom', '运行报表'], ['power-quality?tab=assessment', '电能质量'], ['power-quality?tab=harmonics', '电能质量'],
  ['energy?view=benchmark', '用能分析'],
  ['settings?tab=menu', '设置'], ['settings?tab=alerts', '设置'], ['settings?tab=delivery', '设置'],
]

async function verifyCoverage() {
  const source = await readFile(new URL('../src/navigation.ts', import.meta.url), 'utf8')
  const declaration = source.match(/const routes = \[([\s\S]*?)\] as const/)
  assert.ok(declaration, '页面路由表定义应可读取')
  const defined = [...declaration[1].matchAll(/'([^']+)'/g)].map(match => match[1])
  const verified = new Set([...customers, ...accounts].map(([fragment]) => routeName(fragment)))
  assert.deepEqual(defined.filter(route => !verified.has(route)), [], '新增路由需要纳入巡检')
}

async function rounds(browser, url, viewport, routes, authenticated = false, shape) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' })
  if (shape) await context.addInitScript(preference => localStorage.setItem('huineng.appearance.v1', JSON.stringify(preference)), {
    shape, mode: viewport.width < 500 ? 'light' : 'dark', accent: viewport.width < 500 ? 'teal' : 'blue',
  })
  if (authenticated) await command(context, url, '/api/session/login', admin)
  const page = await context.newPage()
  page.setDefaultTimeout(4500)
  const origin = new URL(url).origin
  const current = new Map()
  let record
  function local(request) {
    return new URL(request.url()).origin === origin
  }
  page.on('request', request => {
    if (!local(request) || !record) return
    const address = new URL(request.url())
    address.searchParams.sort()
    current.set(request, { record, path: address.pathname + address.search, started: performance.now() })
  })
  page.on('response', response => {
    const request = current.get(response.request())
    if (!request) return
    const status = response.status()
    if (status >= 400) request.record.httpErrors.push([status, request.path])
  })
  page.on('requestfinished', request => {
    const item = current.get(request)
    if (item?.path.startsWith('/api/') && request.method() === 'GET') item.record.api.push({ path: item.path, started: item.started })
    current.delete(request)
  })
  page.on('requestfailed', request => {
    const item = current.get(request)
    const error = request.failure()?.errorText ?? ''
    if (item && error !== 'net::ERR_ABORTED') item.record.failed.push([item.path, error])
    current.delete(request)
  })
  page.on('pageerror', error => record?.errors.push(error.message))
  const result = []
  try {
    // Scan the first navigation as well so missing lazy chunks cannot escape the report.
    for (const [fragment, title] of routes) {
      record = { route: fragment, width: viewport.width, session: authenticated ? 'account' : 'demo', api: [], errors: [], httpErrors: [], failed: [] }
      result.push(record)
      try {
        if (result.length === 1) {
          await page.goto(url + '#/' + fragment, { waitUntil: 'domcontentloaded' })
          if (shape) assert.equal(await page.locator('html').getAttribute('data-shape'), shape)
        }
        else await page.evaluate(next => { location.hash = '/' + next }, fragment)
        if (title) await page.getByRole('heading', { name: title, exact: true, level: 1 }).waitFor()
        else await page.locator('.drawing-shell').waitFor()
        await page.waitForTimeout(360)
        record.layout = await page.evaluate(() => {
          const root = document.documentElement
          const main = document.querySelector('main.business-page, main.route-missing, .workbench > .business-page')
          return {
            width: root.scrollWidth, available: innerWidth, bodyWidth: document.body.scrollWidth,
            contentWidth: main?.scrollWidth ?? 0, contentAvailable: main?.clientWidth ?? 0,
          }
        })
      } catch (error) {
        record.errors.push(String(error.message).split('\n')[0])
      }
    }
    await page.waitForTimeout(150)
    return result.map(({ api, ...entry }) => {
      const duplicates = new Set()
      const last = new Map()
      for (const request of api.sort((left, right) => left.started - right.started)) {
        const previous = last.get(request.path)
        if (previous !== undefined && request.started - previous < 250) duplicates.add(request.path)
        last.set(request.path, request.started)
      }
      return { ...entry, duplicates: [...duplicates] }
    })
  } finally {
    await context.close()
  }
}

export async function testCustomerRoutes(browser, url, shots, { shape } = {}) {
  await verifyCoverage()
  const demoRoutes = [...customers, ...viewVariants]
  const demo = [await rounds(browser, url, desktop, demoRoutes, false, shape), await rounds(browser, url, mobile, demoRoutes, false, shape)]
  const setup = await browser.newContext()
  try { await command(setup, url, '/api/session/setup', admin) } finally { await setup.close() }
  const signedInRoutes = [...customers.filter(([fragment]) => fragment !== 'account-setup'), accounts.find(([fragment]) => fragment === 'account'), ...viewVariants]
  const signedIn = [await rounds(browser, url, desktop, signedInRoutes, true, shape), await rounds(browser, url, mobile, signedInRoutes, true, shape)]
  const results = [...demo, ...signedIn].flat()
  await writeFile(path.join(shots, shape ? `customer-routes-${shape}.json` : 'customer-routes.json'), JSON.stringify(results, null, 2))
  const problems = results.filter(entry =>
    entry.errors.length || entry.httpErrors.length || entry.failed.length || entry.duplicates.length ||
    (entry.layout && (Math.max(entry.layout.width, entry.layout.bodyWidth) > entry.width + 1 ||
      entry.layout.contentWidth > entry.layout.contentAvailable + 1)))
  assert.deepEqual(problems, [], '客户页面存在布局、加载或请求回归')
  console.log(`Edge 客户端 ${results.length} 个路由状态通过桌面和手机布局、加载与重复请求检查。`)
}
