// No requests to installed stations, no station changes or actual printing.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import vue from '@vitejs/plugin-vue'
import { createServer } from 'vite'

const timestamp = Date.now()
const points = ['进线总表','动力回路','照明回路'].map((device,i) => ({
  id:i?'out'+i+'.p':'in1.p',device,name:'有功功率',unit:'kW',value:null,quality:'stale',time:timestamp,
}))
const vite = await createServer({configFile:false,root:'projects/enterprise-demo',plugins:[vue()],
  cacheDir:'../../node_modules/.vite-device-labels',optimizeDeps:{entries:['index.html']},
  server:{host:'127.0.0.1',port:0,watch:null,hmr:false,fs:{allow:[process.cwd()]}} })
await vite.listen()
const browser = await chromium.launch({channel:'msedge'})
try {
  const page = await browser.newPage({viewport:{width:1366,height:820},reducedMotion:'reduce'})
  page.setDefaultTimeout(12000)
  await page.addInitScript(()=>{
    window.print = () => { window.parent.paper = [...document.images].map(img=>[img.naturalWidth,img.naturalHeight]) }
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
  })
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  let origin = ''
  await page.route('**/api/**',async route=>{
    const url = new URL(route.request().url())
    if (route.request().method() !== 'GET') return route.abort()
    if (url.pathname === '/api/mobile-access') return route.fulfill({json:{
      revision:3,name:'配电中心',origin,configured:!!origin,canManage:true,
      mobile:{apiVersion:1,configured:!!origin,lastSeenAt:null,version:null},
      capabilities:{workorders:true,inspections:true,photos:true,notifications:true},
    }})
    if (url.pathname === '/api/session') return route.fulfill({json:{mode:'demo'}})
    if (url.pathname === '/api/telemetry') return route.fulfill({json:{timestamp,points}})
    if (url.pathname === '/api/alarms') return route.fulfill({json:{events:[]}})
    return route.fulfill({json:{}})
  })
  await page.goto(vite.resolvedUrls.local[0]+'#/devices')
  const pane = page.locator('dialog.device-labels')
  const open = page.getByRole('button',{name:'设备标签',exact:true})
  const close = pane.getByLabel('关闭详情')
  await open.click()
  await pane.getByText(/本站尚未设置/).waitFor()
  assert.equal(await pane.locator('img').count(),0)
  await close.click()
  origin = 'https://station.example.org:8443'
  await open.click()
  await pane.locator('img').waitFor()
  const count = await pane.locator('.entry').count()
  assert.ok(count > 1)
  await pane.locator('.entry button').filter({hasText:'in1'}).first().click()
  await pane.getByText('复制 NFC 数据').click()
  assert.deepEqual(JSON.parse(await page.evaluate(()=>window.copied)),{type:'huineng-device',version:1,origin,code:'in1'})
  const save = page.waitForEvent('download')
  await pane.getByText('下载单张').click()
  assert.equal((await save).suggestedFilename(),'in1-设备标签.png')
  await pane.locator('input[type=checkbox]').nth(1).uncheck()
  await pane.getByText(/打印 .*张/).click()
  await page.waitForFunction(()=>window.paper?.length)
  assert.deepEqual(await page.evaluate(()=>window.paper), Array(count-1).fill([1080,540]))
  for (const width of [1024,390,320]) {
    await page.setViewportSize({width,height:760})
    await page.waitForTimeout(100)
    assert.ok(await pane.evaluate(el=>el.scrollWidth <= el.clientWidth+1),String(width))
  }
  await close.click()
  await page.getByRole('searchbox',{name:'搜索设备'}).fill('in1')
  await open.click()
  await pane.locator('.entry').first().waitFor()
  assert.equal(await pane.locator('.entry').count(),1)
  await close.click()
  assert.deepEqual(errors,[])
  console.log('Device labels: setup, identity, address, selection, PNG, print sheet, responsive layout and filters OK')
} finally { await browser.close(); await vite.close() }
