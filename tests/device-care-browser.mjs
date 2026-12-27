import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'

const station=spawn('python',['-B','-X','utf8','-u','-c',`
from tests.test_gateway_controls import GatewayControls
case=GatewayControls()
try:
 case.setUp()
 case.pair(cache=True)
 print(case.station.server_port)
 input()
finally: case.doCleanups()
`],{stdio:['pipe','pipe','inherit'],windowsHide:true})
const exit=once(station,'exit')
const stdout=createInterface({input:station.stdout})
let browser, vite
try {
  const [port]=await Promise.race([once(stdout,'line'),exit])
  assert.match(port,/^\d+$/)
  const origin='http://127.0.0.1:'+port
  vite=await createServer({cacheDir:'node_modules/.vite-care',server:{host:'127.0.0.1',port:0,hmr:false}})
  await vite.listen()
  browser=await chromium.launch({channel:'msedge'})
  const page=await browser.newPage({viewport:{width:1366,height:820},reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(8000)
  await page.route('**/api/**', async route=>{
    const req=route.request(), u=new URL(req.url())
    if(req.method()!=='GET' && u.pathname!=='/api/device-care') return route.abort()
    const headers={...req.headers(), origin}
    delete headers.host
    await route.fulfill({response:await route.fetch({url:origin+u.pathname+u.search,headers})})
  })
  await page.goto(vite.resolvedUrls.local[0]+'#/device?device=in1&tab=care')
  const panel=page.locator('.care')
  const button=name=>panel.getByRole('button',{name,exact:true})
  await button('保养计划').click()
  const dialog=panel.locator('dialog')
  await dialog.getByLabel('名称').fill('轴承检查')
  await dialog.locator('input[type=date]').fill('2023-01-01')
  await button('保存登记').click()
  await panel.getByRole('heading',{name:'轴承检查'}).waitFor()
  await page.reload()
  await button('检修复核').click()
  for (const [label,value] of [['对照参数','温升'],['单位','K'],['检修前','51'],['检修后','42'],['说明','复测完成']])
    await dialog.getByLabel(label,{exact:true}).fill(value)
  await dialog.locator('input[type=file]').setInputFiles({name:'check.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7\n%%EOF')})
  await button('保存登记').click()
  await panel.getByText(/变化 -9 K/).waitFor()
  const download=page.waitForEvent('download')
  await panel.getByText(/PDF ·/).click()
  assert.equal((await download).suggestedFilename(),'in1-2.pdf')
  for (const width of [1024,390,320]) {
    await page.setViewportSize({width,height:800})
    await page.waitForTimeout(120)
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1),String(width))
  }
  assert.deepEqual(errors,[])
  console.log('Service scheduling, refresh, inspection evidence, before/after, attachment and narrow layouts passed')
} finally {
  station.stdin.end('\n')
  await Promise.all([exit,browser?.close(),vite?.close()])
}
