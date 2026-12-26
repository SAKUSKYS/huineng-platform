// Read-only WebGL checks for the four local sites. HUINENG_TWIN_BUILD may point to a staged Vite build.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { chromium } from 'playwright-core'

const build = process.env.HUINENG_TWIN_BUILD && resolve(process.env.HUINENG_TWIN_BUILD)
const button = (root, name) => root.getByRole('button', { name, exact: true })
const desktop = { width: 1440, height: 880 }
const phone = { width: 390, height: 844 }
const errors = []

async function useSite(page, origin) {
  let html
  if (build) {
    const manifest = /<script[^>]*id="project-modules"[^>]*>.*?<\/script>/s
    const live = await (await page.request.get(origin)).text()
    const staged = await readFile(join(build, 'index.html'), 'utf8')
    assert.match(live, manifest)
    assert.match(staged, manifest)
    html = staged.replace(manifest, () => live.match(manifest)[0])
  }
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== 'GET') {
      errors.push([origin, request.method(), url.pathname])
      return route.abort()
    }
    if (!build || url.origin !== origin || url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/') return route.fulfill({ body: html, contentType: 'text/html' })
    const file = join(build, decodeURIComponent(url.pathname))
    if (!file.startsWith(build + sep)) return route.abort()
    return route.fulfill({ path: file })
  })
}

// Observe the UI's projected pose during the action. A completed click can miss a short transition.
async function move(view, action, { reduced = false, stableSize = false } = {}) {
  const idle = view.and(view.page().locator('[data-camera-moving=false]'))
  await idle.waitFor()
  const trace = await view.evaluateHandle(el => {
    const canvas = el.querySelector('canvas')
    const stage = el.parentElement
    const scales = new Set()
    const sizes = new Set()
    let moved = false, movingWithLabels = false
    function sample() {
      moved ||= el.dataset.cameraMoving === 'true'
      movingWithLabels ||= el.dataset.cameraMoving === 'true' && !!el.querySelector('.tv-annotations, .mp-marker')
      sizes.add([canvas.clientWidth, canvas.clientHeight, canvas.width, canvas.height].join(','))
      const zoom = stage.querySelector('.mp-scale')
      if (zoom) scales.add(parseInt(zoom.textContent, 10))
    }
    sample()
    const observer = new MutationObserver(sample)
    observer.observe(stage, { attributes: true, childList: true, subtree: true, characterData: true })
    return () => {
      sample()
      observer.disconnect()
      return { moved, movingWithLabels, sizes: [...sizes], scales: [...scales],
        sameCanvas: el.isConnected && el.querySelector('canvas') === canvas }
    }
  })
  try {
    await action()
    await view.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    await idle.waitFor()
    const result = await trace.evaluate(finish => finish())
    assert.ok(result.sameCanvas, 'camera change replaced the WebGL canvas')
    assert.ok(!result.movingWithLabels, 'labels remained attached to a moving camera')
    assert.equal(result.moved, !reduced, 'unexpected camera motion state')
    if (stableSize) assert.equal(result.sizes.length, 1, 'canvas resized during inspection: ' + result.sizes)
    return result.scales
  } finally { await trace.dispose() }
}

async function checkMeter(page, view, id, open, reduced = false) {
  const panel = view.locator('.meter-loupe')
  const options = { reduced, stableSize: true }
  const bearing = () => view.evaluate(el => {
    const compass = el.querySelector('.tv-compass span')
    if (!compass) return null
    const rotation = new DOMMatrix(getComputedStyle(compass).transform)
    return Math.atan2(rotation.b, rotation.a)
  })
  const original = await bearing()
  const scales = await move(view, open, options)
  await panel.locator('[data-status="good"], [data-status="alarm"]').first().waitFor()
  assert.ok(await panel.locator('[data-reading]').evaluateAll((rows, device) =>
    rows.length > 0 && rows.every(row => row.dataset.reading.startsWith(device + '.')), id))
  if (original !== null) assert.ok(Math.abs(await bearing()) < .001, id + ' meter did not face forward')
  await move(view, () => page.keyboard.press('Escape'), options)
  await panel.waitFor({ state: 'detached' })
  if (original !== null) {
    await view.locator('.tv-annotations [data-anchor]').first().waitFor({ state: 'attached' })
    assert.ok(Math.abs(await bearing() - original) < .001, id + ' inspection did not restore the camera')
  }
  return scales
}

