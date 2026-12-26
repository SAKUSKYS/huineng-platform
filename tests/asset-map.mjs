import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'

const vite = await createServer({ configFile: false, plugins: [vue()], cacheDir: 'node_modules/.vite-asset-map',
  server: { host: '127.0.0.1', port: 18761, hmr: false } })
await vite.listen()
const origin = new URL(vite.resolvedUrls.local[0]).origin
const browser = await chromium.launch({ channel: 'msedge' })
const errors = []
const exact = name => ({ name, exact: true })
const button = (page, name) => page.getByRole('button', exact(name))
const marker = (page, id) => page.locator('.asset-map-marker[data-asset-map-site="' + id + '"]')
const station = (page, id) => page.locator('.asset-map-site[data-asset-map-site="' + id + '"]')

const fakeSdk = `
  const log = window.mapCalls = [];
  const pair = (lng, lat) => ({getLng: () => lng, getLat: () => lat});
  class MapDouble {
    constructor(el, options) {
      this.el=el; this.listeners={}; this.markers=[];
      log.push(['create',el.clientWidth,el.clientHeight,options]);
      el.addEventListener('click', e => { if(e.target === el) this.listeners.click?.({lnglat:pair(121.6087654,31.1287654)}); });
      setTimeout(() => this.listeners.complete?.(), 20);
    }
    on(name, cb) { this.listeners[name]=cb; }
    add(marker) { marker.el=this.el; marker.mount(); this.markers.push(marker); }
    remove(marker) { marker.wrap.remove(); }
    setFitView(overlays, immediate, padding, max) { log.push(['fit',overlays.length,immediate,padding,max]); }
    setZoomAndCenter(zoom, coordinates) { log.push(['locate',zoom,coordinates]); }
    zoomIn() { log.push(['zoomIn']); }
    zoomOut() { log.push(['zoomOut']); }
    destroy() { this.el.replaceChildren(); log.push(['destroy']); }
  }
  class MarkerDouble {
    constructor(options) { this.o=options; this.wrap=document.createElement('div'); }
    mount() { this.wrap.style.cssText='position:absolute;top:40%;left:'+((this.o.position[0]-121.46)*900+18)+'%'; this.el.append(this.wrap); this.setContent(this.o.content); }
    setPosition(point) { this.o.position=point; }
    setContent(child) { this.wrap.replaceChildren(child); }
    setzIndex(value) { this.wrap.style.zIndex=value; }
  }
  window.AMap={Map:MapDouble,Marker:MarkerDouble,convertFrom(points,kind,cb) {
    log.push(['convert',kind,points]);
    setTimeout(()=>cb('complete',{info:'ok',locations:points.map(([lng,lat])=>pair(lng+.001,lat+.001))}),5);
  }};
`

async function visit({ variant = 'demo', mode = 'ready', width = 1366 }) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 768 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(7000)
  page.on('pageerror', error => errors.push(error.message))
  const traffic = []
  await page.route('**/api/map-config', route => route.fulfill({ json: mode === 'unconfigured'
    ? { key: '', serviceHost: '' } : { key: 'fixture-web-key', serviceHost: mode === 'wrong-host' ? 'https://wrong.invalid/api/_AMapService' : origin + '/api/_AMapService' } }))
  await page.route('https://webapi.amap.com/maps?**', route => {
    const url = new URL(route.request().url())
    traffic.push(url.href)
    assert.equal(url.searchParams.get('v'), '2.0')
    assert.equal(url.searchParams.get('key'), 'fixture-web-key')
    if (mode === 'retry' && traffic.length === 1) return route.abort()
    const failedConversion = mode === 'conversion-failure'
      ? `window.AMap.convertFrom = (_, __, callback) => callback('error');` : ''
    return route.fulfill({ contentType: 'application/javascript',
      body: fakeSdk + failedConversion + 'window[' + JSON.stringify(url.searchParams.get('callback')) + ']();' })
  })
  await page.goto(origin + '/tests/fixtures/asset-map.html?' + new URLSearchParams({ variant, theme: width === 390 ? 'light' : 'dark' }))
  return { page, traffic }
}

