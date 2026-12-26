import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'

// Exercise the staged bundle without contacting a running station.
const root = resolve(process.argv[2] ?? 'dist')
const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  const origin = 'http://rotors.localhost'
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort()
    if (url.pathname === '/api/session') return route.fulfill({ json: { mode:'demo', user:null } })
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { timestamp:0, scenario:'offline', points:[], events:[] } })
    return route.fulfill({ path:resolve(root,url.pathname.slice(1) || 'index.html') })
  })
  const open = async id => {
    await page.goto(origin + '/#/model-library?model=' + id)
    await page.locator('[data-model-preview="' + id + '"] [data-renderer="webgl"]').waitFor()
    await page.locator('[data-camera-moving="false"]').waitFor()
  }
  const toggle = page.locator('.mp-rotors')
  const shot = async () => {
    const { x,y,width,height } = await page.locator('.mp-viewport canvas').boundingBox()
    // Exclude controls, hover hints and animated page backgrounds.
    return page.screenshot({ clip: { x:x+width*.35, y:y+height*.14, width:width*.3, height:height*.56 } })
  }
  const checkMotion = async expected => {
    const before = await shot()
    await page.waitForTimeout(290)
    assert.equal(before.equals(await shot()), !expected)
  }
  await open('axial-fan')
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
  await checkMotion(true)
  await toggle.click()
  await page.waitForTimeout(1450)
  await checkMotion(false)
  await toggle.click()
  await checkMotion(true)
  await page.emulateMedia({ reducedMotion:'reduce' })
  await page.locator('.mp-rotors[aria-pressed="false"]').waitFor()
  await checkMotion(false)
  await open('wind')
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
  await toggle.click()
  await checkMotion(true)
  await page.locator('[data-model-part="风机叶片"]').click()
  const marker = page.locator('[data-part-marker="风机叶片"] i')
  await marker.waitFor()
  const initial = await marker.boundingBox()
  await page.waitForTimeout(350)
  const next = await marker.boundingBox()
  assert.ok(Math.hypot(initial.x-next.x,initial.y-next.y)>3, 'blade marker must follow the rotor')
  await open('transformer')
  assert.equal(await toggle.count(), 0)
  assert.deepEqual(errors, [])
  console.log('Verified animated blades, pause, motion preference, explicit replay and non-rotating models.')
} finally { await browser.close() }
