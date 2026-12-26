import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = path.resolve(root, '.qa/glass-v2-business')
const dist = path.resolve(root, process.env.HUINENG_TEST_DIST ?? 'dist')
await mkdir(output, { recursive: true })
const temporary = await mkdtemp(path.join(output, 'run-'))
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await chromium.launch({ executablePath: process.env.HUINENG_TEST_BROWSER || (existsSync(edge) ? edge : undefined) })
const command = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const server = spawn(command, ['-B', '-c', 'import sys; from server import HuinengServer; server = HuinengServer(0, sys.argv[1], dist=sys.argv[2]); print(f"http://127.0.0.1:{server.server_port}/", flush=True); server.serve_forever()',
  path.join(temporary, 'monitor.sqlite3'), dist], { cwd: root, env: { ...process.env, PYTHONUTF8: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
const lines = createInterface({ input: server.stdout })
const base = await Promise.race([once(lines, 'line').then(([line]) => line), once(server, 'exit').then(([code]) => {
  throw new Error('Test server exited ' + code)
})])
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/$/)

const errors = []
const writes = []
const surface = (page, selector) => page.locator(selector).first()
const backdrop = locator => locator.evaluate(element => getComputedStyle(element).backdropFilter)
const radius = locator => locator.evaluate(element => parseFloat(getComputedStyle(element).borderTopLeftRadius))
const shot = (page, filename) => page.screenshot({ path: path.join(output, filename + '.png') })

async function open(width, mode, accent, shape = 'glass-v2', glassV3Corners = 'round') {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 780 }, reducedMotion: 'reduce' })
  await context.addInitScript(preferences => localStorage.setItem('huineng.appearance.v1', JSON.stringify(preferences)),
    { shape, mode, accent, glassFrost: 'balanced', glassOpacity: 'balanced', glassV3Corners })
  await context.route('**/*', route => {
    const request = route.request()
    if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/')) writes.push(request.url())
    return request.url().startsWith(base) ? route.continue() : route.abort()
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(9000)
  return page
}

async function go(page, route, heading, width, shape = 'glass-v2') {
  await page.goto(base + '#/' + route)
  await page.getByRole('heading', { level: 1, name: heading }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.shape), shape)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
}

async function transparent(locator) {
  for (const element of await locator.all()) {
    assert.equal((await measure(element)).alpha, 0, 'Unexpected fill on ' + await element.evaluate(node => node.className || node.tagName))
  }
}

async function measure(locator) {
  return locator.evaluate(element => {
    const css = getComputedStyle(element)
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })
    const rgb = color => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
      return [...context.getImageData(0, 0, 1, 1).data]
    }
    const base = rgb(css.getPropertyValue('--glass-v2-opaque').trim())
    const ancestors = []
    for (let parent = element.parentElement; parent && !parent.classList.contains('workbench'); parent = parent.parentElement) {
      ancestors.unshift(rgb(getComputedStyle(parent).backgroundColor))
    }
    const alpha = rgb(css.backgroundColor)[3]
    const background = [...ancestors, rgb(css.backgroundColor)].reduce((bottom, top) => top.slice(0, 3)
      .map((value, channel) => (value * top[3] + bottom[channel] * (255 - top[3])) / 255), base)
    const luminance = values => values.slice(0, 3).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
      .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
    const tones = [luminance(rgb(css.color)), luminance(background)].sort((left, right) => right - left)
    return { ratio: (tones[0] + .05) / (tones[1] + .05), alpha }
  })
}

async function seeThrough(page, selector, minimum = 4.5) {
  const computed = await measure(surface(page, selector))
  assert.ok(computed.alpha > 0 && computed.alpha < 255, selector + ' should pass through the backdrop')
  assert.ok(computed.ratio >= minimum, selector + ' contrast ' + computed.ratio)
  return computed
}