try {
  const { page: missing, traffic: missingTraffic } = await visit({ variant: 'geo', mode: 'unconfigured', width: 390 })
  await missing.getByText('高德地图尚未配置', { exact: true }).waitFor()
  assert.deepEqual(missingTraffic, [])
  assert.equal(await missing.locator('.asset-map-viewport').count(), 0)
  const fallback = missing.getByRole('link', exact('在高德查看'))
  const link = new URL(await fallback.getAttribute('href'))
  assert.equal(link.origin + link.pathname, 'https://uri.amap.com/marker')
  assert.deepEqual(Object.fromEntries(link.searchParams), { position: '121.511,31.227', coordinate: 'wgs84', src: 'huineng', callnative: '0' })
  assert.equal(await fallback.getAttribute('rel'), 'noopener noreferrer')
  if (process.env.HUINENG_TEST_SCREENSHOTS) {
    await missing.screenshot({ path: join(process.env.HUINENG_TEST_SCREENSHOTS, 'asset-map-unconfigured-390.png') })
  }
  await button(missing, '编辑坐标').click()
  const lat = missing.getByRole('spinbutton', exact('纬度'))
  const lng = missing.getByRole('spinbutton', exact('经度'))
  assert.equal(await lat.inputValue(), '')
  assert.equal(await lng.inputValue(), '')
  await lat.fill('91')
  await lng.fill('121.52')
  await button(missing, '保存坐标').click()
  assert.equal(await missing.evaluate(() => window.mapFixture.positionWrites.length), 0)
  await lat.fill('31.222')
  await button(missing, '保存坐标').click()
  await button(missing, '编辑坐标').waitFor()
  assert.deepEqual(await missing.evaluate(() => window.mapFixture.positionWrites[0]), {
    siteId: 'station-east', latitude: 31.222, longitude: 121.52, coordinateSystem: 'GCJ02',
  })
  assert.equal(new URL(await fallback.getAttribute('href')).searchParams.get('coordinate'), 'gaode')
  await button(missing, '编辑坐标').click()
  await station(missing, 'station-west').click()
  assert.equal(await lat.count(), 0)

  const { page: simulation, traffic: simulationTraffic } = await visit({ mode: 'unconfigured' })
  const base = simulation.getByRole('region', exact('园区仿真地图'))
  await base.waitFor()
  const before = await base.getAttribute('data-camera')
  assert.ok(await base.evaluate(element => {
    const frame = element.getBoundingClientRect()
    return [...element.querySelectorAll('.asset-sim-map-names text')].every(text => {
      const bounds = text.getBoundingClientRect()
      return bounds.left >= frame.left && bounds.top >= frame.top && bounds.right <= frame.right && bounds.bottom <= frame.bottom
    })
  }), 'Map labels must fit within the viewport')
  const east = marker(simulation, 'station-east')
  const west = marker(simulation, 'station-west')
  assert.ok((await east.boundingBox()).x > (await west.boundingBox()).x, 'east must project to the right of west')
  assert.ok((await east.boundingBox()).y < (await west.boundingBox()).y, 'the more northern station must project higher')
  assert.match(await east.getAttribute('aria-label'), /7 件资产/)
  const northernMarker = await east.boundingBox()
  const zoomPanel = await simulation.getByRole('group', exact('地图缩放')).boundingBox()
  assert.ok(northernMarker.x + northernMarker.width < zoomPanel.x, 'fit must leave sufficient space for the zoom controls')
  await west.press('Enter')
  assert.equal(await simulation.evaluate(() => window.mapFixture.selection), 'station-west')
  assert.equal(await west.getAttribute('aria-pressed'), 'true')
  await button(simulation, '放大地图').click()
  assert.notEqual(await base.getAttribute('data-camera'), before)
  await button(simulation, '适应范围').click()
  assert.equal(await base.getAttribute('data-camera'), before)
  const rectangle = await base.boundingBox()
  await simulation.mouse.move(rectangle.x + 170, rectangle.y + 66)
  await simulation.mouse.down()
  await simulation.mouse.move(rectangle.x + 222, rectangle.y + 97, { steps: 5 })
  await simulation.mouse.up()
  assert.notEqual(await base.getAttribute('data-camera'), before)
  await base.press('Home')
  assert.equal(await base.getAttribute('data-camera'), before)
  await base.press('ArrowLeft')
  assert.notEqual(await base.getAttribute('data-camera'), before)
  await button(simulation, '定位站点').click()
  assert.equal(await west.getAttribute('aria-pressed'), 'true')
  await button(simulation, '适应范围').click()
  await station(simulation, 'station-draft').click()
  await button(simulation, '登记坐标').click()
  await button(simulation, '仿真取点').click()
  await base.click({ position: { x: 45, y: 185 } })
  assert.ok(Number(await simulation.getByRole('spinbutton', exact('纬度')).inputValue()) > 30)
  await button(simulation, '保存坐标').click()
  assert.equal((await simulation.evaluate(() => window.mapFixture.positionWrites.at(-1))).coordinateSystem, 'GCJ02')
  await button(simulation, '编辑坐标').click()
  await button(simulation, '移除坐标').click()
  assert.equal((await simulation.evaluate(() => window.mapFixture.positionWrites.at(-1))).latitude, null)
  await simulation.evaluate(() => window.mapFixture.replaceSites([
    { id: 'later', name: '新增场站', longitude: 121.50, latitude: 31.23, assetCount: 1, attentionCount: 0 },
  ]))
  await marker(simulation, 'later').waitFor()
  assert.equal(await east.count(), 0)
  assert.equal(await west.count(), 0)
  assert.deepEqual(simulationTraffic, [])

  const { page: compact, traffic: compactTraffic } = await visit({ variant: 'demo-same', mode: 'unconfigured', width: 390 })
  await compact.locator('.asset-sim-marker[data-asset-map-site-group]').click()
  await compact.getByRole('group', exact('临近站点')).getByRole('button', exact('西区配电站 · 3 件资产')).click()
  assert.equal(await compact.evaluate(() => window.mapFixture.selection), 'station-west')
  assert.equal(await compact.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.deepEqual(compactTraffic, [])
  if (process.env.HUINENG_TEST_SCREENSHOTS) {
    const { page: desktop } = await visit({ mode: 'unconfigured' })
    await marker(desktop, 'station-east').waitFor()
    await desktop.screenshot({ path: join(process.env.HUINENG_TEST_SCREENSHOTS, 'asset-map-simulation-1366.png') })
    const { page: mobile } = await visit({ mode: 'unconfigured', width: 390 })
    await marker(mobile, 'station-east').waitFor()
    await mobile.screenshot({ path: join(process.env.HUINENG_TEST_SCREENSHOTS, 'asset-map-simulation-390.png') })
  }

  const { page: wrong, traffic: wrongTraffic } = await visit({ mode: 'wrong-host' })
  await wrong.getByText('高德地图暂时无法加载', { exact: true }).waitFor()
  assert.deepEqual(wrongTraffic, [])
  const { page, traffic } = await visit({ mode: 'retry' })
  await page.getByText('高德地图暂时无法加载', { exact: true }).waitFor()
  await button(page, '重试').click()
  await marker(page, 'station-east').waitFor()
  assert.equal(traffic.length, 2)
  assert.deepEqual(await page.evaluate(() => window._AMapSecurityConfig), { serviceHost: origin + '/api/_AMapService' })
  assert.deepEqual(await page.evaluate(() => window.mapCalls.filter(entry => entry[0] === 'convert')), [
    ['convert', 'gps', [[121.511, 31.227]]],
  ])
  assert.ok(await page.evaluate(() => window.mapCalls.find(entry => entry[0] === 'create').slice(1, 3).every(value => value > 0)))
  await marker(page, 'station-west').press('Enter')
  assert.equal(await page.evaluate(() => window.mapFixture.selection), 'station-west')
  await button(page, '放大地图').click()
  await button(page, '缩小地图').click()
  await button(page, '适应范围').click()
  assert.ok(await page.evaluate(() => ['zoomIn', 'zoomOut', 'fit'].every(type => window.mapCalls.some(entry => entry[0] === type))))
  await station(page, 'station-draft').click()
  await button(page, '登记坐标').click()
  await button(page, '地图取点').click()
  await page.getByRole('region', exact('资产位置地图')).click({ position: { x: 14, y: 72 } })
  await button(page, '保存坐标').click()
  await marker(page, 'station-draft').waitFor()
  assert.deepEqual(await page.evaluate(() => window.mapFixture.positionWrites.at(-1)), {
    siteId: 'station-draft', latitude: 31.128765, longitude: 121.608765, coordinateSystem: 'GCJ02',
  })
  assert.equal(await page.evaluate(() => window.mapCalls.filter(entry => entry[0] === 'convert').length), 1)
  await button(page, '编辑坐标').click()
  await button(page, '地图取点').click()
  await station(page, 'station-west').click()
  assert.equal(await page.getByRole('spinbutton', exact('纬度')).count(), 0)
  assert.equal(await page.getByText('点击地图填写高德坐标', { exact: true }).count(), 0)

  const { page: failed } = await visit({ variant: 'geo', mode: 'conversion-failure' })
  await failed.getByText('部分 GPS 坐标暂无法转换。').waitFor()
  const unavailableMarker = failed.getByRole('link', exact('在高德查看'))
  assert.equal(new URL(await unavailableMarker.getAttribute('href')).searchParams.get('coordinate'), 'wgs84')

  const { page: same } = await visit({ variant: 'same', width: 390 })
  await same.locator('[data-asset-map-site-group]').click()
  await same.getByRole('group', exact('同址站点')).getByRole('button', exact('西区配电站 · 3 件资产')).click()
  assert.equal(await same.evaluate(() => window.mapFixture.selection), 'station-west')
  assert.equal(await same.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.deepEqual(errors, [])
  console.log('Asset map: interactive simulation and site boundaries, AMap proxy, coordinate editing and collocated markers passed.')
} finally {
  await browser.close()
  await vite.close()
}
