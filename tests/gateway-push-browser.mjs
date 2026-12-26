// Exercise the built customer UI with a real disposable deployment and no browser mocks.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const temp = await mkdtemp(join(tmpdir(), 'huineng-push-'))
const config = join(temp, 'test.json')
const run = (...args) => promisify(execFile)(process.env.PYTHON || 'python',
  ['-B', '-X', 'utf8', 'platform_stack.py', ...args, '--config', config], { cwd, windowsHide: true, timeout: 60000 })
const sockets = []
async function reserve() {
  const socket = createServer()
  sockets.push(socket)
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve))
  return socket.address().port
}
let browser, configured = false
try {
  const spec = JSON.parse(await readFile(join(cwd, 'deploy/workspace.example.json'), 'utf8'))
  spec.monitorPort = await reserve()
  spec.monitorDb = join(temp, 'monitor.sqlite3')
  spec.intervalSeconds = 2
  for (const service of spec.services) {
    service.port = await reserve()
    if (service.role === 'customer') service.db = join(temp, service.id, 'huineng.sqlite3')
  }
  const origin = role => 'http://127.0.0.1:' + spec.services.find(s => s.role === role).port
  await writeFile(config, JSON.stringify(spec))
  configured = true
  await Promise.all(sockets.splice(0).map(socket => new Promise(resolve => socket.close(resolve))))
  await run('start')
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
    ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('request', req => {
    if (req.url().startsWith(origin('gateway') + '/')) errors.push('Browser accessed gateway: ' + req.url())
  })
  page.setDefaultTimeout(17000)
  await page.goto(origin('customer') + '/#/overview')
  const status = page.locator('.run-link-status')
  const load = page.locator('.run-kpi-load strong')
  const grid = page.locator('[data-renewable-value="grid"]')
  await status.getByText('上报正常').waitFor()
  await grid.waitFor()
  await page.waitForFunction(() => Number(document.querySelector('[data-frame-count]')?.textContent) >= 3)
  await run('stop', '--only', 'gateway')
  await status.getByText('网关断联').waitFor()
  assert.equal(await load.innerText(), '—')
  assert.equal(await grid.count(), 0)
  const frames = await page.locator('[data-frame-count]').innerText()
  await page.reload()
  await status.getByText('网关断联').waitFor()
  assert.equal(await page.locator('[data-frame-count]').innerText(), frames)
  assert.equal(await grid.count(), 0)
  await run('start', '--only', 'gateway')
  await status.getByText('上报正常').waitFor()
  await grid.waitFor()
  assert.notEqual(await load.innerText(), '—')
  const history = await (await page.request.get(origin('customer') + '/api/energy-history?hours=24')).json()
  assert.ok(history.samples.some(s => s.gapBefore))
  await page.goto(origin('provider') + '/#/architecture')
  await page.locator('.ar-delivery').getByText('上报正常').waitFor()
  await page.locator('[data-layout="flow"]').click()
  await page.locator('.af-lane').getByText(/每 2 秒上报/).waitFor()
  assert.equal(await page.locator('.af-view').getByText('按需采样').count(), 0)
  assert.deepEqual(errors, [])
  console.log('网关主动上报、断联、刷新、恢复、光储断点及主平台方向检查通过')
} finally {
  for (const socket of sockets) socket.close()
  await browser?.close()
  if (configured) await run('stop')
  await rm(temp, { recursive: true, force: true })
}
