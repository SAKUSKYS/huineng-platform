import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const vite = await createServer({ configFile: false, root: 'projects/enterprise-demo', publicDir: '../../public',
  plugins: [vue()], cacheDir: '../../node_modules/.vite-alarm-analysis',
  optimizeDeps: { entries: ['index.html'] }, server: { host: '127.0.0.1', port: 18767, watch: null, hmr: false, fs: { allow: [process.cwd()] } } })
await vite.listen()
const origin = new URL(vite.resolvedUrls.local[0]).origin
const browser = await chromium.launch({ channel: 'msedge' })
const screenshots = process.env.HUINENG_TEST_SCREENSHOTS
const now = Date.parse('2026-12-17T10:00:00Z')
const minute = 60_000
const occurrence = now - 90 * minute
const main = { id: 'simulation-33', device: '1号进线', pointId: 'in1.i', level: 2, message: '进线电流高于上限', start: occurrence,
  end: occurrence + 7 * minute, acknowledgedAt: occurrence + 2 * minute, workOrderId: null }
const repeats = { ...main, id: 'simulation-31', start: occurrence - 42 * minute, end: occurrence - 39 * minute, acknowledgedAt: null }
const other = { ...main, id: 'simulation-34', device: '空调回路', pointId: 'out3.i', message: '空调电流高于上限', start: occurrence + 4 * minute,
  end: null, workOrderId: 'WO-000023', acknowledgedAt: null }
const communication = { ...main, id: 'simulation-30', device: '园区站', pointId: null, level: 3, message: '站级通信中断', start: occurrence - 57 * minute,
  end: occurrence - 35 * minute, acknowledgedAt: occurrence - 45 * minute }
const points = [['in1.i', '1号进线', 'A', '电流'], ['in1.p', '1号进线', 'kW', '有功功率'], ['out3.i', '空调回路', 'A', '电流']]
  .map(([id, device, unit, name]) => ({ id, name, device, unit, value: 44, quality: 'good', time: now }))
const errorLog = []
const exact = name => ({ name, exact: true })
const heading = (p, name) => p.getByRole('heading', exact(name))
const link = (p, name) => p.getByRole('link', exact(name))
const button = (p, name) => p.getByRole('button', exact(name))
const dialog = (p, name) => p.getByRole('dialog', exact(name))
const operator = ['alarms.view', 'alarms.manage', 'analysis.view', 'workorders.view', 'workorders.manage']

async function setup({ width = 1366, mode = 'dark', shape = 'flat', permissions = operator, siteScope = ['@current-station'] } = {}) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
  page.setDefaultTimeout(7500)
  page.on('pageerror', error => errorLog.push(error.stack || error.message))
  await page.clock.setFixedTime(now)
  await page.addInitScript(value => localStorage.setItem('huineng.appearance.v1', JSON.stringify(value)), { mode, shape, accent: 'blue' })
  const requests = []
  let saved = null
  let body = null
  const priorOrder = { id: other.workOrderId, alarmId: other.id, inspectionRecordId: null, device: other.device, title: '空调回路复核', description: '复核过流记录',
    assignee: '运维人员', status: 'in_progress', priority: 'urgent', createdAt: occurrence + 5 * minute, updatedAt: occurrence + 12 * minute,
    completedAt: null, revision: 1, records: [{ kind: 'assignment', time: occurrence + 7 * minute, actor: '调度', message: '已指派运维人员' }] }
  const orderFor = key => saved?.id === key ? saved : priorOrder
  const alarmsFor = () => [other, saved ? { ...main, workOrderId: saved.id } : main, repeats, communication]

  await page.route('**/api/**', route => {
    const { pathname: path, searchParams } = new URL(route.request().url())
    requests.push({ path, method: route.request().method(), point: searchParams.get('point'), hours: searchParams.get('hours'), end: searchParams.get('end') })
    if (path === '/api/session') return route.fulfill({ json: { mode: 'authenticated', user: { id: 'analysis-staff', username: 'analysis-staff', name: '分析员',
      administrator: false, mustChangePassword: false, permissions, siteScope } } })
    if (path === '/api/telemetry') return route.fulfill({ json: { scenario: 'normal', timestamp: now, points } })
    if (path === '/api/alarms') return route.fulfill({ json: { source: 'simulation', events: alarmsFor() } })
    if (path === '/api/alarm') {
      const selected = alarmsFor().find(item => item.id === searchParams.get('id'))
      if (!selected) return route.fulfill({ status: 404, json: {} })
      return route.fulfill({ json: { ...selected, records: selected.id === main.id ? [
        { kind: 'acknowledge', time: occurrence + 2 * minute, actor: '值班员', message: '已查看' },
        { kind: 'note', time: occurrence + 4 * minute, actor: '值班员', message: '核对进线电流读数' },
      ] : [] } })
    }
    if (path === '/api/history') {
      const point = searchParams.get('point')
      const time = point === 'out3.i' ? other.start : occurrence
      const samples = [[-12, 40], [-10, 44], [0, 56], [10, null], [20, null], [35, 65], [40, 68], [60, 46]]
        .map(([offset, value]) => ({ time: time + offset * 1000, value }))
      return route.fulfill({ json: { point, unit: point === 'in1.p' ? 'kW' : 'A', source: 'simulation', samples } })
    }
    if (path === '/api/workorders' && route.request().method() === 'POST') {
      body = route.request().postDataJSON()
      saved = { ...priorOrder, ...body, id: 'WO-000024', status: 'pending', records: [], createdAt: now, updatedAt: now }
      return route.fulfill({ status: 201, json: saved })
    }
    if (path === '/api/workorders') return route.fulfill({ json: searchParams.has('id') ? orderFor(searchParams.get('id')) : { orders: [priorOrder, ...(saved ? [saved] : [])], devices: [main.device, other.device] } })
    return route.fulfill({ json: {} })
  })
  return { page, requests, posted: () => body }
}

