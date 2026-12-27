import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const vite = await createServer({ configFile: false, root: 'projects/enterprise-demo', publicDir: '../../public',
  plugins: [vue()], cacheDir: '../../node_modules/.vite-alarm-capture', optimizeDeps: { entries: ['index.html'] },
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, fs: { allow: [process.cwd()] } } })
await vite.listen()
const browser = await chromium.launch({ channel: 'msedge' })
const screenshots = process.env.HUINENG_TEST_SCREENSHOTS
const now = Date.parse('2026-12-27T16:00:15.512Z')
const first = { id: 'simulation-4', device: '1号进线', pointId: 'in1.ia', level: 2, message: 'A 相电流越限',
  start: now - 16_000, end: now - 8000 }
const other = { ...first, id: 'simulation-5', pointId: 'in1.ib', message: 'B 相电流越限' }
const communication = { ...first, id: 'simulation-6', pointId: null, message: '站级通信中断' }
const events = [first, other, communication]
const points = [first, other].map((e, index) => ({ id: e.pointId, device: e.device, name: index ? 'B 相电流' : 'A 相电流',
  unit: 'A', time: now, quality: 'good', value: 156 }))
const samples = Array.from({ length: 211 }, (_, i) => ({ time: first.start + (i - 60) * 2000,
  value: i === 60 ? 210.234 : i === 63 ? 224.456 : i === 80 ? 0 : 160 + Math.round(10 * Math.sin(i / 6)), breakBefore: i === 43 }))
  .filter((_, i) => i < 24 || i >= 43)
const data = { alarmId: first.id, point: first.pointId, unit: 'A', gatewayId: 'meter', source: 'ingest',
  start: first.start - 120_000, end: first.start + 300_000, triggerAt: first.start, generatedAt: now, lastReceivedAt: now,
  pointTableVersion: 2, stale: false, state: 'recording', samples: samples.filter(row => row.time <= now), truncated: false }
const complete = { ...data, samples, state: 'closed', generatedAt: data.end + 5000, lastReceivedAt: data.end }
const errors = []
let captures = 0
let respond = route => route.fulfill({ json: data })
async function open(permissions) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce', timezoneId: 'America/Los_Angeles' })
  page.setDefaultTimeout(9000)
  page.on('pageerror', error => errors.push(error.message))
  await page.clock.install({ time: now })
  await page.route('**/api/**', route => {
    const { pathname, searchParams } = new URL(route.request().url())
    const selected = events.find(item => item.id === searchParams.get('id'))
    if (pathname === '/api/session') return route.fulfill({ json: { mode: 'authenticated', user: { id: 'staff',
      username: 'staff', name: '值班员', administrator: false, permissions, siteScope: ['@current-station'] } } })
    if (pathname === '/api/telemetry') return route.fulfill({ json: { timestamp: now, points } })
    if (pathname === '/api/alarms') return route.fulfill({ json: { source: 'ingest', events } })
    if (pathname === '/api/alarm') return route.fulfill({ json: { ...selected, records: [] } })
    if (pathname === '/api/alarm-capture') {
      assert.equal(route.request().method(), 'GET')
      assert.ok(selected?.pointId)
      captures++
      return respond(route, selected)
    }
    if (pathname === '/api/history') return route.fulfill({ json: { source: 'ingest', point: searchParams.get('point'), unit: 'A',
      samples: [samples[0], samples.at(-1)] } })
    return route.fulfill({ json: {} })
  })
  await page.goto(vite.resolvedUrls.local[0] + '#/alarms?view=replay&case=' + first.id)
  await page.getByRole('heading', { name: first.message }).waitFor()
  const notice = page.locator('button[data-notice-close]').first()
  if (await notice.isVisible()) await notice.click()
  return page
}

