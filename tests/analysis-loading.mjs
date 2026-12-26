import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chooseField } from './select-fields.mjs'

const dist = process.env.HUINENG_TEST_DIST
const server = await createServer({
  configFile: false, root: dist, plugins: dist ? [] : [vue()],
  cacheDir: fileURLToPath(new URL('../.qa/analysis-loading-vite-cache/', import.meta.url)),
  server: { host: '127.0.0.1', port: 0 },
})
await server.listen()
const origin = server.resolvedUrls.local[0]
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await chromium.launch({ executablePath: process.env.HUINENG_TEST_BROWSER || (existsSync(edge) ? edge : undefined) })
await mkdir('.qa', { recursive: true })

const hour = 3_600_000
const timestamp = Date.parse('2026-12-16T18:00:00+08:00')
const points = [['in1.p', '1号进线'], ['out1.p', '动力回路'], ['out2.p', '照明回路']].map(([id, device]) => ({
  id, device, name: '有功功率', unit: 'kW', value: 72, quality: 'good', time: timestamp,
}))

const cases = [
  { id: 'load-analysis', name: '负荷分析', area: '.load-plot', loading: '正在读取功率历史',
    empty: '这两个日期没有可绘制的功率区间', failed: '功率历史读取失败，请刷新重试',
    data: '.load-line.current[d^="M"]', refresh: '刷新', icon: 19 },
  { id: 'energy', name: '用能分析', area: '.energy-chart-card', loading: '正在读取历史数据…',
    empty: '该回路暂无可用历史', failed: '该回路历史读取失败，请刷新重试',
    data: '.energy-bar:not(.missing)', refresh: '刷新', icon: 24 },
  { id: 'daily', name: '用电日报', area: '[aria-labelledby="daily-table-title"]', loading: '正在读取回路历史…',
    empty: '暂无可显示的日报数据', failed: '暂时无法生成用电日报，请刷新重试',
    data: '.daily-table tbody tr', refresh: '刷新数据' },
  { id: 'reports', name: '运行报表', area: '.report-table-card', loading: '正在生成运行报表…',
    empty: '当前没有可用的历史报表数据', failed: '运行报表加载失败，请刷新重试',
    data: '.report-table tbody tr', refresh: '刷新', icon: 24 },
  { id: 'tariffs', name: '分时电费', area: '.tariff-details', loading: '正在读取有功功率历史…',
    empty: '暂无费用明细', failed: '费用明细加载失败，请刷新重试',
    data: '.tariff-data-table tbody tr', refresh: '刷新数据' },
  { id: 'history', name: '历史趋势', area: '.trend-plot', loading: '正在读取仿真历史',
    empty: '当前时段暂无样本', failed: '历史数据加载失败',
    data: '[data-chart-traces] .trace', refresh: '刷新', icon: 20 },
  { id: 'compare', name: '曲线对比', area: '.comparison-plot', loading: '正在读取历史数据',
    empty: '所选范围没有有效样本', failed: '曲线加载失败，请刷新重试',
    data: '[data-series] path', refresh: '刷新数据', icon: 20 },
]

function latch() {
  let release
  const wait = new Promise(resolve => { release = resolve })
  return { wait, release }
}

function samples(point, hours, mode) {
  const step = ({ 1: 10_000, 6: 60_000, 24: 240_000, 168: 1_440_000 })[hours] ?? 240_000
  const count = Math.ceil(hours * hour / step)
  const gap = Math.floor(count * .9)
  const factor = point === 'in1.p' ? 1 : point === 'out1.p' ? .55 : .33
  return Array.from({ length: count + 1 }, (_, index) => {
    const beforeEnd = (count - index) * step / hour
    const time = timestamp - beforeEnd * hour
    if (['initial', 'changed', 'negative'].includes(mode)) {
      if (point === 'out1.p') return { time, value: 90 }
      if (point === 'out2.p') return { time, value: mode === 'initial' ? 20 : 60 }
      if (beforeEnd >= 13 && beforeEnd <= 17) return { time, value: { initial: 24, changed: 72, negative: -40 }[mode] }
      if (beforeEnd >= 7 && beforeEnd <= 11) return { time, value: { initial: 72, changed: 24, negative: 0 }[mode] }
      if (mode === 'negative' && beforeEnd >= 4 && beforeEnd <= 6) return { time, value: null }
      return { time, value: 100 }
    }
    return { time, value: mode === 'gaps' || (index >= gap && index < gap + 3) ? null : factor * (70 + 10 * Math.sin(index * .13)) }
  })
}

