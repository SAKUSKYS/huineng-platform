// Read-only UI and GLB round-trip checks against a local demo station.
// MODEL_LIBRARY_DIST can point at staged assets without replacing the running UI.
import assert from 'node:assert/strict'
import { chooseField } from './select-fields.mjs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { Box3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

const origin = new URL(process.env.MODEL_LIBRARY_URL || 'http://127.0.0.1:18731').origin
const dist = process.env.MODEL_LIBRARY_DIST
const monitored = ['campus', 'factory', 'power']
// A visible machine to pick in each template. Multiple placements can refer to one device.
const installations = {
  'solar-depot': ['直流充电桩 2', 'charger'],
  switchyard: ['油浸式变压器', 'transformer'],
  'robot-cell': ['进料输送机', 'conveyor'],
  'air-station': ['空压机 1', 'compressor'],
  'pv-field': ['跟踪阵列 2', 'solar-tracker'],
  'battery-park': ['液冷一体柜', 'liquid-cabinet'],
  'wind-farm': ['升压箱变', 'box-substation'],
  'standby-power': ['发电机组 2', 'genset'],
  'water-works': ['反渗透机组', 'ro-skid'],
  wastewater: ['沉淀池', 'clarifier'],
  'hvac-center': ['冷水机组', 'screw-chiller'],
  'fire-room': ['消防水箱', 'water-tank'],
  'automation-panel': ['变频器', 'vfd'],
  machining: ['数控车床', 'cnc-lathe'],
  warehouse: ['电动叉车', 'forklift'],
  'bulk-handling': ['粉料筒仓', 'silo'],
}
const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
  ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 920 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', r => { if (r.status() >= 400) errors.push([r.status(), r.url()]) })
  if (dist) await page.route(origin + '/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith('/api/')) return route.continue()
    await route.fulfill({ path: resolve(dist, path === '/' ? 'index.html' : path.slice(1)) })
  })

  const preview = (id, mode = 'webgl') => page.locator('[data-model-preview="' + id + '"] [data-renderer="' + mode + '"]')
  const item = id => page.locator('[data-library-model="' + id + '"]')
  const filter = value => page.locator('[data-model-filter="' + value + '"]').click()
  const tiles = page.locator('[data-library-model]')
  const tileIds = () => tiles.evaluateAll(list => list.map(n => n.dataset.libraryModel))
  const noReadings = async id => {
    assert.equal(await page.locator('[data-model-point], [data-model-status], [data-model-open]').count(), 0, id)
  }
  const choose = async id => {
    await item(id).click()
    await preview(id).waitFor()
  }
  await page.goto(origin + '/#/model-library')
  const section = key => page.locator('[data-model-section="' + key + '"]').click()
  await preview('campus').waitFor()
  await page.locator('[data-model-point="in1.p"]').waitFor()
  assert.equal(await item('campus').getAttribute('aria-pressed'), 'true')
  assert.equal(await item('warehouse').count(), 0)
  await section('distribution')
  await preview('power').waitFor()
  assert.equal(await item('out1').count(), 0)
  assert.equal(await item('warehouse').count(), 0)
  assert.equal(await item('hv-in').count(), 1)
  assert.equal(await item('pylon').count(), 0)
  await chooseField(page, '模型分类', { label:'低压柜' })
  assert.equal(await item('in1').count(), 1)
  assert.equal(await item('hv-in').count(), 0)
  await section('solar')
  await preview('solar').waitFor()
  await page.locator('[data-model-point="pv1.irr"]').waitFor()
  assert.equal(await item('factory').count(), 0)
  await choose('pv-field')
  await noReadings('pv-field')
  await section('storage')
  await preview('storage').waitFor()
  await page.locator('[data-model-point="ess1.soc"]').waitFor()
  await page.getByLabel('搜索模型').fill('自动导引车')
  await page.locator('.ml-no-selection').waitFor()
  await page.getByRole('button', { name:'在完整目录搜索' }).click()
  await preview('agv').waitFor()
  await section('full')
  await preview('campus').waitFor()
  const grid = page.locator('.ml-grid')
  const afterLayout = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const desktop = page.viewportSize()
  for (const [axis, width, height] of [['scrollTop', 1250, 715], ['scrollLeft', 390, 655]]) {
    await page.setViewportSize({ width, height })
    await afterLayout()
    const before = await grid.evaluate((el, key) => {
      el[key] = 750
      return el[key]
    }, axis)
    assert.ok(before > 500, axis + ' should be away from the selected model')
    await page.setViewportSize(axis === 'scrollTop' ? { width, height: 655 } : { width: 405, height })
    await afterLayout()
    const after = await grid.evaluate((el, key) => el[key], axis)
    // Mobile scroll snapping can recenter a tile by half the width change.
    assert.ok(Math.abs(after - before) < 16, `${axis} changed from ${before} to ${after} on resize`)
  }
  await page.setViewportSize(desktop)
  await afterLayout()
  await choose('out1')
  await page.locator('[data-model-point="out1.rpm"]').waitFor()
  const expand = page.locator('.ml-all')
  await expand.click()
  assert.equal(await page.locator('[data-model-point]').count(), 24)
  await choose('campus')
  assert.equal(await expand.getAttribute('aria-expanded'), 'false')
  await expand.click()
  assert.equal(await page.locator('[data-model-point]').count(), 196)
  await expand.click()
  const ids = await tileIds()
  assert.equal(ids.length, 145)
  assert.equal(new Set(ids).size, ids.length)
  const thumbnails = tiles.locator('img')
  assert.equal(await thumbnails.count(), ids.length)
  assert.deepEqual(await thumbnails.evaluateAll(images => images.map(img => [
    new URL(img.src).pathname, img.loading,
  ])), ids.map(id => ['/twin-tiles/' + id + '.webp', 'lazy']))
  // Force offscreen tiles to load only after checking the page's lazy-loading policy.
  await thumbnails.evaluateAll(images => Promise.all(images.map(img => {
    img.loading = 'eager'
    return img.decode()
  })))
  await filter('scenes')
  const scenes = await tileIds()
  assert.equal(Object.keys(installations).length, 16)
  assert.deepEqual(new Set(scenes), new Set([...monitored, ...Object.keys(installations)]))
  assert.equal(scenes.length, 19)
  await filter('bound')
  const bound = await tileIds()
  assert.equal(bound.length, 11)
  await filter('unbound')
  const unbound = await tileIds()
  assert.equal(unbound.length, 115)
  const devices = new Set([...bound, ...unbound])
  assert.equal(devices.size, 126)
  assert.deepEqual([...scenes, ...bound, ...unbound].sort(), [...ids].sort())
  await chooseField(page, '模型分类', { label: '储能设备' })
  assert.deepEqual((await tileIds()).sort(), ['battery-rack', 'liquid-cabinet', 'pcs'])
  await filter('bound')
  assert.deepEqual(await tileIds(), ['storage'])
  await chooseField(page, '模型分类', { label: '全部分类' })
  await filter('unbound')
  await choose('charger')
  await noReadings('charger')
  await page.locator('[data-model-favorite="charger"]').click()
  await page.reload()
  await preview('charger').waitFor()
  await filter('favorites')
  assert.equal(await tiles.count(), 1)
  assert.equal(await item('charger').count(), 1)
  await filter('all')
  const search = page.getByRole('searchbox', { name: '搜索模型' })
  await search.fill('自动导引车')
  assert.deepEqual(await tileIds(), ['agv', 'warehouse'])
  await filter('scenes')
  assert.deepEqual(await tileIds(), ['warehouse'])
  await preview('warehouse').waitFor()
  await filter('all')
  await search.fill('储能 冷却液')
  assert.equal(await item('liquid-cabinet').count(), 1)
  await search.fill('套管')
  assert.equal(await item('transformer').count(), 1)
  assert.equal(await item('capacitor-bank').count(), 1)
  await choose('transformer')
  await page.locator('.ml-locate').click()
  await page.locator('[data-part-marker]').waitFor()
  await search.fill('')
  await page.getByRole('button', { name: '放大', exact: true }).click()
  await page.locator('.mp-scale').getByText('120%', { exact: true }).waitFor()
  await page.getByRole('button', { name: '俯视', exact: true }).click()
  await page.locator('.mp-scale').getByText('100%', { exact: true }).waitFor()
  await page.getByRole('button', { name: '正视', exact: true }).click()
  const orbit = page.getByRole('button', { name: '自动旋转', exact: true })
  await orbit.click()
  assert.equal(await orbit.getAttribute('aria-pressed'), 'true')
  await page.getByRole('button', { name: '复位', exact: true }).click()
  assert.equal(await orbit.getAttribute('aria-pressed'), 'false')

  let total = 0
  for (const id of ids) {
    await choose(id)
    if (unbound.includes(id) || installations[id]) await noReadings(id)
    if (bound.includes(id) || monitored.includes(id)) assert.ok(await page.locator('[data-model-point]').count() > 0, id)
    const parts = page.locator('[data-model-part]')
    const names = await parts.evaluateAll(list => list.map(p => p.dataset.modelPart))
    assert.ok(names.length >= 3, id)
    assert.equal(new Set(names).size, names.length, id)
    if (installations[id]) assert.ok(names.includes(installations[id][0]), id)
    for (const [i, name] of names.entries()) {
      await parts.nth(i).click()
      const marker = page.locator('[data-part-marker="' + name + '"] i')
      await marker.waitFor()
      assert.ok(await marker.evaluate(el => {
        const p = el.getBoundingClientRect(), frame = el.parentElement.getBoundingClientRect()
        const selected = document.querySelectorAll('[data-model-part][aria-pressed="true"]')
        return selected.length === 1 && selected[0].dataset.modelPart === el.parentElement.dataset.partMarker &&
          p.x >= frame.x && p.y >= frame.y && p.right <= frame.right && p.bottom <= frame.bottom
      }), id + ' ' + name)
      total++
    }
    await parts.last().click()
    assert.equal(await page.locator('[data-part-marker]').count(), 0)
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: '导出 GLB 模型' }).click(),
    ])
    assert.equal(download.suggestedFilename(), id + '.glb')
    const bytes = await readFile(await download.path())
    await download.delete()
    assert.equal(bytes.toString('ascii', 0, 4), 'glTF')
    assert.equal(bytes.readUInt32LE(4), 2)
    assert.equal(bytes.readUInt32LE(8), bytes.length)
    const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '')
    assert.equal(gltf.cameras.length, 0)
    const bounds = new Box3().setFromObject(gltf.scene)
    assert.ok(!bounds.isEmpty() && [...bounds.min, ...bounds.max].every(Number.isFinite), id)
    const meshes = [], machines = []
    gltf.scene.traverse(node => {
      assert.ok(!node.isLight && !node.isLine, id)
      if (node.isMesh) meshes.push(node)
      if (node.userData.twinId) machines.push(node.userData.twinId)
    })
    assert.ok(meshes.length > 0, id)
    if (installations[id]) {
      assert.equal(machines.length, names.length, id)
      assert.ok(machines.includes(installations[id][1]), id)
      for (const device of machines) assert.ok(devices.has(device), id + ' / ' + device)
    }
    console.log(id, meshes.length, 'meshes,', bytes.length, 'bytes')
  }

  console.log(total, 'visible part positions verified')
  // Click through the marker into the canvas to exercise ray picking, then return via the detail header.
  const back = page.locator('[data-return-scene]')
  for (const [id, [name, device]] of Object.entries({ factory: ['电机泵组', 'out1'], ...installations })) {
    await filter('scenes')
    await choose(id)
    await page.locator('[data-model-part="' + name + '"]').click()
    const marker = page.locator('[data-part-marker="' + name + '"] i')
    await marker.waitFor()
    const pos = await marker.boundingBox()
    assert.ok(pos, id + ' ' + name)
    await page.mouse.click(pos.x + pos.width / 2, pos.y + pos.height / 2)
    await preview(device).waitFor()
    assert.equal(await page.locator('[data-part-marker]').count(), 0, device)
    assert.equal(await item(device).getAttribute('aria-pressed'), 'true', device)
    if (unbound.includes(device)) await noReadings(device)
    await back.click()
    await preview(id).waitFor()
    assert.equal(await back.count(), 0, id)
    assert.equal(await item(id).getAttribute('aria-pressed'), 'true', id)
    assert.equal(await page.locator('[data-model-filter="scenes"]').getAttribute('aria-pressed'), 'true')
    assert.deepEqual(await tileIds(), scenes, id)
    if (installations[id]) await noReadings(id)
    console.log(id, 'picked and returned from', device)
  }
  await filter('all')
  await page.setViewportSize({ width: 390, height: 800 })
  await choose('solar')
  await page.locator('[data-model-point="pv1.irr"]').waitFor()
  assert.ok(await page.locator('.model-library-page, .mp-bar').evaluateAll(list =>
    list.every(n => n.scrollWidth <= n.clientWidth + 1)))
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === 'webgl2' ? null : get.call(this, type, ...args)
    }
  })
  await page.reload()
  await preview('solar', 'static').waitFor()
  await page.locator('[data-model-point="pv1.irr"]').waitFor()
  assert.equal(await page.locator('[data-model-part]').count(), 0)
  const fallback = page.locator('.mp-viewport img')
  assert.equal(await fallback.getAttribute('src'), '/twin-preview/solar.webp')
  await fallback.evaluate(img => img.decode())
  assert.deepEqual(errors, [])
  console.log('Model library UI, exports and static fallback passed')
} finally {
  await browser.close()
}
