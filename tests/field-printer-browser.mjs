// Serve the standalone gateway UI and all responses in memory, without a printer or site.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const html = await readFile(new URL('../gateway/field.html', import.meta.url), 'utf8')
const origin = 'http://gateway.invalid'
const errors = []
const delivery = {
  gatewayId: 'qa-edge', customerId: 'qa-site', mode: 'ingest', connected: true,
  intervalMs: 1000, delivered: 0,
  field: { freshPoints: 0, ingestPath: '/ingest', receiverUrl: 'https://receiver.invalid' },
  outbox: { healthy: true, pending: 0, bytes: 0, replayed: 0, retries: 0, expired: 0 },
}
let offline = false
const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 } })
  page.setDefaultTimeout(7000)
  page.on('pageerror', e => errors.push(String(e)))
  await page.route('**/*', route => {
    const request = route.request()
    if (request.method() === 'GET') {
      if (request.url() === origin + '/') return route.fulfill({ contentType: 'text/html', body: html })
      if (request.url() === origin + '/api/delivery') {
        return offline ? route.abort() : route.fulfill({ json: delivery })
      }
    }
    errors.push(request.method() + ' ' + request.url())
    return route.abort()
  })
  const panel = page.locator('#printing')
  const refresh = () => page.locator('#refresh').click()
  await page.goto(origin)
  await page.locator('#pending').getByText('0', { exact: true }).waitFor()
  assert.equal(await panel.isVisible(), false)

  // The existing automatic refresh must pick up the optional section.
  const printing = delivery.printing = {
    printer: '现场值班室', connected: false, lastSyncAt: null, lastSubmittedAt: null,
    pending: 0, review: 0, error: null, recent: [],
  }
  await panel.getByText('等待同步').waitFor()
  assert.match(await panel.innerText(), /暂无打印记录/)
  assert.equal(await panel.locator('#printSubmittedAt').innerText(), '最近提交 —')

  const probe = '<img src=x onerror="throw 1">'
  Object.assign(printing, {
    printer: 'QA-' + 'LONG'.repeat(24) + probe, connected: true,
    lastSyncAt: Date.now(), lastSubmittedAt: Date.now() - 1000, pending: 2, review: 1,
    recent: ['pending', 'submitting', 'submitted', 'review', 'skipped'].map((state, i) => ({
      seq: 100 - i, time: '2026-12-26 12:00:00', device: 'device'.repeat(15) + probe,
      target: '分闸', status: '操作成功', state, attempts: i,
      operator: 'private-operator', account: 'private-account',
    })),
  })
  await refresh()
  await panel.getByText('日志同步正常').waitFor()
  assert.equal(await panel.locator('#printPending').innerText(), '待打印 2')
  assert.equal(await panel.locator('#printReview').innerText(), '待核对 1')
  assert.doesNotMatch(await panel.locator('#printSubmittedAt').innerText(), /—/)
  assert.match(await panel.innerText(), /已提交仅表示系统已接收打印任务/)
  assert.doesNotMatch(await panel.textContent(), /private-/)
  assert.equal(await panel.locator('img,button,a,input,form').count(), 0)
  const rows = panel.locator('tbody tr')
  assert.equal(await rows.count(), 5)
  for (const [i, label] of ['待打印', '提交中', '已提交', '待核对', '已跳过'].entries()) {
    assert.ok((await rows.nth(i).locator('td').last().textContent()).startsWith(label))
  }
  assert.match(await rows.nth(3).textContent(), /尝试 3 次/)
  for (const width of [1366, 721, 540, 360, 320]) {
    await page.setViewportSize({ width, height: 800 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), width + 'px')
  }

  Object.assign(printing, { connected: false, error: '同步失败' + probe })
  await refresh()
  await panel.getByText('日志同步中断').waitFor()
  assert.equal(await panel.locator('#printError').textContent(), printing.error)
  assert.equal(await panel.locator('img').count(), 0)
  offline = true
  await refresh()
  await panel.getByText('数据未更新', { exact: true }).waitFor()
  assert.equal(await rows.count(), 5)
  offline = false
  Object.assign(printing, { connected: true, error: null, recent: [], pending: 0, review: 0 })
  await refresh()
  await panel.getByText('日志同步正常').waitFor()
  assert.equal(await panel.locator('#printError').textContent(), '')
  assert.match(await panel.innerText(), /暂无打印记录/)
  delete delivery.printing
  await refresh()
  await panel.waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
  console.log('Field printer: optional status, refresh, job states, privacy, responsive layout and recovery passed')
} finally {
  await browser.close()
}