// Exercise the actual signed receiver and read API in a disposable station.
// Drive the receiver clock so this test need not wait seven minutes.
async function signedStation() {
  const station = spawn('python', ['-B', '-X', 'utf8', '-u', '-c', `
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch
from gateway.client import signed_post
from gateway.model import sampled_values
from gateway.protocol import now_ms
from server import HuinengServer

config = dict(id='capture-meter', secret=token_hex(32), port=1, push=True, mode='simulation')
with TemporaryDirectory() as folder, HuinengServer(0, Path(folder) / 'capture.sqlite3', gateway=config) as app:
    Thread(target=app.serve_forever, daemon=True).start()
    try:
        trigger = now_ms() - 310_000
        at = trigger - 125_000
        with patch('gateway_receiver.now_ms', new=lambda: at):
            for offset in range(-125_000, 305_000, 5000):
                at = trigger + offset
                scenario = 'overload' if 0 <= offset < 45_000 else 'normal'
                values = sampled_values(at, scenario)
                frame = dict(gatewayId=config['id'], customerId='customer', mode=config['mode'], scenario=scenario,
                             sentAt=at, samples={key: [at, value] for key, value in values.items()})
                assert signed_post(app.server_port, '/internal/telemetry', config['secret'].encode(), frame, timeout=3)['ok']
        print(app.server_port)
        input()
    finally:
        app.shutdown()
`], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  const ended = once(station, 'exit')
  const stdout = createInterface({ input: station.stdout })
  try {
    const [port] = await Promise.race([once(stdout, 'line'), ended])
    assert.match(port, /^\d+$/)
    const origin = 'http://127.0.0.1:' + port
    const { events } = await (await fetch(origin + '/api/alarms')).json()
    const event = events.find(row => row.pointId === 'out1.i')
    assert.ok(event?.end)
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1366, height: 930 } })
    page.setDefaultTimeout(9000)
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url())
      await route.fulfill({ response: await route.fetch({ url: origin + url.pathname + url.search }) })
    })
    await page.goto(vite.resolvedUrls.local[0] + '#/alarms?view=replay&case=' + event.id)
    const panel = page.getByRole('region', { name: '现场留档' })
    await panel.getByRole('button', { name: '现场留档', exact: true }).click()
    await panel.getByText(/记录结束 · 85 条/).waitFor({ timeout: 6000 })
    assert.match(await panel.innerText(), /capture-meter/)
    assert.match(await panel.locator('.readout').innerText(), /触发时刻/)
    assert.equal(await panel.locator('[data-series="out1.i"] path').count(), 1)
    const notice = page.locator('button[data-notice-close]').first()
    if (await notice.isVisible()) await notice.click()
    if (screenshots) await page.screenshot({ path: join(screenshots, 'station.png') })
    await panel.getByRole('button', { name: '同步回放' }).click()
    const scene = page.locator('dialog.scene-dialog')
    const timeline = scene.getByLabel('回放进度')
    await timeline.waitFor({ timeout: 8000 })
    const start = Number(await timeline.getAttribute('min'))
    assert.equal(Number(await timeline.getAttribute('max')) - start, 420000)
    assert.equal(Number(await timeline.inputValue()) - start, 120000)
    await scene.locator('.room-line').waitFor()
    assert.equal(await scene.locator('.room-line a[href], .sim-switch-hit').count(), 0)
    await scene.getByLabel('下一帧').click()
    assert.equal(Number(await timeline.inputValue()) - start, 125000)
    await scene.getByText('触发帧', { exact: true }).click()
    assert.equal(Number(await timeline.inputValue()) - start, 120000)
    await scene.getByText('同步读数', { exact: true }).click()
    assert.ok(await scene.locator('.scene-table button').count() > 20)
    if (screenshots) await page.screenshot({ path: join(screenshots, 'scene.png') })
    await scene.getByText('三维设备', { exact: true }).click()
    await scene.locator('.mp-stage').waitFor({ timeout: 10000 })
    assert.equal(await scene.locator('[data-switch-point], .sim-switch-hit, a[href]').count(), 0)
    await page.setViewportSize({ width: 390, height: 844 })
    await scene.getByText('同步读数', { exact: true }).click()
    assert.ok(await scene.evaluate(e => e.scrollWidth <= e.clientWidth + 1))
    await scene.getByLabel('关闭详情').click()
    await page.setViewportSize({ width: 1366, height: 930 })
    const directory = page.getByRole('region', { name: '留档目录' })
    const entry = directory.locator(`button[data-alarm-id="${event.id}"]`)
    await page.getByRole('link', { name: '留档查询', exact: true }).click()
    await directory.waitFor()
    assert.equal(new URLSearchParams(page.url().split('?')[1]).get('view'), 'captures')
    await panel.locator('[data-series]').waitFor()
    await entry.click()
    await panel.locator('[data-series="out1.i"]').waitFor()
    await panel.getByText(/记录结束 · 85 条/).waitFor()
    if (screenshots) await page.screenshot({ path: join(screenshots, 'directory.png') })
    await page.setViewportSize({ width: 390, height: 860 })
    await page.getByRole('button', { name: '展开留档目录', exact: true }).click()
    await entry.waitFor()
    if (screenshots) await page.screenshot({ path: join(screenshots, 'directory-390.png') })
    await entry.click()
    await entry.waitFor({ state: 'hidden' })
    await panel.locator('[data-series="out1.i"]').waitFor()
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 860 })
      await page.waitForTimeout(150)
      assert.ok(await panel.evaluate(el => [el, el.closest('main'), document.documentElement]
        .every(n => n.scrollWidth <= n.clientWidth + 1)), width + 'px directory overflow')
      assert.ok(await panel.locator('.comparison-canvas text').filter({ hasText: /^\d\d:\d\d:\d\d$/ }).count() >= 2)
      if (screenshots) await page.screenshot({ path: join(screenshots, 'selection-' + width + '.png') })
    }
    await page.setViewportSize({ width: 1366, height: 930 })
    await chooseField(page, '留档测点', 'out1.i')
    await directory.locator('button[data-alarm-id]:not([data-alarm-id="' + event.id + '"])').first().waitFor({ state: 'hidden' })
    await entry.waitFor()
    const observe = () => page.waitForResponse(reply => {
      const { pathname, searchParams } = new URL(reply.url())
      return pathname === '/api/alarm-captures' && searchParams.get('point') === 'out1.i' &&
        searchParams.get('days') === '1' && reply.status() === 200
    })
    await Promise.all([observe(), page.getByRole('button', { name: '24 小时', exact: true }).click()])
    await Promise.all([observe(), page.getByRole('button', { name: '刷新留档目录' }).click()])
    await entry.waitFor()
    assert.equal(await directory.locator('button[data-alarm-id]').count(), 1)
    if (screenshots) await page.screenshot({ path: join(screenshots, 'directory-filtered.png') })
    await page.locator('main .detail').getByRole('link', { name: '事故追忆' }).click()
    await page.locator('#alarm-case-title').waitFor()
    const query = new URLSearchParams(page.url().split('?')[1])
    assert.equal(query.get('case'), event.id)
    assert.equal(query.get('view'), 'replay')
    assert.equal(await panel.getByRole('button', { name: '现场留档', exact: true }).getAttribute('aria-expanded'), 'false')
    await page.close()
  } finally {
    if (station.exitCode === null) station.stdin.end('\n')
    await ended
  }
}

