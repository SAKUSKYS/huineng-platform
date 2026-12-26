// Build with vite build --outDir .qa/field-build (or set FIELD_BUILD).
// The server has an isolated database. All gateway actions are intercepted in the page.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const service = spawn('python', ['-B', '-X', 'utf8', '-u', '-c', `
from server import HuinengServer
from tempfile import TemporaryDirectory
from pathlib import Path
from threading import Thread
import sys
with TemporaryDirectory() as tmp, HuinengServer(0, Path(tmp)/'test.sqlite3', dist=Path(sys.argv[1])) as app:
    Thread(target=app.serve_forever, daemon=True).start()
    print(app.server_port)
    try:
        input()
    finally:
        app.shutdown()
`, resolve(process.env.FIELD_BUILD || '.qa/field-build')], { stdio: ['pipe','pipe','inherit'], windowsHide: true })
const exit = once(service, 'exit')
const port = createInterface({ input: service.stdout })
let browser
try {
  const [number] = await Promise.race([once(port, 'line'), exit])
  assert.match(number, /^\d+$/)
  const origin = 'http://127.0.0.1:' + number
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ?
    { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce', timezoneId: 'America/New_York' })
  page.setDefaultTimeout(7000)
  const errors = [], actions = [], roles = []
  page.on('pageerror', error => errors.push(error.message))
  const start = Date.parse('2026-01-01T00:00:00Z')
  const batch = { start: start + 40000, end: start + 42000, count: 2, receivedAt: start + 55000 }
  const queue = { enabled: true, paused: false, pending: 0, oldestAt: null, latestAt: null, replayed: 0,
    lastReplayAt: null, expired: 0, bytes: 0, healthy: true, error: null }
  const status = { gatewayId: 'demo-edge', mode: 'simulation', canSimulate: true, serverTime: start + 60000,
    intervalMs: 1000, connected: true, outbox: queue, backfill: { frames: 0, lastReceivedAt: null,
      firstSampleAt: null, lastSampleAt: null, ranges: [] } }
  let denied = false
  await page.route('**/*', route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/api/edge-collection') {
      roles.push(req.headers()['x-role'])
      if (denied) return route.fulfill({ status: 403, json: {} })
      if (req.method() === 'POST') {
        const body = req.postDataJSON()
        actions.push(body)
        const paused = body.action === 'pause'
        status.connected = !paused
        Object.assign(queue, { paused, pending: paused ? 2 : 0, bytes: paused ? 2048 : 0,
          oldestAt: paused ? batch.start : null, latestAt: paused ? batch.end : null,
          replayed: paused ? 0 : 2, lastReplayAt: paused ? null : batch.receivedAt })
        if (!paused) status.backfill = { frames: 2, lastReceivedAt: batch.receivedAt, firstSampleAt: batch.start,
          lastSampleAt: batch.end, ranges: [batch] }
      }
      return route.fulfill({ json: status })
    }
    if (req.method() !== 'GET') return route.abort()
    if (url.pathname === '/api/history') {
      const samples = [{ time: start, value: 10 }, { time: start + 60000, value: 20 }]
      const point = url.searchParams.get('point')
      if (url.searchParams.get('hours') === '1' && point === 'in1.p') {
        samples.splice(1, 0, { time: batch.start, value: 0, backfilled: true, receivedAt: batch.receivedAt })
      }
      return route.fulfill({ json: { point, samples, unit: 'kW', source: 'simulation',
        backfillRanges: point === 'in1.p' ? [batch] : [] } })
    }
    return route.continue()
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const panel = page.getByRole('region', { name: '现场采集', exact: true })
  const snap = async label => {
    const width = await page.locator('main.business-page').evaluate(async el => {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      return el.scrollWidth - el.clientWidth
    })
    assert.ok(width <= 1, label + ' horizontal overflow: ' + width)
    if (process.env.FIELD_SHOTS) {
      await mkdir(process.env.FIELD_SHOTS, { recursive: true })
      await page.screenshot({ path: join(process.env.FIELD_SHOTS, label + '.png') })
    }
  }
  const download = async name => {
    const [file] = await Promise.all([page.waitForEvent('download'), button(name).click()])
    return readFile(await file.path(), 'utf8')
  }
  await page.goto(origin + '/#/settings')
  const nav = page.getByRole('navigation', { name:'设置分区' })
  await nav.getByRole('searchbox').fill('离线')
  assert.equal(roles.length, 0)
  await nav.getByRole('link', { name: '现场采集' }).click()
  await panel.getByText('实时上报中').waitFor()
  await panel.getByText('暂无离线补传记录').waitFor()
  assert.equal(await panel.locator('.point-review').count(), 0)
  assert.equal(page.url(), origin + '/#/settings?tab=edge')
  await button('暂停上报').press('Enter')
  await panel.getByText('上报已暂停').waitFor()
  assert.match(await panel.innerText(), /08:00:40 – 08:00:42/)
  await snap('edge-paused')
  queue.pending = 3
  await panel.locator('.metrics dd').first().filter({ hasText: '3' }).waitFor()
  await button('恢复上报').click()
  await panel.getByRole('table').waitFor()
  await panel.getByText(/本站未提供最近批次的逐点记录/).waitFor()
  assert.doesNotMatch(await panel.innerText(), /实写/)
  assert.match(await panel.innerText(), /08:00:55/)
  assert.deepEqual(actions, [{ action: 'pause' }, { action: 'resume' }])
  assert.ok(roles.every(role => role === 'operator'))
  const gap = { receivedAt:batch.receivedAt, total:4, written:1, duplicate:1, expired:1, skipped:1, truncated:false,
    details:[
      { pointId:'in1.q', time:start - 8 * 86400000 + 125, sentAt:batch.start, reason:'expired' },
      { pointId:'in1.p', time:batch.start, sentAt:batch.end, reason:'duplicate' },
      { pointId:'in1.p', time:batch.start, sentAt:batch.start, reason:'written' },
    ] }
  const receipt = panel.getByRole('table', {name:'离线补传记录'})
  const first = {...batch, counts:{total:4, written:1, duplicate:1, expired:1, skipped:1}}
  Object.assign(status.backfill, { pointReview:gap, lastGapReview:gap, ranges:[first] })
  const review = panel.getByRole('region', {name:'逐点补传核对'})
  await review.getByText('过期缺口 1 条').waitFor()
  assert.equal(await review.locator('article').count(), 1)
  assert.match(await panel.innerText(), /平台已签收 2 帧/)
  assert.deepEqual((await receipt.locator('tbody td').allTextContents()).slice(3), ['2','1','1','1','1'])
  assert.equal(await receipt.locator('td.gap').innerText(), '1')
  assert.match(await review.innerText(), /2025-12-24 08:00:00.125/)
  assert.equal(await review.locator('tbody tr').count(), 3)
  assert.equal(await review.getByRole('link', {name:'in1.q 历史趋势'}).count(), 0)
  assert.equal(await review.getByRole('link', {name:'in1.p 历史趋势'}).first().getAttribute('href'),
    '#/history?point=in1.p&at=' + batch.start)
  await snap('edge-gap')
  const next = {...batch, start:batch.end + 2000, end:batch.end + 2000, count:1, receivedAt:batch.receivedAt + 125,
    counts:{total:1, written:1, duplicate:0, expired:0, skipped:0}}
  Object.assign(status.backfill, {frames:3, ranges:[next,first], lastReceivedAt:next.receivedAt, lastSampleAt:next.end,
    pointReview:{ receivedAt:next.receivedAt, ...next.counts, truncated:false,
      details:[{pointId:'in1.p', time:next.start, sentAt:next.start, reason:'written'}] } })
  await review.getByText('最近过期缺口').waitFor()
  assert.match(await receipt.locator('tbody tr').first().innerText(), /08:00:55\.125/)
  assert.equal(await receipt.locator('td.gap').count(), 1)
  await button('延迟最长优先').click()
  assert.equal(await receipt.locator('tbody tr').first().locator('.gap').count(), 1)
  await button('延迟最长优先').click()
  assert.equal(await review.locator('article').count(), 2)
  await review.getByText('站内读数明细 · 1 条').click()
  await review.getByRole('table',{name:'最近签收批次读数明细'}).waitFor()
  await page.evaluate(() => window.huinengAppearance.write({ mode:'light', shape:'glass-v3' }))
  await receipt.scrollIntoViewIfNeeded()
  await snap('edge-recovered')
  for (const width of [390,320]) {
    await page.setViewportSize({ width, height: 844 })
    await receipt.scrollIntoViewIfNeeded()
    assert.equal(await review.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    assert.equal(await receipt.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    await snap('edge-' + width)
  }
  const large = {...next, count:12, counts:{total:2352, written:2352, duplicate:0, expired:0, skipped:0}}
  const older = {...first, count:12, counts:{total:2352, written:2351, duplicate:1, expired:0, skipped:0}}
  const legacy = {...batch, receivedAt:batch.receivedAt - 1000}
  Object.assign(status.backfill, {frames:26, ranges:[large,older,legacy], lastGapReview:undefined,
    pointReview:{ receivedAt:large.receivedAt, ...large.counts, truncated:true,
      details:Array.from({length:20}, (_, i) => ({pointId:'in1.p' + i,time:large.start,sentAt:large.start,reason:'written'})) }})
  await receipt.getByText('未提供读数统计').waitFor()
  assert.deepEqual((await receipt.locator('tbody tr').first().locator('td').allTextContents()).slice(3), ['12','2,352','0','0','0'])
  assert.deepEqual((await receipt.locator('tbody tr').nth(1).locator('td').allTextContents()).slice(3), ['12','2,351','1','0','0'])
  assert.equal(await receipt.locator('.gap').count(), 0)
  await receipt.scrollIntoViewIfNeeded()
  await snap('edge-mixed-mobile')
  await page.setViewportSize({ width:1366, height:768 })
  await receipt.scrollIntoViewIfNeeded()
  await snap('edge-mixed')
  Object.assign(status, { connected: false, outbox: null, canSimulate: false })
  await panel.getByText('现场端状态暂不可用').waitFor()
  assert.equal(await button('暂停上报').count(), 0)
  assert.equal(await panel.getByRole('table', {name:'离线补传记录'}).count(), 1)
  assert.equal(await review.locator('article').count(), 1)
  denied = true
  await panel.getByRole('alert').waitFor()
  assert.equal(await panel.getByRole('table').count(), 0)
  assert.equal(await review.count(), 0)
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.goto(origin + '/#/history?point=in1.p&hours=24')
  await page.locator('.backfill-band').waitFor()
  await button('离线补传 · 查看记录').click()
  await page.getByRole('table', { name:'离线补传记录' }).waitFor()
  assert.match(await download('导出离线补传 CSV'), /离线补传.*08:00:40.*08:00:42.*08:00:55/)
  await snap('history-batches')
  await button('1 小时').click()
  const chart = page.locator('.trend-plot')
  await chart.locator('.backfill-band').waitFor()
  await chart.press('ArrowLeft')
  await page.locator('.details tr.current .mark').waitFor()
  assert.match(await chart.locator('.comparison-tooltip').innerText(), /离线补传.*08:00:55/)
  await snap('history-samples')
  assert.match(await download('导出采样点 CSV'), /08:00:40.*0,.*离线补传.*08:00:55/)
  await page.goto(origin + '/#/compare?points=in1.p,out1.p&hours=1')
  await page.locator('.compare-stat-list li').nth(1).waitFor()
  await chart.locator('.backfill-band').waitFor()
  await page.locator('.compare-legend button').first().click()
  await chart.locator('.backfill-band').waitFor({ state:'detached' })
  assert.equal(await button('补传记录').count(), 0)
  assert.deepEqual(errors, [])
  console.log('Field collection, polling, source labels, batch and sample CSV OK')
} finally {
  await browser?.close()
  service.stdin.end('\n')
  await exit
}
