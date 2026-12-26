import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const vite = await createServer({ cacheDir: 'node_modules/.vite-data-query',
  server: { host: '127.0.0.1', port: 18765, hmr: false, fs: { allow: [process.cwd()] } } })
await vite.listen()
const origin = new URL(vite.resolvedUrls.local[0]).origin
const browser = await chromium.launch({ channel: 'msedge' })
const now = Date.parse('2026-12-17T04:00:00Z')
const six = Date.parse('2026-12-16T22:00:00Z')
const midnight = Date.parse('2026-12-16T16:00:00Z')
const minute = 60_000
const errors = []
const downloads = process.env.HUINENG_TEST_SCREENSHOTS
const exact = name => ({ name, exact: true })
const login = { mode: 'authenticated', user: { id: 'query-fixture', username: 'query-fixture', name: '分析值班员', administrator: false,
  permissions: ['analysis.view'], mustChangePassword: false, siteScope: ['@current-station'] } }
const points = [
  { id: 'in1.p', name: '有功功率', device: '1号进线', unit: 'kW', value: 18.1 },
  { id: 'out2.p', name: '有功功率', device: '2号出线', unit: 'kW', value: null },
  { id: 'in1.s', name: '开关状态', device: '1号进线', unit: '', value: 0 },
].map(point => ({ ...point, time: now, quality: point.value === null ? 'stale' : 'good' }))
const power = [{ time: six, value: 0 }, { time: six + minute, value: null }, { time: six + 2 * minute, value: 18.1 },
  { time: six + 120 * minute, value: 5 }, { time: six + 357 * minute, value: -4 }, { time: now, value: 999 }]
const basis = [{ time: midnight, value: 0 }, { time: midnight + minute, value: 0 }]
const switches = [{ time: six, value: 0 }, { time: six + minute, value: 1 }, { time: six + 2 * minute, value: null },
  { time: six + 3 * minute, value: 0 }, { time: six + 4 * minute, value: 1 }, { time: six + 25 * minute, value: 0 }]
const main = page => page.locator('.data-query-page')
const button = (page, name) => main(page).getByRole('button', exact(name))
const result = page => page.locator('.query-result')
const body = page => page.locator('.query-table tbody')

async function visit({ width = 1366, mode = 'dark', session = login, tab } = {}) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
  await page.clock.setFixedTime(now)
  page.setDefaultTimeout(7000)
  page.on('pageerror', error => errors.push(error.stack || error.message))
  await page.addInitScript(mode => localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode, accent: 'blue', shape: 'flat' })), mode)
  const queries = []
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/session') return route.fulfill({ json: session })
    if (url.pathname === '/api/telemetry') return route.fulfill({ json: { timestamp: now, scenario: 'normal', points } })
    if (url.pathname !== '/api/history') return route.fulfill({ json: {} })
    const point = url.searchParams.get('point')
    const hours = Number(url.searchParams.get('hours'))
    queries.push({ point, hours })
    const samples = point === 'in1.s' ? switches : point === 'out2.p' ? [{ time: six, value: null }] : hours >= 24 ? [...basis, ...power] : power
    return route.fulfill({ json: { point, unit: point === 'in1.s' ? '' : 'kW', source: 'simulation', samples } })
  })
  await page.goto(origin + '/#/data-query' + (tab ? `?tab=${tab}` : ''))
  return { page, queries }
}

async function snapshot(page, name) {
  if (downloads) await page.screenshot({ path: join(downloads, name) })
}

