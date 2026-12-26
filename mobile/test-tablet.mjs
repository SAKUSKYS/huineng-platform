// Run with node mobile/test-tablet.mjs. All data here is packaged fixture data.
import './build-twin.mjs'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'

const base = 'https://appassets.androidplatform.net/www/'
const output = new URL('../.qa/android-ui/',import.meta.url)
await mkdir(output,{recursive:true})
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge',
  args:['--enable-unsafe-swiftshader']})
const faults = []
const page = await browser.newPage({viewport:{width:1219,height:764},isMobile:true,hasTouch:true})
page.setDefaultTimeout(7500)
page.on('pageerror',error=>faults.push(error.message))
page.on('console',msg=>{ if (msg.type()==='error') faults.push(msg.text().slice(0,120)) })
await page.route('**/*',route=>{
  const url=route.request().url()
  const file=url.slice(base.length)
  assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(?:js|css|html|json|webp|svg)$/.test(file))
  const asset = file === 'tablet-twin.js' ? '../.qa/android-tools/' + file : 'www/'+file
  return route.fulfill({path:fileURLToPath(new URL(asset,import.meta.url))})
})
await page.addInitScript(()=>{window.HuinengNative={isDebugBuild:()=>true,clearSession(){}}})
async function shot(name) {
  await page.waitForTimeout(360)
  assert.ok(await page.evaluate(()=> document.documentElement.scrollWidth <= innerWidth &&
    document.getElementById('content').scrollWidth <= document.getElementById('content').clientWidth+1),name+' overflow')
  await page.screenshot({path:fileURLToPath(new URL('tablet-'+name+'.png',output))})
}
const nav = name => page.locator('[data-tab="'+name+'"]').tap()
const view = page.locator('#twinStage canvas').first()
try {
  await page.goto(base+'index.html')
  await shot('entry')
  await page.locator('#example').tap()
  await view.waitFor()
  await page.locator('#twWait').waitFor({state:'hidden'})
  assert.equal(await page.locator('.tw-device').count(),9)
  await shot('overview')
  await nav('spatial')
  await shot('room')
  const frame = await view.boundingBox()
  assert.ok(frame.width>480 && frame.height>300)
  await page.locator('[data-id="out1"]').tap()
  await page.locator('#modelInspector .tw-caption h3').getByText('动力回路').waitFor()
  await page.waitForTimeout(750)
  await shot('selected')
  await page.locator('#twDeviceInfo').tap()
  await page.locator('#close').tap()
  await nav('devices')
  await page.locator('#deviceList [data-device="动力回路"]').tap()
  await page.locator('body.docked #detailInfo').waitFor()
  await shot('devices')
  await page.locator('#deviceList [data-device="空调回路"]').tap()
  await page.locator('#detailInfo h3').getByText('空调回路').waitFor()
  await page.locator('#viewInTwin').tap()
  await view.waitFor()
  await page.locator('[data-id="out3"][aria-pressed="true"]').waitFor()
  await nav('points')
  await page.locator('#pointList .row').first().tap()
  await shot('points')
  await page.setViewportSize({width:813,height:1150})
  await page.locator('#sheet[aria-modal="true"]').waitFor()
  await page.locator('#close').tap()
  await nav('overview')
  await view.waitFor()
  await shot('portrait')
  await page.setViewportSize({width:1024,height:650})
  await shot('compact')
  await nav('analysis')
  await shot('analysis')
  await nav('profile')
  await shot('profile')
  assert.deepEqual(faults,[])
  console.log('Tablet WebGL, touch, point/device panes, portrait and compact layouts passed.')
} finally {
  if (faults.length) console.error(faults)
  await browser.close()
}