async function capture(page, file) { if (screenshots) await page.screenshot({ path: join(screenshots, file) }) }

async function readSimulatedService() {
  const root = await realpath(tmpdir())
  const temporary = await realpath(await mkdtemp(join(root, 'huineng-replay-')))
  assert.equal(dirname(temporary), root)
  // The standalone launcher now waits for a paired gateway. Replay gateway
  // samples into a disposable push station, including one current excursion.
  const service = spawn('python', ['-B', '-X', 'utf8', '-c', `
import sys, secrets
from pathlib import Path
from unittest.mock import patch
from gateway.model import sampled_values
from gateway.protocol import now_ms
from server import HuinengServer
config = dict(id='qa-meter', secret=secrets.token_hex(32), port=1, push=True, mode='simulation')
with HuinengServer(0, Path(sys.argv[1]), gateway=config) as station:
    event = now_ms() - 90 * 60 * 1000
    with patch('gateway_receiver.now_ms', new=lambda: event - 1800000):
        for at in range(event - 1800000, event + 1800001, 6000):
            current = sampled_values(at, 'normal')['in1.i']
            if event <= at < event + 60000:
                current = 220
            else:
                current = min(201, current)
            assert station.monitoring.accept(dict(gatewayId='qa-meter', customerId='customer',
                mode='simulation', scenario='normal', sentAt=at, samples={'in1.i':[at,current]}))
    print(f'http://127.0.0.1:{station.server_port}', flush=True)
    station.serve_forever()
`, join(temporary, 'events.sqlite3')], { windowsHide: true })
  const exited = once(service, 'exit')
  service.stderr.resume()
  try {
    const backend = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Temporary station did not start.')), 30000)
      service.once('error', error => { clearTimeout(timeout); reject(error) })
      service.stdout.on('data', bytes => {
        const address = bytes.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
        if (address) { clearTimeout(timeout); resolve(address) }
      })
    })
    const feed = await (await fetch(backend + '/api/alarms')).json()
    const event = feed.events.find(item => item.pointId && item.end && item.start < Date.now() - 45 * minute)
    assert.ok(event, 'the temporary station seeds a recovered load alarm with a recorded point')
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, reducedMotion: 'reduce' })
    await page.route('**/api/**', async route => {
      const address = new URL(route.request().url())
      await route.fulfill({ response: await route.fetch({ url: backend + address.pathname + address.search }) })
    })
    await page.goto(`${origin}/#/alarms?view=replay&case=${event.id}`)
    await page.locator('.alarm-replay-chart [data-series] path').first().waitFor()
    const vertices = await page.locator('.alarm-replay-chart [data-series] path').evaluateAll(paths =>
      paths.reduce((count, element) => count + (element.getAttribute('d').match(/L/g)?.length ?? 0), 0))
    assert.ok(vertices > 150, `temporary station replay should have dense readable samples, got ${vertices}`)
    assert.match(await page.locator('.alarm-replay-footer').innerText(), /仿真历史/)
    const notice = page.locator('button[data-notice-close]').first()
    if (await notice.isVisible()) await notice.click()
    await capture(page, 'alarm-replay-local-1366.png')
    await page.close()
  } finally {
    service.kill()
    await exited
    await rm(temporary, { recursive: true, force: true })
  }
}

