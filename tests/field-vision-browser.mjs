// Optional end-to-end check. Requires a local licensed copy of OpenCV Zoo's YOLOX-S.
// PYTHON points at the camera venv, HUINENG_YOLOX_MODEL at its local .onnx file.
// npm run build:enterprise, then node tests/field-vision-browser.mjs.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'
import { command } from './customer-tools.mjs'

assert.ok(process.env.HUINENG_YOLOX_MODEL, 'Set HUINENG_YOLOX_MODEL to a verified local model')
const fixture = spawn(process.env.PYTHON || 'python', ['-B', '-X', 'utf8', '-u', '-m', 'tests.field_vision_fixture'],
  { stdio: ['pipe', 'pipe', 'inherit'] })
const ended = once(fixture, 'exit')
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]()
const password = () => randomBytes(16).toString('hex') + 'Yh4!'
async function receive(action) {
  if (action) fixture.stdin.write(action + '\n')
  const line = await lines.next()
  if (line.done) throw Error('Fixture stopped')
  return JSON.parse(line.value)
}
const endpoints = ['/api/fire-monitoring', '/api/equipment-monitoring?camera=north', '/api/vision-monitoring?camera=north']
async function denied(context, origin, expected) {
  for (const path of endpoints) {
    const response = await context.request.get(origin + path)
    assert.equal(response.status(), expected, path)
    assert.ok(!(await response.text()).includes('"jpeg"'))
  }
}
async function access(browser, adminContext, origin) {
  await denied(adminContext, origin, 401)
  const session = await command(adminContext, origin, '/api/session/setup',
    { username: 'station.owner', name: '站点管理员', password: password() })
  for (const [username, denial] of [['no.right', { denials: ['monitor.view'] }], ['no.site', { siteScope: [] }]]) {
    const login = { username, password: password() }
    await command(adminContext, origin, '/api/accounts',
      { ...login, name: username, groupId: 'viewer', grants: [], denials: [], ...denial }, session)
    const ctx = await browser.newContext()
    try {
      const initial = await command(ctx, origin, '/api/session/login', login)
      await command(ctx, origin, '/api/session/password', { currentPassword: login.password, newPassword: password() }, initial)
      await denied(ctx, origin, 403)
    } finally { await ctx.close() }
  }
}

let browser
try {
  const { origin } = await receive()
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
  const context = await browser.newContext({ viewport: { width: 1592, height: 884 }, locale: 'zh-CN' })
  await access(browser, context, origin)
  const p = await context.newPage()
  const errors = []
  p.on('pageerror', e => errors.push(e.message))
  p.setDefaultTimeout(6000)
  const root = p.locator('main.watch-page')
  const button = name => root.getByRole('button', { name, exact: true })
  const shot = async name => {
    if (!process.env.HUINENG_CAPTURE) return
    await mkdir('.qa/patrol-layout', { recursive: true })
    await p.screenshot({ path: '.qa/patrol-layout/field-' + name + '.png', animations: 'disabled' })
  }
  const go = route => p.goto(origin + '/#/' + route)
  const read = async path => {
    const response = await p.request.get(origin + path)
    assert.equal(response.status(), 200)
    assert.ok(response.headers()['cache-control'].includes('no-store'))
    return response.json()
  }
  const frame = async (time, count) => {
    await p.locator('[data-frame="' + time + '"] img').waitFor()
    await p.waitForFunction(n => document.querySelectorAll('.vision-box').length === n, count)
    assert.equal(await p.locator('.camera-picture video').count(), 0)
    assert.equal(await p.locator('.vision-object').count(), count)
  }
  const first = await receive('arrival')
  assert.equal(first.count, 1)
  const fire = await read(endpoints[0])
  assert.equal(fire.events.find(e => e.camera === 'north').time, first.time - 90)
  assert.equal(fire.events.find(e => e.camera === 'north').imageAt, first.time)
  assert.equal(fire.events.find(e => e.camera === 'south').imageAt, null)
  const positive = (await read(endpoints[2])).frame
  assert.equal(positive.time, first.time)
  assert.equal(positive.boxes.length, 1)
  const [kind, ...values] = positive.boxes[0]
  assert.equal(kind, 'person')
  const score = values[4]
  assert.ok(score >= .45 && score < 1)
  const plain = (await read(endpoints[1])).frame
  assert.deepEqual(plain.boxes, [])
  assert.equal(plain.jpeg, positive.jpeg)
  await go('fire-monitoring')
  const links = p.locator('.fire-event a')
  await links.first().waitFor()
  assert.equal(await links.count(), 1)
  await p.locator('.fire-points td .watch-state.alarm').first().waitFor()
  await shot('fire')
  await links.first().click()
  await frame(first.time, 1)
  assert.ok(new URLSearchParams(p.url().split('?')[1]).get('at') === String(first.time))
  assert.ok((await p.locator('.camera-caption time').textContent()).endsWith('.' + String(first.time % 1000).padStart(3, '0')))
  assert.equal(await p.locator('.camera-picture img').getAttribute('src') === 'data:image/jpeg;base64,' + positive.jpeg, true)
  assert.ok((await p.locator('.vision-box').innerText()).includes((score * 100).toFixed(1) + '%'))
  const bounds = await p.locator('.vision-box').evaluate(box => {
    const image = box.parentElement.querySelector('img').getBoundingClientRect()
    const r = box.getBoundingClientRect()
    return [(r.left + r.width / 2 - image.left) / image.width, (r.top + r.height / 2 - image.top) / image.height, r.width / image.width, r.height / image.height]
  })
  assert.ok(bounds.every((value, i) => Math.abs(value - values[i]) < .001))
  await shot('event')
  const second = await receive('clear')
  assert.equal(second.count, 0)
  await button('返回实时').click()
  await frame(second.time, 0)
  assert.equal((await read(endpoints[0])).events.find(e => e.camera === 'north').endedAt, second.time)
  await p.locator('.vision-event').first().click()
  await frame(first.time, 1)
  await button('下一帧').click()
  await frame(second.time, 0)
  await button('上一帧').click()
  await frame(first.time, 1)
  await button('返回实时').click()
  await frame(second.time, 0)
  const third = await receive('recover')
  await frame(third.time, 1)
  await shot('live')
  await p.locator('.camera-tile.is-offline').waitFor({ timeout: 14000 })
  await frame(third.time, 0)
  assert.match(await p.locator('.camera-banner').innerText(), /上次画面/)
  const sensors = (await read(endpoints[0])).sensors
  assert.ok(sensors.every(s => s.state === 'offline' && s.value === null && s.time === third.time))
  await shot('offline')
  const fourth = await receive('recover')
  await frame(fourth.time, 1)
  assert.equal(await p.locator('.camera-tile.is-offline').count(), 0)
  await go('equipment-monitoring?camera=north&layout=1')
  await frame(fourth.time, 0)
  await shot('equipment')
  await go('vision-monitoring?camera=north&at=' + (first.time - 1))
  await p.getByText(/已超出回看范围/).first().waitFor()
  assert.equal(await p.locator('.camera-picture img,.vision-box').count(), 0)
  await denied(await browser.newContext(), origin, 401)
  assert.deepEqual(errors, [])
  console.log('Signed JPEG, actual ONNX result, original-frame review, missing footage, stale/resume, access rights and site isolation passed.')
} finally {
  await browser?.close()
  fixture.stdin.end()
  assert.equal((await ended)[0], 0)
}
