import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chooseField } from './select-fields.mjs'

const fixtureFile = new URL('../.qa/pq-chart-fixture.html', import.meta.url)
await mkdir(new URL('../.qa/', import.meta.url), { recursive: true })
await writeFile(fixtureFile, `<!doctype html><html lang="zh-CN" data-theme="dark" data-accent="blue" data-shape="square">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>电能质量图表验证</title><script src="/appearance-bootstrap.js"></script>
<div id="app"></div>
<script type="module">
import { computed, createApp, h, ref } from 'vue'
import PqTrendChart from '/src/PqTrendChart.vue'
import PqSpectrumChart from '/src/PqSpectrumChart.vue'
import { powerQualityReplay, powerQualityReplayIndex, powerQualityTrend, powerQualityEvents, powerQualityReplayStart } from '/src/powerQuality.ts'
import { SearchableSelects } from '/src/searchableSelects.ts'
import '/src/theme.css'
import '/src/style.css'
import '/src/motion.css'
import '/src/scrollbars.css'
createApp({ setup() {
  const metric = ref('voltage')
  const index = ref(600)
  const pickedTime = ref()
  const station = ref(false)
  const tab = ref('trend')
  const update = ref(0)
  const lastEvent = ref('')
  const mode = ref('empty')
  const trend = computed(() => station.value ? [] : powerQualityTrend(metric.value).map((sample, i) => {
    if (update.value === 0 || i !== 500 || sample.values.A === null || sample.values.A === undefined) return sample
    return { ...sample, values: { ...sample.values, A: sample.values.A + update.value } }
  }))
  const snapshot = computed(() => station.value ? null : powerQualityReplay(pickedTime.value === undefined ? index.value : powerQualityReplayIndex(pickedTime.value)))
  window.pqReview = {
    point(value) { pickedTime.value = powerQualityReplayStart + value * 60000 },
    pulse(percent) { update.value = percent },
    lastEvent() { return lastEvent.value },
    mode(value) { mode.value = value }
  }
  return () => h('main', { class: 'business-page', style: 'height:100dvh;overflow:auto' }, [
    h('header', { style:'padding-block:4px 10px;display:grid;gap:8px' }, [
      h('h1','电能质量'),
      h('nav', {style:'display:flex;gap:8px;flex-wrap:wrap'}, [
        h('button', {class:'button outline',onClick:()=>tab.value='trend'}, '质量趋势页'),
        h('button', {class:'button outline',onClick:()=>tab.value='spectrum'}, '谐波频谱页'),
        h('button', {class:'button outline',onClick:()=>{ station.value=!station.value;pickedTime.value=undefined }}, '切换示例／站点'),
      ])
    ]),
    tab.value === 'trend' ? h(PqTrendChart, { metric:metric.value, 'onUpdate:metric':value=>metric.value=value,
      pickedTime:pickedTime.value,'onUpdate:pickedTime':value=>pickedTime.value=value,
      onOpenEvent:id=>lastEvent.value=id, samples:trend.value, events:station.value?[]:powerQualityEvents,
      loading:mode.value==='loading', error:mode.value==='error', samplingInterval:60000,
      sourceLabel:station.value?'站点':'产品演示 · 2026 年 6 月 18 日回放',
      emptyMessage:station.value?'此站点没有电能质量趋势数据':undefined }) :
      h(PqSpectrumChart,{snapshot:snapshot.value,loading:mode.value==='loading',error:mode.value==='error',
        sourceLabel:station.value?'站点':'产品演示 · 2026 年 6 月 18 日回放',
        emptyMessage:station.value?'此站点没有可用的谐波频谱':undefined}),
  ])
} }).use(SearchableSelects).mount('#app')
</script></html>`, 'utf8')