try {
  const { page, requests, posted } = await setup()
  await page.goto(origin + '/#/alarms')
  await link(page, '告警统计').click()
  await heading(page, '发生趋势').waitFor()
  const initialNotice = page.locator('button[data-notice-close]').first()
  if (await initialNotice.isVisible()) {
    await initialNotice.click()
    await initialNotice.waitFor({ state: 'hidden' })
  }
  assert.equal(await page.locator('.alarm-breakdown-label').getByText('越限', exact('越限')).count(), 1)
  await capture(page, 'alarm-statistics-1366.png')
  await page.getByRole('region', exact('告警类型')).getByRole('link', { name: /越限/ }).click()
  assert.match(page.url(), /type=threshold/)
  assert.equal(await page.locator('[data-alarm-id]').count(), 3)
  assert.deepEqual(requests.filter(item => item.path === '/api/history' || item.path === '/api/workorders'), [])

  const activeRow = page.locator(`[data-alarm-id="${main.id}"]`)
  await link(activeRow, '追忆').click()
  await heading(page, main.message).waitFor()
  await page.locator('.comparison-reference').getByText('发生', exact('发生')).waitFor()
  assert.equal(await page.locator('.comparison-reference').getByText('恢复', exact('恢复')).count(), 1)
  assert.ok(await page.locator('.alarm-replay-chart [data-series] path').count() >= 2)
  await page.getByText('核对进线电流读数', exact('核对进线电流读数')).waitFor()
  assert.deepEqual(requests.find(item => item.path === '/api/history'), {
    path: '/api/history', method: 'GET', point: 'in1.i', hours: '1', end: String(occurrence + 30 * minute),
  })
  await capture(page, 'alarm-replay-1366.png')

  await chooseField(page, '相关测点', 'in1.p')
  await page.locator('.comparison-canvas text').getByText('kW', exact('kW')).waitFor()
  await link(page, '故障分析').click()
  await heading(page, '重复发生').waitFor()
  await page.getByRole('region', exact('同期告警')).getByRole('link', exact('空调电流高于上限')).waitFor()
  await page.getByRole('region', exact('重复发生')).getByRole('link', exact(main.message)).waitFor()
  await capture(page, 'alarm-faults-1366.png')
  await link(page, '创建工单').click()
  const form = dialog(page, '创建告警工单')
  await form.getByRole('textbox', exact('工单标题')).waitFor()
  assert.equal(posted(), null)
  await button(form, '保存工单').click()
  await dialog(page, '工单详情').waitFor()
  assert.equal(posted().alarmId, main.id)
  assert.equal(posted().device, main.device)

  const { page: mobile } = await setup({ width: 390, mode: 'light' })
  await mobile.goto(`${origin}/#/alarms?view=replay&case=${other.id}`)
  await heading(mobile, other.message).waitFor()
  await mobile.getByText('已指派运维人员', exact('已指派运维人员')).waitFor()
  assert.equal(await mobile.locator('.alarms-view').evaluate(element => element.scrollWidth), await mobile.locator('.alarms-view').evaluate(element => element.clientWidth))
  await capture(mobile, 'alarm-replay-390.png')

  const { page: limited, requests: deniedReads } = await setup({ permissions: ['alarms.view'] })
  await limited.goto(`${origin}/#/alarms?view=replay&case=${other.id}`)
  await limited.getByText('当前账号没有历史测点查看权限。', exact('当前账号没有历史测点查看权限。')).waitFor()
  assert.equal(await link(limited, '查看工单').count(), 0)
  assert.ok(!deniedReads.some(item => item.path === '/api/history' || item.path === '/api/workorders'))
  await limited.goto(`${origin}/#/alarms?alarm=${other.id}&makeOrder=1`)
  await dialog(limited, '告警处置详情').waitFor()
  assert.equal(await button(limited, '保存工单').count(), 0)

  const { page: foreign, requests: outside } = await setup({ siteScope: ['other-site'] })
  await foreign.goto(`${origin}/#/alarms?view=replay&case=${other.id}`)
  await heading(foreign, '当前账号没有可访问的站点').waitFor()
  assert.ok(!outside.some(item => ['/api/alarms', '/api/alarm', '/api/history', '/api/workorders'].includes(item.path)))
  await readSimulatedService()
  assert.deepEqual(errorLog, [])
  console.log('Alarm analysis: statistics drilldown, event-anchored gap-aware replay, correlation, work order link and permission boundaries passed.')
} finally {
  await browser.close()
  await vite.close()
}