async function checkLibrary(page) {
  const view = page.locator('.mp-viewport')
  const model = id => page.locator(`[data-model-preview="${id}"] [data-renderer=webgl]`).waitFor()
  const choose = id => page.locator(`[data-library-model="${id}"]`).click()
  const front = button(page.locator('.mp-bar'), '正视')
  await page.locator('.twin-header a[href*="model-library"]').click()
  await model('in1')
  await move(view, () => choose('hv-in'))
  await model('hv-in')
  await move(view, () => choose('in1'))
  await model('in1')
  await move(view, () => front.click())

  // Hit the actual AA01 screen mesh in the orthographic front view.
  const rect = await view.locator('canvas').boundingBox()
  await page.mouse.move(rect.x + rect.width / 2 - rect.height * .094, rect.y + rect.height * .246)
  await view.locator('canvas.mp-pick').waitFor()
  const scales = await checkMeter(page, view, 'in1', async () => {
    await page.mouse.down()
    await page.mouse.up()
  })
  const end = scales.at(-1)
  assert.ok(end > 100 && scales.some(v => v > 100 && v < end), 'expected intermediate zoom: ' + scales)
  assert.equal(await page.locator('.mp-scale').innerText(), '100%')

  // Wheel input must take control during a transition, without a late snap back to 100%.
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
  await move(view, async () => {
    await button(page.locator('.mp-bar'), '俯视').evaluate(el => el.click())
    await page.locator('.mp-viewport[data-camera-moving=true]').waitFor()
    await page.mouse.wheel(0, -240)
  })
  const scale = page.locator('.mp-scale')
  await scale.filter({ hasNotText: /^100%$/ }).waitFor()
  assert.ok(parseInt(await scale.innerText(), 10) > 100)
  await move(view, () => button(page.locator('.mp-bar'), '复位').click())
  assert.equal(await scale.innerText(), '100%')
}

async function exercise(port, id, initial, viewport, reduced = false) {
  const origin = 'http://127.0.0.1:' + port
  const page = await browser.newPage({ viewport, reducedMotion: reduced ? 'reduce' : 'no-preference' })
  page.setDefaultTimeout(12000)
  page.on('pageerror', e => errors.push([port, e.message]))
  page.on('console', msg => {
    if (msg.type() === 'error' && /WebGL|THREE\./i.test(msg.text())) errors.push([port, msg.text()])
  })
  try {
    await useSite(page, origin)
    await page.goto(origin + '/#/twin')
    const view = page.locator('.tv-field')
    const scene = key => page.locator(`[data-view="${key}"] .tv-field.is-ready`).waitFor()
    await scene(initial)
    if (id === 'in1') {
      const cabinet = page.locator('[data-equipment="in1"]')
      if (port === 18741) assert.match(await cabinet.innerText(), /AA01/)
      await move(view, () => cabinet.click(), { reduced })
      await scene(id)
    }
    await checkMeter(page, view, id, () => page.locator('.tv-instrument').click(), reduced)
    if (port === 18741) {
      await move(view, () => page.locator('.tv-back').click(), { reduced })
      await scene('power')
      if (!reduced) {
        await move(view, async () => {
          await page.locator('[data-equipment="hv-in"]').click()
          await page.locator('.tv-field[data-camera-moving=true]').waitFor()
          await page.locator('[data-equipment="in1"]').evaluate(el => el.click())
        })
        await scene('in1')
        await page.locator('[data-equipment="in1"][aria-pressed=true]').waitFor()
        await checkMeter(page, view, 'in1', () => page.locator('.tv-instrument').click())
      }
    }
    if (port === 18731) await checkLibrary(page)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    console.log(port, id, viewport.width, reduced ? 'reduced motion' : 'camera motion', 'passed')
  } finally { await page.close() }
}

const browser = await chromium.launch({ channel: 'msedge' })
try {
  await exercise(18741, 'in1', 'power', desktop)
  await exercise(18731, 'in1', 'campus', desktop)
  await exercise(18751, 'pv1', 'solar', phone)
  await exercise(18761, 'ess1', 'storage', desktop)
  await exercise(18741, 'in1', 'power', phone, true)
  assert.deepEqual(errors, [])
} finally { await browser.close() }