try {
  const { page, queries } = await visit()
  await page.getByRole('heading', { name: '数据查询', level: 1 }).waitFor()
  await result(page).getByText(/网关历史/).waitFor()
  assert.deepEqual(queries, [{ point: 'in1.p', hours: 6 }])
  const end = page.getByLabel('结束时间', { exact: true })
  await end.fill('2026-12-17T05:59')
  await button(page, '查询').click()
  await main(page).getByRole('alert').getByText(/结束时刻须晚于起始时刻/).waitFor()
  await end.fill('2026-12-17T12:00')
  await main(page).getByText('筛选条件已更新，请查询。', exact('筛选条件已更新，请查询。')).waitFor()
  assert.equal(queries.length, 1)
  await button(page, '查询').click()
  await result(page).getByText(/网关历史/).waitFor()
  assert.deepEqual(queries.at(-1), { point: 'in1.p', hours: 6 })
  assert.equal(queries.length, 2)
  assert.equal(await body(page).locator('tr').count(), 5)
  assert.equal(await body(page).getByText('0', exact('0')).count(), 1)
  assert.equal(await body(page).getByText('缺测', exact('缺测')).count(), 1)
  assert.equal(await body(page).getByText('999', exact('999')).count(), 0)

  const header = page.locator('.query-table thead th').first()
  assert.equal(await header.getAttribute('aria-sort'),'descending')
  assert.match(await body(page).locator('tr').first().innerText(),/11:57:00/)
  await header.getByRole('button').click()
  assert.equal(await header.getAttribute('aria-sort'),'ascending')
  assert.match(await body(page).locator('tr').first().innerText(),/06:00:00/)
  const first = page.locator('.coverage-timeline button').first()
  await first.click()
  assert.equal(await first.getAttribute('aria-pressed'),'true')
  assert.equal(await body(page).locator('tr').count(),3)
  await button(page, '缺测 1').click()
  assert.equal(await body(page).locator('tr').count(),1)
  const [segmentFile]=await Promise.all([page.waitForEvent('download'), button(page, '导出 CSV').click()])
  const segment=await readFile(await segmentFile.path(),'utf8')
  assert.ok(segment.includes('样本筛选') && segment.includes('缺测') && !segment.includes('18.1'))
  await button(page, '全部时段').click()
  assert.equal(await body(page).locator('tr').count(),5)
  await button(page, '极值查询').click()
  const maximum = body(page).getByRole('row').filter({ hasText: '最大值' })
  const minimum = body(page).getByRole('row').filter({ hasText: '最小值' })
  assert.match(await maximum.innerText(), /18\.1.*06:02:00/s)
  assert.match(await minimum.innerText(), /-4.*11:57:00/s)
  await snapshot(page, 'data-query-extrema-1366.png')

  await button(page, '区间统计').click()
  assert.equal(await body(page).locator('tr').count(), 6)
  await button(page, '按日').click()
  assert.equal(await body(page).locator('tr').count(), 1)
  await button(page, '按数值区间').click()
  const ranges = page.getByRole('region', exact('数值区间分布'))
  await ranges.waitFor()
  assert.equal(await ranges.locator('tbody tr').count(), 6)
  const form = page.getByRole('dialog', exact('新增区间方案'))
  await button(page, '新增方案').click()
  await form.getByLabel('方案名称').fill('负载分组')
  await form.getByLabel('区间名 1').fill('负值')
  await form.getByLabel('上界 1').fill('0')
  await form.getByLabel('下界 2').fill('-1')
  await button(page, '保存方案').click()
  await form.getByText(/区间重叠/).waitFor()
  await form.getByLabel('下界 2').fill('0')
  await button(page, '保存方案').click()
  await ranges.getByText('负值').waitFor()
  assert.equal(queries.length, 2, '改变分组和保存方案不应重查历史')
  await button(page, '新增方案').click()
  await form.getByLabel('方案名称').fill('另一分组')
  await button(page, '移除区间 4').click()
  await button(page, '保存方案').click()
  await chooseField(main(page), '区间方案', { label: '负载分组' })
  await snapshot(page, 'data-query-distribution-1366.png')
  const [rangesFile] = await Promise.all([page.waitForEvent('download'),button(page, '导出 CSV').click()])
  const rangesCsv = await readFile(await rangesFile.path(), 'utf8')
  assert.match(rangesCsv, /负载分组.*负值.*25%/)
  assert.match(rangesCsv, /缺测.*无效样本或未覆盖.*1/)
  const [pdf] = await Promise.all([page.waitForEvent('download'),button(page, '导出 PDF').click()])
  assert.match(pdf.suggestedFilename(), /负载分组\.pdf$/)
  assert.equal((await readFile(await pdf.path())).subarray(0,4).toString(), '%PDF')
  if (downloads) await pdf.saveAs(join(downloads, 'data-query-distribution.pdf'))
  await page.reload()
  await ranges.getByText('负值').waitFor()
  await button(page, '删除').click()
  await button(page, '确认删除').click()
  assert.equal(await ranges.getByText('负值').count(), 0)
  await button(page, '同比/环比').click()
  await body(page).getByText('基数为 0', exact('基数为 0')).first().waitFor()
  assert.deepEqual(queries.at(-1), { point: 'in1.p', hours: 24 })
  await button(page, '同比').click()
  await result(page).getByText(/去年同期未被当前历史数据覆盖，暂无基期/).waitFor()
  await snapshot(page, 'data-query-comparison-1366.png')
  const download = page.waitForEvent('download')
  await button(page, '导出 CSV').click()
  const file = await download
  assert.equal(file.suggestedFilename(), '同比环比-in1.p-2026-12-17.csv')
  assert.match(await readFile(await file.path(), 'utf8'), /网关历史.*暂无基期/s)

  await button(page, '变位分析').click()
  await button(page, '查询').click()
  await result(page).getByText(/检出 2 次变位/).waitFor()
  assert.equal(await body(page).locator('tr').count(), 2)
  assert.deepEqual(queries.at(-1), { point: 'in1.s', hours: 6 })

  const { page: mobile } = await visit({ width: 390, mode: 'light', tab: 'statistics' })
  await result(mobile).getByRole('heading', exact('区间统计')).waitFor()
  assert.equal(await main(mobile).evaluate(element => element.scrollWidth), await main(mobile).evaluate(element => element.clientWidth))
  await snapshot(mobile, 'data-query-statistics-390.png')
  await chooseField(mobile, '测点', 'out2.p')
  assert.equal(await result(mobile).count(), 0)
  await button(mobile, '查询').click()
  await result(mobile).getByText('所选时段的样本全部缺测。', exact('所选时段的样本全部缺测。')).waitFor()
  await button(mobile, '按数值区间').click()
  await main(mobile).getByRole('region', exact('数值区间分布')).getByText('缺测', exact('缺测')).waitFor()
  assert.equal(await main(mobile).evaluate(element => element.scrollWidth - element.clientWidth), 0)
  await snapshot(mobile, 'data-query-distribution-390.png')
  await button(mobile, '新增方案').click()
  await button(mobile, '添加区间').click()
  await snapshot(mobile, 'data-query-distribution-editor-390.png')
  await button(mobile, '取消').click()

  const denied = { ...login, user: { ...login.user, siteScope: ['other-site'] } }
  const { page: foreign, queries: foreignQueries } = await visit({ session: denied })
  await foreign.getByRole('heading', exact('当前账号没有可访问的站点')).waitFor()
  assert.deepEqual(foreignQueries, [])
  assert.deepEqual(errors, [])
  console.log('Data query: sample boundaries, zero/missing, extrema, interval statistics, YoY/no basis, MoM/zero basis, switch events, export and site isolation passed.')
} finally {
  await browser.close()
  await vite.close()
}