const server = await createServer({ configFile: false, plugins: [vue()],
  cacheDir: fileURLToPath(new URL('../.qa/pq-charts-vite-cache/', import.meta.url)), server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const url = server.resolvedUrls.local[0] + '.qa/pq-chart-fixture.html'
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await chromium.launch({ executablePath: process.env.HUINENG_TEST_BROWSER || (existsSync(edge) ? edge : undefined) })
const errors = []
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const shot = (page, name) => page.screenshot({ path: '.qa/pq-chart-' + name + '.png' })

async function open({ width = 1366, height = 900, mobile = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: mobile ? 'reduce' : 'no-preference' })
  page.setDefaultTimeout(7500)
  await page.addInitScript(mobile => {
    if (mobile) localStorage.setItem('huineng.appearance.v1', JSON.stringify({ mode: 'light', shape: 'round', accent: 'teal' }))
  }, mobile)
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(url)
  await page.getByRole('heading', { name: '质量趋势', exact: true }).waitFor()
  return page
}

try {
  const page = await open()
  const plot = page.locator('.pq-trend-plot')
  const renderer = plot.locator('[data-chart-traces][clip-path]')
  await renderer.waitFor({ state: 'attached' })
  await shot(page, 'trend-reveal')
  await renderer.waitFor({ state: 'detached' })
  const traces = plot.locator('[data-pq-series="A"] .pq-trend-line')
  assert.ok(await traces.count() >= 2, '采集缺测必须断开曲线')
  assert.equal(await plot.locator('[data-pq-event-marker]').count(), 4)
  await chooseField(page, '事件定位', 'sample-sag')
  assert.ok(await page.evaluate(() => window.pqReview.lastEvent()))
  assert.equal(await plot.locator('.pq-trend-marker.is-current').count(), 1)
  const time = page.getByRole('status', { name: '同一时刻读数' }).locator('time')
  assert.match(await time.innerText(), /08:24/)
  await shot(page, 'trend-event')
  await plot.focus()
  await page.keyboard.press('ArrowRight')
  assert.match(await time.innerText(), /08:25/)
  await page.evaluate(() => window.pqReview.point(194))
  assert.match(await time.innerText(), /03:14/)
  assert.equal(await page.getByRole('status', { name: '同一时刻读数' }).getByText('缺测', { exact: true }).count(), 3)
  await shot(page, 'trend-missing')
  await button(page, '30 分钟').click()
  assert.equal(await button(page, '30 分钟').getAttribute('aria-pressed'), 'true')
  assert.equal(await plot.locator('[data-pq-event-marker]').count(), 0)
  await page.evaluate(() => window.pqReview.point(504))
  assert.equal(await button(page, '30 分钟').getAttribute('aria-pressed'), 'true')
  assert.equal(await plot.locator('[data-pq-event-marker="sample-sag"]').count(), 1)
  await chooseField(page, '趋势指标', 'flickerPst')
  await button(page, 'AB 线').waitFor()
  await button(page, 'BC 线').click()
  assert.equal(await plot.locator('[data-pq-series="BC"]').count(), 0)
  await chooseField(page, '趋势指标', 'voltage')
  const baseline = await plot.boundingBox()
  const oldD = await traces.first().getAttribute('d')
  await page.evaluate(() => window.pqReview.pulse(.08))
  await page.waitForFunction(() => document.querySelector('.pq-trend-traces')?.getAnimations().length > 0)
  assert.notEqual(await traces.first().getAttribute('d'), oldD)
  assert.deepEqual(await plot.boundingBox(), baseline)

  await page.evaluate(() => window.pqReview.point(600))
  await button(page, '谐波频谱页').click()
  const spectrum = page.getByRole('region', { name: '谐波频谱' })
  await spectrum.getByText('A 相 THD', { exact: true }).waitFor()
  assert.equal(await spectrum.locator('[data-pq-order]').count(), 14)
  assert.equal(await spectrum.locator('[data-pq-order="1"]').count(), 0)
  assert.equal(await spectrum.getByText('主谐波', { exact: true }).count(), 3)
  await spectrum.locator('.pq-spectrum-data').evaluate(async data => {
    await Promise.allSettled(data.getAnimations({ subtree: true }).map(animation => animation.finished))
  })
  await shot(page, 'spectrum-voltage')
  await button(spectrum, '电流谐波').click()
  await spectrum.locator('[data-pq-order="5"]').click()
  assert.equal(await spectrum.locator('[data-pq-order="5"]').getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('ArrowRight')
  assert.equal(await spectrum.locator('[data-pq-order="6"]').getAttribute('aria-pressed'), 'true')
  const bar = spectrum.locator('[data-pq-order="5"] [data-pq-bar-phase="A"]')
  const oldHeight = (await bar.boundingBox()).height
  await page.evaluate(() => window.pqReview.point(644))
  await page.waitForFunction(() => document.querySelector('[data-pq-order="5"] [data-pq-bar-phase="A"]')?.getAnimations().some(item => item.transitionProperty === 'height'))
  await bar.evaluate(el => {
    const transition = el.getAnimations().find(item => item.transitionProperty === 'height')
    transition.pause(); transition.currentTime = 120
  })
  const middle = (await bar.boundingBox()).height
  await shot(page, 'spectrum-update')
  await bar.evaluate(el => el.getAnimations().forEach(item => item.finish()))
  const newHeight = (await bar.boundingBox()).height
  assert.ok(Math.min(oldHeight, newHeight) < middle && middle < Math.max(oldHeight, newHeight))

  await chooseField(page, '阶次范围', '1-51')
  assert.equal(await spectrum.locator('[data-pq-order]').count(), 51)
  const fundamental = spectrum.locator('[data-pq-order="1"]')
  await fundamental.click()
  assert.match(await fundamental.getAttribute('aria-label'), /基波.*100%/)
  await page.keyboard.press('End')
  assert.equal(await spectrum.locator('[data-pq-order="51"]').getAttribute('aria-pressed'), 'true')
  await spectrum.locator('summary').click()
  await spectrum.getByRole('table', { name: '逐阶谐波含有率（%）' }).waitFor()
  assert.equal(await spectrum.locator('tbody tr').count(), 51)
  await button(spectrum, 'C 相').click()
  assert.equal(await spectrum.getByRole('columnheader', { name: 'C 相（%）' }).count(), 0)

  await button(page, '切换示例／站点').click()
  await spectrum.getByText('此站点没有可用的谐波频谱', { exact: true }).waitFor()
  assert.equal(await spectrum.locator('[data-pq-order]').count(), 0)
  await page.evaluate(() => window.pqReview.mode('loading'))
  assert.equal(await spectrum.locator('[data-chart-state="loading"] svg').count(), 0)
  await page.evaluate(() => window.pqReview.mode('error'))
  await spectrum.getByText('谐波频谱读取失败', { exact: true }).waitFor()
  assert.equal(await spectrum.locator('[data-chart-state="error"] svg').count(), 0)
  await page.evaluate(() => window.pqReview.mode('empty'))
  await button(page, '质量趋势页').click()
  await page.getByText('此站点没有电能质量趋势数据', { exact: true }).waitFor()
  const empty = await page.locator('.pq-trend [data-chart-state="empty"] svg').boundingBox()
  assert.deepEqual([empty.width, empty.height], [20, 20])
  assert.equal(await page.locator('.pq-trend-line').count(), 0)

  const mobile = await open({ width: 390, height: 844, mobile: true })
  assert.equal(await mobile.locator('[data-chart-traces][clip-path]').count(), 0)
  await chooseField(mobile, '事件定位', 'sample-sag')
  await shot(mobile, 'trend-mobile')
  await button(mobile, '谐波频谱页').click()
  const mobileSpectrum = mobile.getByRole('region', { name: '谐波频谱' })
  await mobileSpectrum.locator('[data-pq-order="5"]').waitFor()
  await shot(mobile, 'spectrum-mobile')
  await chooseField(mobile, '阶次范围', '2-51')
  await mobileSpectrum.locator('[data-pq-order="3"]').click()
  await mobile.keyboard.press('End')
  assert.equal(await mobileSpectrum.locator('[data-pq-order="51"]').getAttribute('aria-pressed'), 'true')
  assert.ok(await mobileSpectrum.locator('.pq-spectrum-scroll').evaluate(el => el.scrollLeft > 0 && el.scrollWidth > el.clientWidth))
  assert.equal(await mobile.locator('main').evaluate(el => el.scrollWidth > el.clientWidth), false)
  assert.equal(await mobileSpectrum.locator('.pq-spectrum-data').evaluate(el => el.getAnimations({ subtree: true }).length), 0)
  assert.deepEqual(errors, [])
  console.log('Edge verified chart reveal, timestamp and events, data gaps, spectrum ranges, harmonic updates, keyboard and mobile.')
} finally {
  await browser.close()
  await server.close()
}
