import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const vite = await createServer({ cacheDir: 'node_modules/.vite-custom-report',
  server: { host: '127.0.0.1', port: 18769, hmr: false } })
await vite.listen()
const origin = new URL(vite.resolvedUrls.local[0]).origin
const browser = await chromium.launch({ channel: 'msedge' })
const snapshots = process.env.HUINENG_TEST_SCREENSHOTS
const now = Date.parse('2026-12-17T12:00:00+08:00')
const hour = 3_600_000
const errors = []
const exact = name => ({ name, exact: true })
const button = (scope, name) => scope.getByRole('button', exact(name))
const dialog = (page, name) => page.getByRole('dialog', exact(name))
const custom = page => page.locator('.custom-report')
const result = page => page.locator('.custom-report-result')
const person = { id: 'reports-fixture', username: 'reports-fixture', name: '报表查看员', permissions: ['analysis.view'], administrator: false,
  mustChangePassword: false, siteScope: ['@current-station'] }
const points = [{ id: 'in1.p', device: '1号进线' }, { id: 'out2.p', device: '2号出线' }].map(point => ({ ...point, unit: 'kW', name: '有功功率',
  quality: 'good', time: now, value: 30 }))

async function visit({ width = 1366, height = 900, mode = 'dark', owner = person, standard = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
  page.setDefaultTimeout(7500)
  page.on('pageerror', error => errors.push(error.stack || error.message))
  await page.clock.setFixedTime(now)
  await page.addInitScript(mode => {
    localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode, accent: 'blue', shape: 'flat' }))
    globalThis.printCount = 0
    window.print = () => { globalThis.printCount++ }
  }, mode)
  const queries = []
  let current = owner
  const books = new Map()
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/session') return route.fulfill({ json: { mode: 'authenticated', user: current } })
    if (url.pathname === '/api/analysis/report-templates') {
      const book = books.get(current.id) ?? { siteId: '@current-station', revision: 0, value: [] }
      if (route.request().method() === 'POST') {
        const draft = route.request().postDataJSON()
        assert.equal(draft.revision, book.revision)
        books.set(current.id, { ...draft, revision: draft.revision + 1 })
      }
      return route.fulfill({ json: books.get(current.id) ?? book })
    }
    if (url.pathname === '/api/telemetry') return route.fulfill({ json: { timestamp: now, scenario: 'normal', points } })
    if (url.pathname !== '/api/history') return route.fulfill({ json: {} })
    const point = url.searchParams.get('point')
    const hours = Number(url.searchParams.get('hours'))
    const end = Number(url.searchParams.get('end') ?? now)
    const step = (hours === 1 ? 10 : hours === 6 ? 60 : hours === 24 ? 240 : 1440) * 1000
    queries.push({ point, hours, end })
    if (point === 'out2.p') return route.fulfill({ status: 503, json: {} })
    const samples = Array.from({ length: hours * hour / step + 1 }, (_, index) => ({ time: end - hours * hour + index * step,
      value: index % 50 === 25 ? null : index % 50 }));
    return route.fulfill({ json: { point, unit: 'kW', source: 'simulation', samples } })
  })
  await page.goto(`${origin}/#/reports${standard ? '' : '?view=custom'}`)
  return { page, queries, changeOwner: (owner) => { current = owner } }
}

async function capture(page, file) { if (snapshots) await page.screenshot({ path: join(snapshots, file) }) }