async function fixture(viewport, reducedMotion = 'no-preference') {
  const page = await browser.newPage({ viewport, reducedMotion, timezoneId: 'Asia/Shanghai' })
  page.setDefaultTimeout(7000)
  const errors = []
  const scenarios = new Map()
  const directory = latch()
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(light => {
    if (light) localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode: 'light', accent: 'blue', shape: 'round' }))
    const frames = []
    window.analysisFrames = frames
    function capture() {
      const main = document.querySelector('.platform-content > main')
      if (main) {
        const icons = [...main.querySelectorAll('svg.lucide')].map(icon => {
          const box = icon.getBoundingClientRect()
          return { width: box.width, height: box.height }
        })
        frames.push({
          route: location.hash.split('?')[0],
          icons,
          clipped: Boolean(main.querySelector('[data-chart-traces][clip-path]')),
          growing: [...main.querySelectorAll('.energy-bar')].some(bar => bar.getAnimations().length > 0),
        })
      }
      requestAnimationFrame(capture)
    }
    requestAnimationFrame(capture)
  }, viewport.width < 600)
  await page.route('**/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    assert.equal(url.origin + '/', origin)
    assert.equal(request.method(), 'GET')
    if (url.pathname === '/api/session') return route.fulfill({ json: { mode: 'demo', canSetup: true, user: null } })
    if (url.pathname === '/api/telemetry') {
      await directory.wait
      return route.fulfill({ json: { scenario: 'normal', timestamp, points } }).catch(() => {})
    }
    if (url.pathname === '/api/alarms') return route.fulfill({ json: { source: 'simulation', events: [] } }).catch(() => {})
    if (url.pathname !== '/api/history') return route.fulfill({ json: {} }).catch(() => {})
    const id = url.searchParams.get('point')
    const hours = Number(url.searchParams.get('hours'))
    const from = new URL(request.frame().url()).hash.split('?')[0].slice(2)
    const scenario = scenarios.get(from)
    if (scenario) await scenario.wait
    if (scenario?.mode === 'failure' || (scenario?.mode === 'partial' && id === 'in1.p')) {
      return route.fulfill({ status: 503, json: {} }).catch(() => {})
    }
    const history = scenario?.mode === 'empty' ? [] : samples(id, hours, scenario?.mode)
    return route.fulfill({ json: { point: id, unit: 'kW', source: 'simulation', samples: history } }).catch(() => {})
  })
  return {
    page, errors, allowDirectory: directory.release,
    setHistory(id, mode, held = false) {
      const block = latch()
      scenarios.set(id, { mode, ...block })
      if (!held) block.release()
      return block.release
    },
  }
}

const heading = (page, name) => page.getByRole('heading', { name, exact: true, level: 1 })
const button = (page, name) => page.getByRole('button', { name, exact: true })
const shot = (page, name) => page.screenshot({ path: '.qa/analysis-' + name + '.png' })
const readFrames = page => page.evaluate(() => window.analysisFrames)
async function navigate(page, name) {
  const nav = page.getByRole('navigation', { name: '业务导航' })
  const toggle = button(page, '展开导航')
  if (await toggle.count()) await toggle.click()
  const section = name === '运行总览' ? '实时监测' :
    ['负荷分析', '用能分析', '分时电费'].includes(name) ? '用能与碳排' : '数据分析'
  const group = button(nav, section)
  if (await group.getAttribute('aria-expanded') === 'false') await group.click()
  await nav.getByRole('link', { name, exact: true }).click()
  await heading(page, name).waitFor()
}

function placeholder(area) {
  return area.locator('.energy-empty, .comparison-state, .chart-empty')
}

async function verifyLoading(area, message) {
  await area.getByText(message, { exact: true }).waitFor()
  assert.equal(await placeholder(area).locator('svg').count(), 0, message)
}

function column(page, index) {
  return page.locator('.energy-bar-button').nth(index).locator('.energy-bar')
}

async function measure(page) {
  const growing = await column(page, 8).boundingBox()
  const shrinking = await column(page, 15).boundingBox()
  const track = await page.locator('.branch-table tr').filter({ hasText: '照明回路' }).locator('.branch-track i').boundingBox()
  const primaryTrack = await page.locator('.branch-table tr').filter({ hasText: '动力回路' }).locator('.branch-track i').boundingBox()
  const baseline = await page.locator('.energy-plot .baseline').boundingBox()
  return { growing, shrinking, track, primaryTrack, baseline: baseline.y + baseline.height }
}

