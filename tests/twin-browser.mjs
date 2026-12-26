// Exercise the built customer UI with a real disposable deployment and no browser mocks.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const temp = await mkdtemp(join(tmpdir(), 'huineng-twin-'))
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
    if (service.role === 'customer' && process.env.TWIN_DIST) service.dist = join(cwd, process.env.TWIN_DIST)
    if (service.role === 'customer') service.db = join(temp, service.id, 'huineng.sqlite3')
  }
  const origin = role => 'http://127.0.0.1:' + spec.services.find(s => s.role === role).port
  await writeFile(config, JSON.stringify(spec))
  configured = true
  await Promise.all(sockets.splice(0).map(socket => new Promise(resolve => socket.close(resolve))))
  await run('start')
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
    ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1600, height: 960 }, reducedMotion: 'reduce' })
  const qa = join(cwd, '.qa', 'twin')
  await mkdir(qa, { recursive: true })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => { if (msg.type() === 'error') console.warn(msg.text().slice(0, 200)) })
  page.on('response', res => { if (res.status() >= 400) errors.push([res.status(), res.url()]) })
  const shot = async (id, view = id) => {
    await page.locator('[data-view="' + view + '"] .tv-field.is-ready').waitFor()
    await page.waitForTimeout(320)
    await page.screenshot({path: join(qa, id + '.png')})
    const [w, content, markers] = await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth,
      document.querySelectorAll('.tv-field :is([data-pin], [data-metric])').length])
    console.log(id, w, content, markers)
    assert.ok(w >= content)
  }
  const zone = key => page.locator('[data-zone="' + key + '"]').click()
  const field = page.locator('.tv-field.is-ready')
  const pin = key => field.locator(`:is([data-pin="${key}"], [data-metric="${key}"])`)
  const selected = async key => {
    await page.locator(`[data-reading="${key}"][aria-pressed=true]`).waitFor()
    await pin(key).and(page.locator('[aria-pressed=true]')).waitFor()
    assert.equal(await field.locator(':is([data-pin], [data-metric])[aria-pressed=true]').count(), 1)
  }
  const density = async mode => {
    await page.locator(`button[data-density="${mode}"]`).click()
    await page.locator(`button[data-density="${mode}"][aria-pressed=true]`).waitFor()
  }
  const button = text => page.getByRole('button', {name: text, exact: true})
  await page.goto(origin('customer') + '/')
  await page.waitForURL('**/#/project-hub')
  assert.equal(await page.locator('.nav-home[aria-current]').innerText(), '企业总览')
  const monitorGroup = page.locator('nav.platform-nav .nav-group-toggle').filter({ hasText: '实时监测' })
  if (await monitorGroup.getAttribute('aria-expanded') !== 'true') await monitorGroup.click()
  await page.locator('nav.platform-nav a[href="#/twin"]').click()
  await page.waitForURL('**/#/twin')
  await page.waitForSelector('.twin-page')
  await page.locator('.twin-count b').getByText('196', { exact: true }).waitFor()
  assert.equal(await page.locator('[data-equipment]').count(), 11)
  assert.equal(await page.locator('nav.platform-nav a[href="#/twin"][aria-current]').innerText(), '三维看板')
  assert.equal(await page.locator('nav.platform-nav a[href="#/overview"]').count(), 1)
  const response = await page.request.get(origin('customer') + '/api/telemetry')
  const { points, energy } = await response.json()
  assert.equal(new Set(points.map(p => p.id)).size, 196)
  assert.equal(points.find(p => p.id === 'pv1.p').value, energy.solarKw)
  assert.equal(points.find(p => p.id === 'ess1.soc').value, energy.soc)
  const catalog = new Map(points.map(p => [p.id, p]))
  // The storage model key is a scene ID, while its points belong to ess1.
  const openStorageModel = async () => {
    await page.locator('.twin-header').getByRole('link', { name: '三维模型库' }).click()
    await page.waitForURL('**/#/model-library?model=storage')
    await page.locator('[data-model-preview="storage"]').waitFor()
  }
  const checkStorageBindings = async online => {
    await page.locator(`[data-model-status="${online ? '在线' : '网关断联'}"]`).waitFor({ timeout: 14500 })
    const boundCount = points.filter(p => p.id.startsWith('ess1.')).length
    assert.equal(await page.locator('[data-library-model="storage"][aria-pressed=true] small').innerText(), '已绑定 · ' + boundCount + ' 个测点')
    assert.equal(await page.locator('.ml-readings h3 small').innerText(), String(boundCount))
    assert.equal(await page.locator('.ml-readings time').count(), online ? 1 : 0)
    const rows = await page.locator('a[data-model-point]').evaluateAll(links => links.map(a => ({
      id: a.dataset.modelPoint, value: a.querySelector('strong').innerText, state: a.dataset.condition,
    })))
    assert.deepEqual(rows.map(row => row.id).sort(), ['ess1.p', 'ess1.soc', 'ess1.tmax', 'ess1.vmin'])
    for (const { id, value, state } of rows) {
      assert.equal(state, online ? 'good' : 'empty', id)
      if (online) assert.ok(/\d/.test(value) && value.endsWith(catalog.get(id).unit), id)
      else assert.equal(value, '—', id)
    }
  }
  // Inspect the actual rendered boxes, including the camera toolbar. An element
  // hidden under another card must not count as an accessible reading.
  const checkCards = async (view, counts, { offline = false, minExtra = 3 } = {}) => {
    await page.locator(`[data-view="${view}"] .tv-field.is-ready [data-callout]`).first().waitFor()
    const { cards, issues } = await field.evaluate(field => {
      const issues = []
      const bounds = field.getBoundingClientRect()
      const obstacles = [...field.querySelectorAll('.tv-tools, .tv-compass, [data-density]')]
      const cards = [...field.querySelectorAll('[data-callout]')].map(card => {
        const box = card.getBoundingClientRect()
        const key = card.dataset.callout
        if (box.left < bounds.left - 1 || box.top < bounds.top - 1 ||
            box.right > bounds.right + 1 || box.bottom > bounds.bottom + 1) issues.push(key + ' outside field')
        for (const other of obstacles) {
          const rect = other.getBoundingClientRect()
          if (Math.min(rect.right, box.right) - Math.max(rect.left, box.left) > 1 &&
              Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top) > 1) {
            issues.push(key + ' overlaps ' + (other.dataset.callout || other.className))
          }
        }
        obstacles.push(card)
        return [...card.querySelectorAll('[data-pin], [data-metric]')].map(row => {
          const id = row.dataset.metric || row.dataset.pin
          const r = row.getBoundingClientRect()
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          if (!row.contains(hit) || row.disabled || !r.width || !r.height) issues.push(id + ' not clickable')
          const value = row.querySelector('b')
          if (!value?.offsetWidth || value.scrollWidth > value.clientWidth + 1) issues.push(id + ' value clipped')
          return { id, main: row.hasAttribute('data-pin'), value: value?.innerText, state: row.dataset.condition }
        })
      })
      return { cards, issues }
    })
    assert.deepEqual(issues, [], `${view}: ${issues.join(', ')}`)
    assert.ok(counts.includes(cards.length), `${view}: ${cards.length} cards`)
    for (const rows of cards) {
      assert.equal(rows.filter(r => r.main).length, 1)
      assert.ok(rows.filter(r => !r.main).length >= minExtra, `${view}: too few metrics in ${rows[0].id}`)
    }
    const rows = cards.flat()
    assert.equal(new Set(rows.map(r => r.id)).size, rows.length, `${view}: duplicate labels`)
    for (const { id, main, state, value } of rows) {
      if (!main || id.includes('.')) assert.ok(catalog.has(id), `${view}: unknown reading ${id}`)
      assert.equal(state, offline ? 'empty' : 'good', id)
      if (offline) assert.equal(value, '—', id)
      else {
        assert.match(value, /\d|合闸|分闸/, id)
        if (catalog.get(id)?.unit) assert.ok(value.endsWith(catalog.get(id).unit), `${id}: ${value}`)
      }
    }
    return rows.map(r => r.id).sort()
  }
  const followMetric = async (device, view = device) => {
    const row = field.locator(`[data-metric^="${device}."]`).first()
    const key = await row.getAttribute('data-metric')
    await row.click()
    await page.locator(`[data-view="${view}"] .tv-field.is-ready`).waitFor()
    await selected(key)
    assert.equal(await page.locator('[data-equipment][aria-pressed=true]').getAttribute('data-equipment'), device)
  }
  await shot('campus')
  await page.locator('button[data-density="normal"][aria-pressed=true]').waitFor()
  const normal = await checkCards('campus', [4], { minExtra: 5 })
  assert.equal(normal.length, 24)
  await density('full')
  await shot('campus-full', 'campus')
  const full = await checkCards('campus', [4], { minExtra: 8 })
  assert.equal(full.length, 36)
  for (const point of ['out3.ret', 'hv-t1.temp', 'pv1.pdc', 'ess1.insulation']) assert.ok(full.includes(point))
  await density('compact')
  await field.locator('.tv-pin').first().waitFor()
  assert.equal(await field.locator('[data-callout], [data-metric]').count(), 0)
  assert.equal(await field.locator('[data-pin]').count(), 4)
  await density('normal')
  assert.deepEqual(await checkCards('campus', [4]), normal)
  await followMetric('pv1', 'solar')
  await zone('campus')
  await page.locator('[data-view="campus"] .tv-field.is-ready').waitFor()
  // A real ray cast should work independently of HTML labels.
  const anchor = await page.locator('.tv-leaders g[data-anchor="factory"] circle').last().boundingBox()
  await page.mouse.click(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2)
  await shot('factory')
  assert.equal((await checkCards('factory', [3], { minExtra: 5 })).length, 18)
  await density('full')
  assert.equal((await checkCards('factory', [3], { minExtra: 8 })).length, 27)
  await density('normal')
  await followMetric('out2')
  await page.locator('.tv-back').click()
  await pin('out1').click()
  await shot('out1')
  assert.equal((await checkCards('out1', [4], { minExtra: 4 })).length, 20)
  await pin('out1.rpm').click()
  await selected('out1.rpm')
  const search = page.getByRole('searchbox', { name: '搜索测点' })
  await search.fill('扭矩')
  assert.equal(await page.locator('.twin-readings [data-reading]').count(), 1)
  await page.locator('[data-reading="out1.torque"]').click()
  await selected('out1.torque')
  await search.fill('')
  await page.reload()
  await selected('out1.torque')
  assert.equal(await page.locator('.tv-switch').innerText(), '合闸')
  await page.locator('.twin-readings a').getByText('设备详情').click()
  await page.waitForURL('**/#/device?**')
  await page.goBack()
  await page.locator('[data-view="out1"] .tv-field.is-ready').waitFor()
  await page.locator('.tv-back').click()
  await zone('power')
  await shot('power')
  assert.equal((await checkCards('power', [6], { minExtra: 5 })).length, 36)
  await density('full')
  await shot('power-full', 'power')
  const distribution = await checkCards('power', [6], { minExtra: 5 })
  assert.equal(distribution.length, 51)
  await page.setViewportSize({ width: 1366, height: 768 })
  await shot('power-laptop-full', 'power')
  const laptopDetails = await checkCards('power', [6], { minExtra: 4 })
  await density('normal')
  const laptopNormal = await checkCards('power', [6], { minExtra: 4 })
  assert.ok(laptopDetails.length > laptopNormal.length && laptopNormal.length > 24)
  await page.setViewportSize({ width: 1600, height: 960 })
  await pin('out4').click()
  await page.locator('[data-view="out4"] .tv-field.is-ready').waitFor()
  assert.equal(await page.locator('.tv-switch').innerText(), '分闸')
  await page.locator('.tv-back').click()
  await zone('solar')
  await shot('solar')
  await checkCards('solar', [3, 4])
  await pin('pv1.irr').click()
  await selected('pv1.irr')
  await page.locator('[data-equipment="ess1"]').click()
  await shot('storage')
  await checkCards('storage', [3, 4])
  assert.equal(await page.locator('[data-reading="ess1.p"][aria-pressed=true]').count(), 1)
  await openStorageModel()
  await checkStorageBindings(true)
  await page.locator('[data-model-point="ess1.tmax"]').click()
  await selected('ess1.tmax')
  await page.locator('[data-reading="ess1.vmin"]').click()
  await selected('ess1.vmin')
  await shot('cell-voltage', 'storage')
  // A constant voltage draws a horizontal SVG path with a zero-height box.
  const waitForTrace = () => page.waitForFunction(() => {
    const path = document.querySelector('.twin-readings .load-chart .trace')
    return path?.getTotalLength() > 0 && getComputedStyle(path).stroke !== 'none' && path.closest('svg').clientHeight > 0
  }, undefined, { timeout: 10000 })
  await waitForTrace()
  const recent = await (await page.request.get(origin('customer') + '/api/history?point=ess1.vmin&hours=1&recent=1')).json()
  assert.equal(recent.unit, 'V')
  assert.ok(recent.recent.length >= 2 && recent.recent.every(row => Number.isFinite(row.value)))
  await button('24 小时').click()
  await page.locator('.twin-readings .period button[aria-pressed="true"]').getByText('24 小时').waitFor()
  await button('5 分').click()
  await page.locator('[data-reading="ess1.s"]').click()
  await page.locator('.switch-chart').waitFor({timeout: 10000})
  await page.locator('[data-reading="ess1.f"]').click()
  await waitForTrace()
  await shot('frequency', 'storage')
  // Across the individual models, detailed mode exposes the entire station
  // catalog exactly once. Some high-voltage probes have only one reading.
  await density('full')
  await page.reload()
  await page.locator('button[data-density="full"][aria-pressed=true]').waitFor()
  await selected('ess1.f')
  const devices = new Set(points.map(p => p.id.split('.')[0]))
  for (const device of devices) {
    await page.locator(`[data-equipment="${device}"]`).click()
    const view = ({ pv1: 'solar', ess1: 'storage' })[device] ?? device
    const labels = await checkCards(view, [3, 4], { minExtra: device.startsWith('hv-') ? 0 : 3 })
    assert.deepEqual(labels, points.filter(p => p.id.startsWith(device + '.')).map(p => p.id).sort(), device)
  }
  await density('normal')
  await page.locator('[data-equipment="ess1"]').click()
  await zone('campus')
  await button('俯视').click()
  await shot('overhead','campus')
  await checkCards('campus', [4])
  await button('复位').click()
  await button('隐藏标签').click()
  assert.equal(await field.locator('[data-pin], [data-callout], [data-metric]').count(), 0)
  await button('显示标签').click()
  assert.deepEqual(await checkCards('campus', [4]), normal)
  await button('自动旋转').click()
  await page.waitForTimeout(350)
  await button('暂停旋转').click()
  await button('复位').click()
  await button('全屏显示').click()
  await button('退出全屏').waitFor()
  await shot('full','campus')
  await checkCards('campus', [4])
  await button('退出全屏').click()
  await page.setViewportSize({width:1366,height:768})
  await shot('laptop','campus')
  assert.ok((await checkCards('campus', [4])).length >= 20)
  await density('full')
  assert.ok((await checkCards('campus', [4])).length >= 32)
  await density('normal')
  await page.setViewportSize({width:390,height:844})
  await shot('mobile','campus')
  const rail = page.locator('.tv-reading-rail')
  assert.equal(await field.locator('[data-callout]').count(), 0)
  assert.equal(await rail.locator('[data-metric]').count(), 16)
  assert.ok(await rail.evaluate(el => el.scrollWidth > el.clientWidth))
  await density('full')
  assert.equal(await rail.locator('[data-metric]').count(), 32)
  await density('normal')
  await zone('power')
  await shot('mobile-power','power')
  await page.locator('[data-equipment="hv-pt"]').click()
  await shot('mobile-pt','hv-pt')
  assert.equal(await page.locator('.tv-switch').count(), 0)
  await rail.locator('[data-metric="hv-pt.thdu"]').click()
  await selected('hv-pt.thdu')
  await page.setViewportSize({width:1440,height:900})
  await page.locator('.tv-campus-link').first().click()
  await page.locator('[data-view="campus"] .tv-field.is-ready').waitFor()
  await page.evaluate(() => {
    document.documentElement.dataset.shape='glass-v3'
    document.documentElement.dataset.glassV3Corners='square'
  })
  await shot('glass','campus')
  await page.evaluate(() => { document.documentElement.dataset.shape='round'; document.documentElement.dataset.theme='light' })
  await shot('light','campus')
  const noGl = await browser.newPage()
  noGl.setDefaultTimeout(6000)
  await noGl.addInitScript(() => {
    const old = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === 'webgl2' ? null : old.call(this, type, ...args)
    }
  })
  await noGl.goto(origin('customer') + '/#/twin')
  await noGl.getByText(/WebGL 不可用/).waitFor()
  await noGl.locator('[data-equipment="out1"]').click()
  await noGl.waitForFunction(() => document.querySelector('img.tv-poster[src$="out1.webp"]')?.naturalWidth > 0)
  await noGl.locator('.tv-reading-rail [data-metric="out1.torque"]').click()
  await noGl.locator('[data-reading="out1.torque"][aria-pressed=true]').waitFor()
  for (const [route, id] of [['solar-monitoring', 'pv1.irr'], ['storage', 'ess1.vmin']]) {
    await noGl.goto(origin('customer') + '/#/' + route)
    if (route === 'storage') await noGl.getByRole('button', {name:'测点详情'}).click()
    const metric = noGl.locator('[data-gateway-point="' + id + '"]')
    await metric.waitFor()
    assert.equal(await noGl.locator('[data-gateway-point]').count(), route === 'storage' ? 22 : 6)
    assert.doesNotMatch(await metric.innerText(), /—/)
    if (route === 'storage') {
      assert.equal(await metric.getAttribute('href'), '#/history?point=ess1.vmin')
      await noGl.getByRole('link', {name:'储能孪生'}).click()
      await noGl.locator('[data-reading="ess1.soc"][aria-pressed=true]').waitFor()
    } else {
      await metric.click()
      await noGl.locator('[data-reading="' + id + '"][aria-pressed=true]').waitFor()
    }
  }
  await noGl.evaluate(() => localStorage.setItem('huineng.start-page.v1.demo', 'overview'))
  await noGl.goto(origin('customer') + '/')
  await noGl.waitForURL('**/#/overview')
  await noGl.goto(origin('customer') + '/#/twin?zone=solar&point=pv1.irr')
  await noGl.locator('[data-reading="pv1.irr"][aria-pressed=true]').waitFor()
  await noGl.evaluate(() => {
    localStorage.removeItem('huineng.start-page.v1.demo')
    localStorage.setItem('huineng.menu-visibility.v1.demo', '["project-hub","twin"]')
  })
  await noGl.goto(origin('customer') + '/')
  await noGl.waitForURL('**/#/overview')
  await noGl.close()
  await page.setViewportSize({ width: 1600, height: 960 })
  assert.deepEqual(await checkCards('campus', [4]), normal)
  await run('stop','--only','gateway')
  await page.locator('.twin-time').getByText('网关断联').waitFor({timeout:14500})
  assert.equal(await page.locator('.topbar-health').innerText(), '网关断联')
  assert.ok(await page.locator('.topbar-health').evaluate(el => el.classList.contains('stale')))
  assert.deepEqual(await checkCards('campus', [4], { offline: true }), normal)
  assert.equal(await page.locator('[data-equipment][data-condition="empty"]').count(),11)
  assert.equal(await page.locator('.twin-count b').innerText(), '0')
  assert.ok((await page.locator('.twin-readings').innerText()).includes('采集中断'))
  await page.locator('.twin-readings .load-chart').waitFor()
  await shot('disconnected', 'campus')
  await page.locator('[data-equipment="ess1"]').click()
  await page.locator('[data-view="storage"] .tv-field.is-ready').waitFor()
  await openStorageModel()
  await checkStorageBindings(false)
  await run('start','--only','gateway')
  await checkStorageBindings(true)
  await page.locator('[data-model-point="ess1.vmin"]').click()
  await selected('ess1.vmin')
  await zone('campus')
  await page.locator('.twin-count b').getByText('196', { exact: true }).waitFor()
  assert.deepEqual(await checkCards('campus', [4]), normal)
  assert.deepEqual(errors, [])
} finally {
  for (const socket of sockets) socket.close()
  await browser?.close()
  if (configured) await run('stop')
  await rm(temp, { recursive: true, force: true })
}