async function paintedContrast(locator) {
  await locator.scrollIntoViewIfNeeded()
  const page = locator.page()
  const paint = await locator.evaluate(element => {
    const property = element instanceof SVGElement ? 'fill' : 'color'
    const style = getComputedStyle(element)
    const range = document.createRange()
    range.selectNodeContents(element)
    const bounds = element instanceof SVGElement ? element.getBoundingClientRect() : range.getBoundingClientRect()
    const color = style.getPropertyValue(property)
    const original = element.style.getPropertyValue(property)
    element.style.setProperty(property, 'transparent')
    return { property, original, color, clip: { x: Math.floor(bounds.x), y: Math.floor(bounds.y),
      width: Math.max(1, Math.floor(bounds.width)), height: Math.max(1, Math.floor(bounds.height)) } }
  })
  let background
  try { background = await page.screenshot({ clip: paint.clip }) }
  finally { await locator.evaluate((element, { property, original }) => { element.style.setProperty(property, original) }, paint) }
  const minimum = await page.evaluate(async ({ image, foreground }) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(image), character => character.charCodeAt(0))], { type: 'image/png' }))
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true })
    context.drawImage(bitmap, 0, 0)
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data
    context.fillStyle = foreground
    context.fillRect(0, 0, 1, 1)
    const foregroundTone = context.getImageData(0, 0, 1, 1).data
    const channel = value => value / 255 <= .04045 ? value / 255 / 12.92 : ((value / 255 + .055) / 1.055) ** 2.4
    const luminance = (red, green, blue) => channel(red) * .2126 + channel(green) * .7152 + channel(blue) * .0722
    const target = luminance(...foregroundTone)
    let low = Infinity
    for (let index = 0; index < pixels.length; index += 4) {
      const backdrop = luminance(pixels[index], pixels[index + 1], pixels[index + 2])
      low = Math.min(low, (Math.max(target, backdrop) + .05) / (Math.min(target, backdrop) + .05))
    }
    return low
  }, { image: background.toString('base64'), foreground: paint.color })
  assert.ok(minimum >= 4.5, 'Painted image contrast ' + minimum)
}

async function checkV3(width, mode, corners) {
  const page = await open(width, mode, 'blue', 'glass-v3', corners)
  const visit = (route, heading) => go(page, route, heading, width, 'glass-v3')
  const panel = surface(page, '.metering-panel')
  const heading = surface(page, '.metering-table thead')
  const metrics = surface(page, '.metering-metrics')
  const round = corners === 'round'

  try {
    await visit('my-dashboard', '我的看板')
    const cards = page.locator('.board-card')
    assert.ok(await cards.count() >= 5)
    assert.equal(await page.evaluate(() => document.documentElement.dataset.glassV3Corners), corners)
    await seeThrough(page, '.board-card')
    assert.equal(await radius(cards.first()) > 0, round)
    for (const editing of [false, true]) {
      if (editing) await page.getByRole('button', { name: '编辑看板', exact: true }).click()
      assert.equal(await page.locator('.board-card-actions').count(), editing ? await cards.count() : 0)
      await transparent(cards.locator(':scope > header'))
    }

    await visit('metering', '用能计量')
    await heading.waitFor()
    assert.equal(await radius(metrics) > 0, round)
    const metricSurface = await seeThrough(page, '.metering-metrics')
    assert.equal(metricSurface.alpha, (await measure(panel)).alpha, 'Metric strip uses the same fill as its panel')
    await transparent(metrics.locator(':scope > div'))
    await transparent(panel.locator(':scope > header'))
    assert.equal(await heading.evaluate(element => getComputedStyle(element).position), 'sticky')
    const idleHeading = await seeThrough(page, '.metering-table thead')
    await paintedContrast(heading.locator('th').first())
    if (await page.evaluate(() => CSS.supports('container-type', 'scroll-state'))) {
      assert.ok(idleHeading.alpha < 30, 'Resting headings use the light table tint')
      assert.equal(await backdrop(heading), 'none')
      const scroll = surface(page, '.metering-scroll')
      await scroll.evaluate(element => { element.style.maxHeight = '76px'; element.scrollTop = 44 })
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.metering-table thead')).backdropFilter !== 'none')
      assert.ok((await measure(heading)).alpha > 220, 'Rows behind the sticky heading should be shielded')
      const scrollPosition = await scroll.evaluate(element => ({
        top: element.scrollTop,
        offset: Math.abs(element.querySelector('thead').getBoundingClientRect().top - element.getBoundingClientRect().top),
      }))
      assert.ok(scrollPosition.top > 20 && scrollPosition.offset < 2, JSON.stringify(scrollPosition))
      await paintedContrast(heading.locator('th').first())
      await scroll.evaluate(element => { element.style.maxHeight = ''; element.scrollTop = 0 })
    }

    const views = page.getByRole('navigation', { name: '计量视图' })
    for (const [tab, title] of [['账期汇总', '账期汇总'], ['损耗分析', '同边界损耗'], ['账单归档', '账单归档']]) {
      await views.getByRole('button', { name: tab, exact: true }).click()
      await page.getByRole('heading', { level: 2, name: title, exact: true }).waitFor()
      await transparent(panel.locator(':scope > header'))
      if (tab === '损耗分析') {
        const balance = surface(page, '.metering-balance')
        await balance.waitFor()
        await transparent(balance)
        await transparent(balance.locator(':scope > div'))
      }
      if (tab === '账单归档') {
        await page.getByRole('button', { name: '生成账单', exact: true }).click()
        const dialog = page.getByRole('dialog', { name: '确认归档账单' })
        await dialog.getByLabel('单价（元/kWh）', { exact: true }).fill('0.81')
        await dialog.getByRole('button', { name: '归档账单', exact: true }).click()
      }
      await heading.waitFor()
      await seeThrough(page, '.metering-table thead')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    }

    await visit('station-monitoring', '站房监测')
    await surface(page, '.station-monitor-readings').waitFor()
    await transparent(surface(page, '.station-monitor-panel-head'))
    await transparent(surface(page, '.station-monitor-table tr[data-selected="true"]'))
    await seeThrough(page, '.station-monitor-table tr[data-selected="true"] td')
    await seeThrough(page, '.station-monitor-reading[aria-pressed="true"]')
    await seeThrough(page, '.station-monitor-table thead')

    await visit('solar-analysis', '光伏分析')
    const solar = surface(page, '.solar-glance')
    await solar.waitFor()
    await transparent(solar)
    await transparent(solar.locator(':scope > div'))
    await transparent(surface(page, '.solar-glance-head'))
    await seeThrough(page, '.solar-chart')

    await visit('energy?view=benchmark', '用能分析')
    const benchmark = surface(page, '.benchmark-metrics')
    await benchmark.waitFor()
    assert.equal(await radius(benchmark) > 0, round)
    await seeThrough(page, '.benchmark-metrics')
    await transparent(benchmark.locator(':scope > div'))

    await visit('alarms?view=statistics', '告警中心')
    const alarms = surface(page, '.alarm-analysis-metrics')
    await alarms.waitFor()
    assert.equal(await radius(alarms) > 0, round)
    await seeThrough(page, '.alarm-analysis-metrics')
    await transparent(alarms.locator(':scope > div'))
  } finally {
    await page.context().close()
  }
}

