import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {join,resolve,sep} from 'node:path'
import {createInterface} from 'node:readline'
import {chromium} from 'playwright-core'

const dist=resolve(process.env.HUINENG_TEST_DIST || 'dist')
const station=spawn('python',['-B','-X','utf8','-u','-c',`
from tests.test_gateway_controls import GatewayControls
case=GatewayControls()
try:
 case.setUp()
 case.pair(cache=True)
 case.station.monitoring.gateway=case.client
 print(case.station.server_port)
 input()
finally: case.doCleanups()
`],{stdio:['pipe','pipe','inherit'],windowsHide:true})
const exit=once(station,'exit')
const stdout=createInterface({input:station.stdout})
let browser,page
const errors=[],writes=[]
try {
  const [port]=await Promise.race([once(stdout,'line'),exit])
  assert.match(port,/^\d+$/)
  const origin='http://127.0.0.1:'+port
  browser=await chromium.launch({channel:'msedge',headless:true})
  page=await browser.newPage({viewport:{width:1366,height:820},reducedMotion:'reduce'})
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(8000)
  let mismatched=false, home
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin) return route.abort()
    if(req.method()!=='GET') {writes.push(req.method()+' '+url.pathname);return route.abort()}
    if(url.pathname.startsWith('/api/')) {
      if(mismatched && url.pathname==='/api/history') return route.fulfill({json:{point:'other.f',samples:[]}})
      return route.continue()
    }
    const path=resolve(dist,url.pathname==='/'?'index.html':'.'+decodeURIComponent(url.pathname))
    if (home && url.pathname==='/') {
      const html=await readFile(path,'utf8')
      const config=JSON.stringify({...home,home:'overview',name:'西区专项站'})
      return route.fulfill({contentType:'text/html',body:html.replace(/(<script id="project-modules"[^>]*>)[^<]*/, '$1'+config)})
    }
    return path.startsWith(dist+sep)?route.fulfill({path}):route.abort()
  })
  await page.goto(origin+'/#/device?device=out3&tab=facility')
  const panel=page.locator('.facility')
  const click=name=>panel.getByRole('button',{name,exact:true}).click()
  const upload=async content=>panel.locator('input[type=file]').setInputFiles({name:'template.json',mimeType:'application/json',buffer:Buffer.from(content)})
  await panel.getByText('集中空调 · 实时').waitFor()
  await panel.locator('tbody tr').first().waitFor()
  const figure=async()=>parseFloat(await panel.locator('dl').first().locator('dd').last().innerText())
  assert.ok(Math.abs(await figure()-3.6)<.1)
  const file=page.waitForEvent('download')
  await click('下载模板')
  const raw=await readFile(await (await file).path(),'utf8')
  assert.equal(JSON.parse(raw).fields[0].pointId,'out3.p')
  await click('空压站')
  await panel.getByText('无匹配点').waitFor()
  await upload(' '.repeat(16385))
  await panel.getByText('模板超过 16 KB').waitFor()
  await upload(raw.replace('out3.p','other.p'))
  await panel.getByText('机组输入功率 未匹配本站测点').waitFor()
  await upload(raw)
  await panel.getByText('已导入，尚未保存').waitFor()
  await click('保存本机映射')
  await page.reload()
  await panel.getByText('已载入本机映射').waitFor()
  await panel.locator('tbody tr').first().waitFor()
  await panel.locator('input[type=number]').fill('4')
  await panel.getByRole('checkbox').check()
  assert.ok(await panel.locator('tbody td.warn').count()>0)
  const csv=page.waitForEvent('download')
  await click('导出明细')
  assert.match(await readFile(await (await csv).path(),'utf8'),/out3\.flow/)
  for(const width of [1366,768,390,320]){
    await page.setViewportSize({width,height:850})
    await page.waitForTimeout(120)
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1),String(width))
    if(process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,'facility-'+width+'.png')})
  }
  await click('数据中心')
  await panel.getByText(/待接入/).waitFor()
  await click('充电设施')
  await panel.getByText(/待接入/).waitFor()
  await click('给排水')
  await panel.getByText(/待接入/).waitFor()
  await page.goto(origin+'/#/device?device=out1&tab=facility')
  await panel.getByText('动力电机 · 实时').waitFor()
  await panel.locator('tbody tr').first().waitFor()
  assert.ok(Math.abs(await figure()-91)<.1)
  mismatched=true
  await click('近 7 天')
  await panel.getByText(/历史读取失败/).waitFor()
  assert.equal(await panel.locator('tbody tr').count(),0)
  mismatched=false
  await click('重试')
  await panel.locator('tbody tr').first().waitFor()
  for (const [template,kind,label] of [['ev-charging','charging','充电设施'],['water-supply','water','给排水'],
    ['central-cooling','cooling','集中空调'],['data-center','data','数据中心'],['compressed-air','air','空压站']]) {
    const {modules}=JSON.parse(await readFile('templates/'+template+'.json','utf8'))
    home={modules,facility:kind}
    await page.goto(origin+'/?station='+kind+'#/overview')
    await page.getByRole('heading',{name:label+'监测',exact:true}).waitFor()
    await panel.getByText('接入清单',{exact:true}).waitFor()
    assert.equal(await panel.locator('.kinds').count(),0)
    if (kind==='cooling') await panel.getByText('集中空调 · 实时').waitFor()
    else {
      await upload(raw)
      await panel.getByText('模板与本站专项不符').waitFor()
    }
    await page.getByRole('link',{name:'运行概况',exact:true}).click()
    await panel.waitFor({state:'hidden'})
  }
  assert.deepEqual(writes,[])
  assert.deepEqual(errors,[])
  console.log('Facility analysis: signed loopback gateway, six scopes, template validation, persistence, charts, CSV, retries, responsive layout passed.')
} catch(error) {
  console.error(errors,(await page?.locator('body').innerText())?.slice(-700))
  throw error
} finally {
  station.stdin.end('\n')
  await Promise.all([exit,browser?.close()])
}