try {
  const { page, queries, changeOwner } = await visit({ standard: true })
  await page.getByRole('heading', exact('运行报表')).waitFor()
  await page.locator('.report-table').waitFor()
  assert.equal(await custom(page).count(), 0)
  queries.length = 0
  await page.getByRole('link', exact('自定义报表')).click()
  await result(page).waitFor()
  assert.deepEqual(queries, [{ point: 'in1.p', hours: 6, end: now }])
  assert.equal(await result(page).getByText('网关历史', exact('网关历史')).count(), 1)

  await custom(page).getByLabel('2号出线', exact('2号出线')).check()
  await custom(page).getByLabel('采样最低值（kW）', exact('采样最低值（kW）')).check()
  await chooseField(custom(page), '聚合粒度', 'hour')
  await custom(page).getByLabel('起始时间', exact('起始时间')).fill('2026-12-17T03:00')
  await custom(page).getByLabel('结束时间', exact('结束时间')).fill('2026-12-17T07:00')
  assert.equal(queries.length, 1, 'changing filters does not issue history requests')
  await button(custom(page), '生成报表').click()
  await result(page).getByText('读取失败', exact('读取失败')).first().waitFor()
  assert.equal(await result(page).locator('tbody tr').count(), 8)
  assert.equal(queries.length, 3)
  assert.ok(queries.slice(1).every(entry => entry.end === Date.parse('2026-12-17T07:00:00+08:00')))
  await capture(page, 'custom-report-1366.png')
  const download = page.waitForEvent('download')
  await button(result(page), '导出 CSV').click()
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.match(csv, /采样最低值.*读取失败/s)
  assert.match(csv, /网关历史/)
  await button(result(page), '打印').click()
  assert.equal(await page.evaluate(() => printCount), 1)

  await button(custom(page), '另存模板').click()
  const save = dialog(page, '另存报表模板')
  await save.getByRole('textbox', exact('模板名称')).fill('园区时段电量')
  await button(save, '保存模板').click()
  await save.waitFor({ state: 'hidden' })
  await button(custom(page), '停用').click()
  await button(custom(page), '启用').waitFor()
  assert.equal(await button(custom(page), '应用模板').isDisabled(), true)
  await button(custom(page), '启用').click()
  await button(custom(page), '改名').click()
  const rename = dialog(page, '重命名模板')
  await rename.getByRole('textbox', exact('模板名称')).fill('园区负荷时段报表')
  await button(rename, '保存模板').click()
  await rename.waitFor({ state: 'hidden' })
  await button(custom(page), '恢复默认').click()
  await result(page).waitFor()
  assert.equal(await result(page).locator('tbody tr').count(), 1)
  await chooseField(custom(page), '模板', { label: '园区负荷时段报表' })
  await button(custom(page), '应用模板').click()
  await result(page).getByText('读取失败', exact('读取失败')).first().waitFor()
  assert.equal(await result(page).locator('tbody tr').count(), 8)
  await page.reload()
  await result(page).getByText('读取失败', exact('读取失败')).first().waitFor()
  assert.equal(await result(page).locator('tbody tr').count(), 8)

  const ownerUrl = page.url()
  changeOwner({ ...person, id: 'another-staff' })
  await page.reload()
  await result(page).waitFor()
  assert.equal(await custom(page).getByRole('option', exact('园区负荷时段报表')).count(), 0)
  changeOwner(person)
  // Changing a hash alone keeps the previous fixture's authenticated session.
  await page.goto(ownerUrl)
  await page.reload()
  await button(custom(page), '删除').click()
  const remove = dialog(page, '删除报表模板')
  await button(remove, '删除模板').click()
  await remove.waitFor({ state: 'hidden' })
  assert.equal(await custom(page).getByRole('option', exact('园区负荷时段报表')).count(), 0)

  const { page: mobile } = await visit({ width: 390, height: 844, mode: 'light' })
  await result(mobile).waitFor()
  assert.equal(await custom(mobile).evaluate(element => element.scrollWidth), await custom(mobile).evaluate(element => element.clientWidth))
  await capture(mobile, 'custom-report-390.png')
  await mobile.emulateMedia({ media: 'print' })
  assert.equal(await mobile.locator('.custom-report-config').isVisible(), false)
  assert.equal(await result(mobile).isVisible(), true)

  const { page: forbidden, queries: foreign } = await visit({ owner: { ...person, siteScope: ['outside'] } })
  await forbidden.getByRole('heading', exact('当前账号没有可访问的站点')).waitFor()
  assert.deepEqual(foreign, [])
  assert.deepEqual(errors, [])
  console.log('Custom report: standard view preserved, dynamic fields/circuits, anchored range, templates, CSV/print, account/site boundaries and mobile passed.')
} finally {
  await browser.close()
  await vite.close()
}