try {
  const desktop = await open(1366, 'dark', 'teal')
  await go(desktop, 'station-monitoring', '站房监测', 1366)
  await surface(desktop, '.station-monitor-table tbody tr').waitFor()
  assert.notEqual(await backdrop(surface(desktop, '.station-monitoring')), 'none')
  assert.equal(await backdrop(surface(desktop, '.station-monitor-panel')), 'none')
  await seeThrough(desktop, '.station-monitor-panel')
  await seeThrough(desktop, '.station-monitor-table thead')
  await seeThrough(desktop, '.station-monitor-plot')
  await seeThrough(desktop, '.station-monitor-table tr[data-selected="true"] td')
  assert.ok((await fetch(base + 'glass-v2-wind.jpg')).ok)
  await paintedContrast(surface(desktop, '.station-monitor-table thead th'))
  await paintedContrast(surface(desktop, '.station-monitor-plot svg text'))
  await shot(desktop, '站房监测-深色-1366')

  await go(desktop, 'daily', '用电日报', 1366)
  const heading = surface(desktop, '.daily-table thead')
  await heading.waitFor()
  assert.equal(await heading.evaluate(element => getComputedStyle(element).position), 'sticky')
  assert.notEqual(await backdrop(heading), 'none')
  assert.equal(await backdrop(surface(desktop, '.daily-table thead th')), 'none')
  assert.equal(await surface(desktop, '.daily-table tbody th').evaluate(element => getComputedStyle(element).position), 'sticky')
  for (const mode of ['dark', 'light']) {
    for (const accent of ['blue', 'teal', 'emerald', 'purple', 'amber', 'rose']) {
      await desktop.evaluate(preferences => window.huinengAppearance.write(preferences), { mode, accent })
      await seeThrough(desktop, '.daily-table thead')
      await seeThrough(desktop, '.daily-table tbody th')
    }
  }
  await shot(desktop, '日报粘性表格-浅色-1366')
  const scrolled = await surface(desktop, '.daily-table-scroll').evaluate(async scroll => {
    scroll.style.maxHeight = '124px'
    scroll.scrollBy(320, 90)
    await new Promise(resolve => requestAnimationFrame(resolve))
    const bounds = scroll.getBoundingClientRect()
    const corner = scroll.querySelector('thead th').getBoundingClientRect()
    const bodyColumn = scroll.querySelector('tbody th').getBoundingClientRect()
    return { left: scroll.scrollLeft, top: scroll.scrollTop, alignedX: Math.abs(corner.left - bounds.left) < 2 && Math.abs(bodyColumn.left - bounds.left) < 2,
      alignedY: Math.abs(corner.top - bounds.top) < 2 }
  })
  assert.ok(scrolled.left > 300 && scrolled.top > 30 && scrolled.alignedX && scrolled.alignedY, JSON.stringify(scrolled))
  await shot(desktop, '日报滚动锁定-浅色-1366')
  await desktop.evaluate(() => window.huinengAppearance.write({ shape: 'glass' }))
  assert.equal((await measure(surface(desktop, '.daily-table thead th'))).alpha, 255, 'V1 keeps its opaque heading')
  await desktop.evaluate(() => window.huinengAppearance.write({ shape: 'glass-v2' }))

  await go(desktop, 'settings', '设置', 1366)
  const fixture = await desktop.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 980
    canvas.height = 560
    const context = canvas.getContext('2d')
    const color = context.createLinearGradient(0, 0, 980, 560)
    color.addColorStop(0, '#182c47')
    color.addColorStop(.56, '#77c1d1')
    color.addColorStop(1, '#a16f55')
    context.fillStyle = color
    context.fillRect(0, 0, 980, 560)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await desktop.locator('input[type="file"]').setInputFiles({ name: 'background-contrast-test.png', mimeType: 'image/png', buffer: Buffer.from(fixture, 'base64') })
  await desktop.getByText('本机背景已保存。', { exact: true }).waitFor()
  await go(desktop, 'station-monitoring', '站房监测', 1366)
  await desktop.waitForFunction(() => document.documentElement.dataset.glassV2Wallpaper === 'on')
  await seeThrough(desktop, '.station-monitor-panel')
  await seeThrough(desktop, '.station-monitor-plot')
  await shot(desktop, '站房监测-本机测试背景-1366')

  await go(desktop, 'power-quality', '电能质量', 1366)
  await surface(desktop, '.pq-trend-plot').waitFor()
  await seeThrough(desktop, '.pq-workspace')
  await seeThrough(desktop, '.pq-chart-panel')
  await seeThrough(desktop, '.pq-trend-plot')
  await shot(desktop, '电能质量-浅色-1366')

  const mobile = await open(390, 'light', 'purple')
  await go(mobile, 'asset-management', '资产管理', 390)
  await surface(mobile, '.asset-register-table tbody tr').waitFor()
  await seeThrough(mobile, '.asset-workspace-surface')
  await shot(mobile, '资产台账-浅色-390')
  await go(mobile, 'solar-analysis', '光伏分析', 390)
  await surface(mobile, '.solar-chart').waitFor()
  await seeThrough(mobile, '.solar-panel')
  await seeThrough(mobile, '.solar-chart')
  await paintedContrast(surface(mobile, '.solar-chart text'))
  await shot(mobile, '光伏预报-浅色-390')

  const client = await desktop.context().newCDPSession(desktop)
  await go(desktop, 'daily', '用电日报', 1366)
  await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
  assert.equal(await backdrop(heading), 'none')
  assert.equal(await backdrop(surface(desktop, '.business-page')), 'none')
  assert.equal((await measure(heading)).alpha, 255)
  await client.send('Emulation.setEmulatedMedia', { media: 'print', features: [] })
  assert.equal(await backdrop(surface(desktop, '.business-page')), 'none')
  assert.equal(await backdrop(heading), 'none')

  const legacy = await open(1366, 'dark', 'blue')
  await go(legacy, 'my-dashboard', '我的看板', 1366)
  await seeThrough(legacy, '.board-card > header')
  await go(legacy, 'metering', '用能计量', 1366)
  assert.equal(await radius(surface(legacy, '.metering-metrics')), 0)
  await seeThrough(legacy, '.metering-metrics > div')
  assert.notEqual(await backdrop(surface(legacy, '.metering-table thead')), 'none')
  await legacy.context().close()

  await checkV3(1366, 'dark', 'round')
  await checkV3(390, 'light', 'square')
  assert.deepEqual(writes, [])
  assert.deepEqual(errors, [])
  console.log('毛玻璃 V2 / V3 业务回归通过（看板、用能计量、站房监测、光伏分析、固定表头、深浅主题与角样式）。')
} finally {
  await browser.close()
  lines.close()
  server.kill()
}