async function seekDataChange(page, fraction) {
  await page.evaluate(fraction => {
    for (const transition of document.getAnimations().filter(animation => animation instanceof CSSTransition)) {
      if (!transition.effect?.target?.matches('.energy-plot, .plot-tick, .energy-bar, .branch-track i')) continue
      if (fraction === 1) transition.finish()
      else {
        transition.pause()
        transition.currentTime = Number(transition.effect.getTiming().duration) * fraction
      }
    }
  }, fraction)
}

async function waitForBarsToChange(page) {
  await page.waitForFunction(() => document.getAnimations().some(animation => animation.transitionProperty === '--energy-bar-value'))
}

try {
  const desktop = await fixture({ width: 1366, height: 900 })
  const { page } = desktop
  await page.goto(origin + '#/overview')
  await heading(page, '运行总览').waitFor()
  for (const item of cases) {
    const area = page.locator(item.area)
    const empty = desktop.setHistory(item.id, 'empty', true)
    await navigate(page, item.name)
    if (item.id === 'load-analysis') {
      await verifyLoading(area, '正在读取测点目录')
      await shot(page, 'load-after-directory')
      desktop.allowDirectory()
    }
    await verifyLoading(area, item.loading)
    if (item.id === 'load-analysis') await shot(page, 'load-after-history')
    empty()
    await area.getByText(item.empty, { exact: true }).waitFor()
    const icon = placeholder(area).locator('svg')
    if (item.icon) {
      const { width, height } = await icon.boundingBox()
      assert.deepEqual([width, height], [item.icon, item.icon], item.name)
    } else {
      assert.equal(await icon.count(), 0, item.name)
    }
    if (item.id === 'load-analysis') await shot(page, 'load-empty')

    await navigate(page, '运行总览')
    desktop.setHistory(item.id, 'failure')
    await navigate(page, item.name)
    await area.getByText(item.failed, { exact: true }).waitFor()
    if (item.id === 'load-analysis') await shot(page, 'load-error')

    const available = desktop.setHistory(item.id, 'data', true)
    await button(page, item.refresh).click()
    await verifyLoading(area, item.loading)
    const titleBefore = item.id === 'load-analysis' ? await page.locator('#load-chart-title').boundingBox() : undefined
    available()
    await area.locator(item.data).first().waitFor()
    if (item.id === 'load-analysis') {
      const titleAfter = await page.locator('#load-chart-title').boundingBox()
      assert.ok(Math.abs(titleBefore.y - titleAfter.y) < 1, `Desktop load heading moved from ${titleBefore.y} to ${titleAfter.y}`)
      await page.waitForFunction(() => window.analysisFrames.some(frame => frame.route === '#/load-analysis' && frame.clipped))
      await shot(page, 'load-motion')
      await area.locator('[data-chart-traces][clip-path]').waitFor({ state: 'detached' })
      await shot(page, 'load-complete')
      const slider = page.getByRole('slider', { name: '查看时刻' })
      await slider.focus()
      await page.keyboard.press('ArrowLeft')
      assert.equal(await area.locator('.load-crosshair').count(), 1)
    }
    if (item.id === 'energy') {
      await page.waitForFunction(() => window.analysisFrames.some(frame => frame.route === '#/energy' && frame.growing))
      await shot(page, 'energy-motion')
      assert.ok(await area.locator('.energy-bar.partial').count() > 0)
    }
  }

  await navigate(page, '运行总览')
  desktop.setHistory('energy', 'partial')
  await navigate(page, '用能分析')
  await page.locator('.energy-chart-card').getByText(cases[1].failed, { exact: true }).waitFor()
  await navigate(page, '运行总览')
  desktop.setHistory('energy', 'gaps')
  await navigate(page, '用能分析')
  const gaps = page.locator('.energy-chart-card .energy-bar.missing')
  await gaps.first().waitFor({ state: 'attached' })
  assert.equal(await page.locator('.energy-chart-card .energy-bar:not(.missing)').count(), 0)
  assert.ok((await readFrames(page)).every(frame => frame.icons.every(icon => icon.width <= 40 && icon.height <= 40)))
  assert.deepEqual(desktop.errors, [])

  await navigate(page, '运行总览')
  desktop.setHistory('energy', 'initial')
  await navigate(page, '用能分析')
  await column(page, 8).waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('.energy-bar')].every(bar => !bar.getAnimations().length))
  const before = await measure(page)
  await shot(page, 'energy-values-before')

  desktop.setHistory('energy', 'changed')
  await button(page, '刷新').click()
  await waitForBarsToChange(page)
  assert.match(await page.locator('.energy-bar-button').nth(8).getAttribute('aria-label'), /72\.0 kWh/)
  await seekDataChange(page, .27)
  const midway = await measure(page)
  await shot(page, 'energy-values-midway')
  await seekDataChange(page, 1)
  const after = await measure(page)
  await shot(page, 'energy-values-after')
  assert.ok(before.growing.height < midway.growing.height && midway.growing.height < after.growing.height)
  assert.ok(before.shrinking.height > midway.shrinking.height && midway.shrinking.height > after.shrinking.height)
  assert.ok(before.track.width < midway.track.width && midway.track.width < after.track.width)
  assert.ok(before.primaryTrack.width > midway.primaryTrack.width && midway.primaryTrack.width > after.primaryTrack.width)

  desktop.setHistory('energy', 'negative')
  await button(page, '刷新').click()
  await waitForBarsToChange(page)
  for (const fraction of [.12, .5]) {
    await seekDataChange(page, fraction)
    const geometry = await measure(page)
    const relativeValue = await column(page, 8).evaluate(el => parseFloat(getComputedStyle(el).getPropertyValue('--energy-bar-value')))
    const anchoredEdge = relativeValue < 0 ? geometry.growing.y : geometry.growing.y + geometry.growing.height
    assert.ok(Math.abs(anchoredEdge - geometry.baseline) < 2)
  }
  await shot(page, 'energy-values-sign-change')
  await seekDataChange(page, 1)
  const signed = await measure(page)
  assert.ok(Math.abs(signed.growing.y - signed.baseline) < 2)
  assert.ok(Math.abs(signed.shrinking.y + signed.shrinking.height - signed.baseline) < 2)
  assert.ok(signed.shrinking.height <= 2)
  assert.equal(await column(page, 19).evaluate(el => el.classList.contains('missing')), true)
  assert.equal(await column(page, 19).evaluate(el => el.getAnimations().length), 0)

  await chooseField(page, '分析回路', { label: '照明回路' })
  await waitForBarsToChange(page)
  const entryAnimations = await page.locator('.energy-bar-grid').evaluate(grid => grid.getAnimations({ subtree: true }).filter(animation => !(animation instanceof CSSTransition)).length)
  assert.equal(entryAnimations, 0)
  await seekDataChange(page, 1)
  assert.deepEqual(desktop.errors, [])

  const mobile = await fixture({ width: 390, height: 844 }, 'reduce')
  mobile.allowDirectory()
  const mobileData = mobile.setHistory('load-analysis', 'data', true)
  await mobile.page.goto(origin + '#/overview')
  await heading(mobile.page, '运行总览').waitFor()
  await navigate(mobile.page, '负荷分析')
  const mobileArea = mobile.page.locator('.load-plot')
  await verifyLoading(mobileArea, cases[0].loading)
  const mobileTitleBefore = await mobile.page.locator('#load-chart-title').boundingBox()
  await shot(mobile.page, 'load-mobile-loading')
  mobileData()
  await mobileArea.locator(cases[0].data).waitFor()
  const mobileTitleAfter = await mobile.page.locator('#load-chart-title').boundingBox()
  assert.ok(Math.abs(mobileTitleBefore.y - mobileTitleAfter.y) < 1, `Mobile load heading moved from ${mobileTitleBefore.y} to ${mobileTitleAfter.y}`)
  assert.equal(await mobileArea.locator('[data-chart-traces][clip-path]').count(), 0)
  await shot(mobile.page, 'load-mobile-complete')
  assert.ok((await readFrames(mobile.page)).every(frame => frame.icons.every(icon => icon.width <= 40 && icon.height <= 40) && !frame.clipped))
  mobile.setHistory('energy', 'initial')
  await navigate(mobile.page, '用能分析')
  await column(mobile.page, 8).waitFor()
  mobile.setHistory('energy', 'changed')
  await button(mobile.page, '刷新').click()
  await mobile.page.waitForFunction(() => document.querySelectorAll('.energy-bar-button')[8]?.getAttribute('aria-label').includes('72.0 kWh'))
  assert.equal(await mobile.page.locator('.energy-plot').evaluate(plot => plot.getAnimations({ subtree: true }).length), 0)
  await shot(mobile.page, 'energy-mobile-complete')
  assert.deepEqual(mobile.errors, [])
  console.log('Edge verified all seven analysis pages under delayed, empty, failed and valid history, including data animation and mobile.')
} finally {
  await browser.close()
  await server.close()
}
