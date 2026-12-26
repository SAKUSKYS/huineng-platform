import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'

const dist = process.env.HUINENG_TEST_DIST
const server = await createServer({
  configFile: false, root: dist, plugins: dist ? [] : [vue()],
  cacheDir: fileURLToPath(new URL('../.qa/compare-loading-vite-cache/', import.meta.url)),
  server: { host: '127.0.0.1', port: 0 },
})
await server.listen()
const origin = server.resolvedUrls.local[0]
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await chromium.launch({
  executablePath: process.env.HUINENG_TEST_BROWSER || (existsSync(edge) ? edge : undefined),
})
await mkdir('.qa', { recursive: true })

const timestamp = Date.parse('2026-12-16T18:00:00+08:00')
const hour = 3_600_000
const points = [
  { id: 'in1.p', device: '1号进线' }, { id: 'out1.p', device: '动力回路' }, { id: 'out2.p', device: '照明回路' },
].map(point => ({ ...point, name: '有功功率', unit: 'kW', quality: 'good', value: 72, time: timestamp }))
const data = (point, hours) => Array.from({ length: 24 }, (_, index) => ({
  time: timestamp - (23 - index) * hours * hour / 24,
  value: index === 10 ? null : 50 + (point === 'in1.p' ? 20 : point === 'out1.p' ? -10 : 0) + Math.round(4 * Math.sin(index)),
}))
const heading = (page, name) => page.getByRole('heading', { name, exact: true, level: 1 })
const frames = page => page.evaluate(() => window.compareFrames)
function gate() {
  let release
  const promise = new Promise(resolve => { release = resolve })
  return { promise, release }
}
const shot = (page, name) => page.screenshot({ path: '.qa/compare-loading-' + name + '.png' })

async function navigate(page, name) {
  const nav = page.getByRole('navigation', { name: '业务导航' })
  const toggle = page.getByRole('button', { name: '展开导航', exact: true })
  if (await toggle.count()) await toggle.click()
  if (name === '曲线对比') {
    const group = nav.getByRole('button', { name: '数据分析', exact: true })
    if (await group.getAttribute('aria-expanded') === 'false') await group.click()
  }
  await nav.getByRole('link', { name, exact: true }).click()
  await heading(page, name).waitFor()
}

async function fixture(viewport, light = false) {
  const page = await browser.newPage({ viewport, reducedMotion: light ? 'reduce' : 'no-preference', timezoneId: 'Asia/Shanghai' })
  page.setDefaultTimeout(7000)
  const requests = []
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(light => {
    if (light) localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode: 'light', accent: 'blue', shape: 'round' }))
    window.compareFrames = []
    function capture() {
      const plot = document.querySelector('.comparison-plot')
      if (plot) {
        const placeholder = plot.querySelector('.comparison-state')
        const icon = placeholder?.querySelector('svg')?.getBoundingClientRect()
        window.compareFrames.push({
          text: placeholder?.textContent.trim(),
          width: icon?.width ?? 0, height: icon?.height ?? 0,
          series: plot.querySelectorAll('[data-series] path').length,
          operation: Boolean(plot.querySelector('[data-chart-traces][clip-path]')),
        })
      }
      requestAnimationFrame(capture)
    }
    requestAnimationFrame(capture)
  }, light)
  const directory = gate()
  const query = new Map()
  const fixed = (mode, wait = false) => {
    const block = gate()
    if (!wait) block.release()
    return { mode, ...block }
  }
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    assert.equal(url.origin + '/', origin)
    switch (url.pathname) {
      case '/api/session': return route.fulfill({ json: { mode: 'demo', canSetup: true, user: null } })
      case '/api/telemetry':
        await directory.promise
        return route.fulfill({ json: { scenario: 'normal', timestamp, points } })
      case '/api/alarms': return route.fulfill({ json: { source: 'simulation', events: [] } })
      case '/api/history': {
        const id = url.searchParams.get('point')
        const hours = Number(url.searchParams.get('hours'))
        const scenario = query.get(hours) ?? fixed('data')
        if (new URL(route.request().frame().url()).hash.startsWith('#/compare')) requests.push(hours)
        await scenario.promise
        if (scenario.mode === 'error') return route.fulfill({ status: 503, json: {} }).catch(() => {})
        const samples = scenario.mode === 'empty' ? [] : data(id, hours)
        return route.fulfill({ json: { point: id, unit: 'kW', source: 'simulation', samples } }).catch(() => {})
      }
      default: return route.fulfill({ json: {} })
    }
  })
  return {
    page, requests, errors,
    allowDirectory: directory.release,
    history(hours, mode, wait) { const step = fixed(mode, wait); query.set(hours, step); return step.release },
  }
}