try {
  const page = await open(['alarms.view', 'analysis.view'])
  const panel = page.getByRole('region', { name: '现场留档' })
  const button = name => panel.getByRole('button', { name })
  const toggle = button('现场留档').and(panel.locator('[aria-expanded]'))
  const refresh = button('刷新现场留档')
  assert.equal(captures, 0)
  await toggle.click()
  await panel.getByText(/记录中 · /).waitFor()
  assert.equal(captures, 1)
  const readout = panel.locator('.readout')
  assert.match(await readout.innerText(), /2026-12-27 23:59:59.512/)
  assert.match(await readout.innerText(), /210.234 A/)
  assert.equal(await panel.locator('.comparison-reference').count(), 2)
  assert.equal(await panel.locator('[data-gap-count="1"] path').count(), 2)
  await button('下一条原始读数').click()
  assert.match(await readout.innerText(), /2026-12-28 00:00:01.512/)
  await panel.locator('.comparison-plot').press('ArrowLeft')
  assert.match(await readout.innerText(), /触发时刻/)
  await button('定位下一处间断').click()
  assert.match(await readout.innerText(), /相隔 40 秒/)
  await button(/最大值/).click()
  assert.match(await readout.innerText(), /224.456 A/)
  respond = route => route.fulfill({ json: complete })
  await page.clock.fastForward(11_000)
  await panel.getByText(/记录结束 · /).waitFor()
  assert.equal(captures, 2)
  assert.match(await readout.innerText(), /224.456 A/)
  await button(/最小值/).click()
  assert.match(await readout.innerText(), /\b0 A/)
  await button(/触发值/).click()
  await page.clock.fastForward(11_000)
  assert.equal(captures, 2)
  const download = page.waitForEvent('download')
  await button('导出 CSV').click()
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.equal(csv.trim().split('\n').length, samples.length + 1)
  assert.match(csv, /"2026-12-27 23:59:59.512",0,210.234,"否"/)
  const plot = await panel.locator('.comparison-canvas').boundingBox()
  await page.mouse.move(plot.x + 0.23 * plot.width, plot.y + 80)
  await page.mouse.down()
  await page.mouse.move(plot.x + 0.45 * plot.width, plot.y + 80, { steps: 5 })
  await page.mouse.up()
  await button('完整时段').click()
  await button(/触发值/).click()
  for (const width of [1440, 900, 390, 320]) {
    await page.setViewportSize({ width, height: 960 })
    await panel.scrollIntoViewIfNeeded()
    await page.waitForTimeout(150)
    const overflow = await panel.evaluate(el => [el, el.closest('main'), document.documentElement].map(n => n.scrollWidth - n.clientWidth))
    assert.ok(overflow.every(px => px <= 1), width + 'px overflow ' + overflow)
    if (screenshots) await page.screenshot({ path: join(screenshots, width + '.png') })
  }
  respond = route => route.fulfill({ status: 503 })
  await refresh.click()
  await panel.getByText(/保留上次留档/).waitFor()
  assert.match(await panel.innerText(), /最近接收/)
  respond = route => route.fulfill({ status: 403 })
  await refresh.click()
  await panel.getByText(/无现场留档访问权限/).waitFor()
  assert.equal(await readout.count(), 0)
  respond = route => route.fulfill({ status: 404 })
  await refresh.click()
  await panel.getByText(/暂无现场留档/).waitFor()
  respond = route => route.fulfill({ json: { ...complete, point: other.pointId } })
  await refresh.click()
  await panel.getByText(/留档读取失败/).waitFor()
  const dense = Array.from({ length: 5000 }, (_, i) => ({
    time: first.start + (i - 1500) * 80, value: i % 37, breakBefore: i === 2399,
  }))
  respond = route => route.fulfill({ json: { ...complete, samples: dense, truncated: true, stale: true } })
  await refresh.click()
  await panel.getByText('记录已截断').waitFor()
  assert.match(await panel.innerText(), /采集已失效/)
  assert.match(await panel.locator('.steps').innerText(), /1501 \/ 5000/)
  await button('定位下一处间断').click()
  assert.match(await panel.locator('.steps').innerText(), /2400 \/ 5000/)
  let finish
  const delayed = new Promise(resolve => { finish = resolve })
  respond = async route => { await delayed; await route.fulfill({ json: complete }) }
  const nextRequest = page.waitForRequest('**/api/alarm-capture?*')
  await refresh.click()
  await nextRequest
  await chooseField(page, '告警', other.id)
  await page.getByRole('heading', { name: other.message }).waitFor()
  finish()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  respond = route => route.fulfill({ json: { ...complete, alarmId: other.id, point: other.pointId, state: 'unavailable', samples: [] } })
  await toggle.click()
  await panel.getByText(/暂无现场留档/).waitFor()
  assert.equal(await readout.count(), 0)
  await chooseField(page, '告警', communication.id)
  await page.getByRole('heading', { name: communication.message }).waitFor()
  assert.equal(await panel.count(), 0)
  await page.close()
  const restricted = await open(['alarms.view', 'monitor.view'])
  assert.equal(await restricted.getByRole('region', { name: '现场留档' }).count(), 0)
  await restricted.close()
  await signedStation()
  assert.deepEqual(errors, [])
  console.log('Alarm capture browser checks passed')
} finally {
  await browser.close()
  await vite.close()
}