try {
  const setup = await fixture({ width: 1366, height: 900 })
  const { page } = setup
  const plot = page.locator('.comparison-plot')
  const plotIcon = plot.locator('.comparison-empty > svg')
  const loadInitial = setup.history(24, 'data', true)
  await page.goto(origin + '#/overview')
  await heading(page, '运行总览').waitFor()
  await navigate(page, '曲线对比')
  await plot.getByText('正在读取测点目录', { exact: true }).waitFor()
  assert.equal(await plotIcon.count(), 0)
  await shot(page, 'after-directory')
  setup.allowDirectory()
  await plot.getByText('正在读取历史数据', { exact: true }).waitFor()
  assert.equal(await plotIcon.count(), 0)
  await shot(page, 'after-history')
  loadInitial()

  await page.waitForFunction(() => window.compareFrames.some(frame => frame.operation))
  await shot(page, 'animation')
  const traces = plot.locator('[data-series="in1.p"] path')
  await traces.first().waitFor()
  assert.equal(await traces.count(), 2)
  await plot.locator('[data-chart-traces][clip-path]').waitFor({ state: 'detached' })
  await shot(page, 'complete')
  assert.equal(await plotIcon.count(), 0)
  assert.equal(await plot.locator('svg').count(), 1)
  assert.equal((await frames(page)).some(frame => frame.width || frame.height), false)
  await plot.focus()
  await page.keyboard.press('ArrowLeft')
  await plot.locator('.comparison-tooltip').getByText(/kW/).first().waitFor()

  const refresh = page.getByRole('button', { name: '刷新数据', exact: true })
  const range = name => page.getByRole('button', { name, exact: true })
  const emptyResponse = setup.history(6, 'empty', true)
  await range('6 小时').click()
  await plot.getByText('正在读取历史数据', { exact: true }).waitFor()
  assert.equal(await plotIcon.count(), 0)
  emptyResponse()
  await plot.getByText('所选范围没有有效样本', { exact: true }).waitFor()
  const { width, height } = await plotIcon.boundingBox()
  assert.deepEqual({ width, height }, { width: 20, height: 20 })
  await shot(page, 'empty')

  setup.history(1, 'error')
  await range('1 小时').click()
  await plot.getByText('曲线加载失败，请刷新重试', { exact: true }).waitFor()
  await page.getByRole('status').getByText(/未读取到.*的历史记录/).waitFor()
  const newResponse = setup.history(1, 'data', true)
  await refresh.click()
  await plot.getByText('正在读取历史数据', { exact: true }).waitFor()
  assert.equal(await plotIcon.count(), 0)
  newResponse()
  await traces.first().waitFor()

  const oldResponse = setup.history(168, 'empty', true)
  await Promise.all([
    page.waitForRequest(request => request.url().includes('/api/history?') && request.url().includes('hours=168')),
    range('7 天').click(),
  ])
  const newRangeResponse = setup.history(24, 'data', true)
  await Promise.all([
    page.waitForRequest(request => request.url().includes('/api/history?') && request.url().includes('hours=24')),
    range('24 小时').click(),
  ])
  oldResponse()
  await plot.getByText('正在读取历史数据', { exact: true }).waitFor()
  assert.equal(await plotIcon.count(), 0)
  newRangeResponse()
  await traces.first().waitFor()
  assert.equal(await traces.count(), 2)

  await navigate(page, '运行总览')
  await navigate(page, '曲线对比')
  await traces.first().waitFor()
  const legend = page.locator('.compare-legend button')
  for (const button of await legend.all()) await button.click()
  await plot.getByText('请在图例中显示至少一条曲线', { exact: true }).waitFor()
  assert.equal((await plotIcon.boundingBox()).width, 20)
  await legend.first().click()
  await traces.first().waitFor()
  assert.ok(setup.requests.filter(hours => hours === 24).length >= 6)
  assert.ok((await frames(page)).every(frame => frame.width <= 24 && frame.height <= 24))
  assert.deepEqual(setup.errors, [])

  const mobile = await fixture({ width: 390, height: 844 }, true)
  const mobileResponse = mobile.history(24, 'data', true)
  mobile.allowDirectory()
  await mobile.page.goto(origin + '#/overview')
  await heading(mobile.page, '运行总览').waitFor()
  await navigate(mobile.page, '曲线对比')
  const mobilePlot = mobile.page.locator('.comparison-plot')
  await mobilePlot.getByText('正在读取历史数据', { exact: true }).waitFor()
  assert.equal(await mobilePlot.locator('svg').count(), 1)
  await shot(mobile.page, 'mobile-light')
  mobileResponse()
  await mobilePlot.locator('[data-series] path').first().waitFor()
  assert.equal(await mobilePlot.locator('[data-chart-traces][clip-path]').count(), 0)
  assert.ok((await frames(mobile.page)).every(frame => frame.width === 0 && !frame.operation))
  assert.deepEqual(mobile.errors, [])
  console.log('Edge verified comparison loading, animations, empty data, request failures, rapid range changes and mobile.')
} finally {
  await browser.close()
  await server.close()
}
