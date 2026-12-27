import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { chromium } from 'playwright-core'

const dist = resolve(process.env.HUINENG_TEST_DIST || 'dist')
const html = await readFile(join(dist, 'index.html'),'utf8')
const origin = 'http://microgrid-dispatch.localhost/'
const now = Date.parse('2026-12-20T09:00:00+08:00')
const samples = Array.from({length:289}, (_,n)=>({ timestamp:now-(288-n)*300000, gridKw:123, loadKw:123, solarKw:0,
  batteryKw:0, soc:72, backfilled:n===144, gapBefore:n===1 }))
let offline=false, failure=false, gateway='first', account=''
const errors=[], writes=[]
const browser = await chromium.launch({channel:'msedge',headless:true})
const page = await browser.newPage({viewport:{width:1366,height:868},reducedMotion:'reduce'})
page.setDefaultTimeout(6000)
page.on('pageerror',err=>errors.push(err.message))
try {
  await page.clock.setFixedTime(now)
  await page.route('**/*',route=>{
    const req=route.request()
    if (!req.url().startsWith(origin)) return route.abort()
    if (req.method()!=='GET') writes.push(req.method()+' '+req.url())
    const path=new URL(req.url()).pathname
    const json=data=>route.fulfill({json:data})
    if (path==='/') return route.fulfill({contentType:'text/html',body:html})
    if (path==='/api/session') return json(account ? {mode:'authenticated',user:{
      id:account,name:account,username:account,administrator:true,permissions:['analysis.view','monitor.view'],siteScope:'all'}} : {mode:'demo',user:null})
    if (path==='/api/telemetry') return json({timestamp:now,scenario:'normal',energy:samples.at(-1),points:[],
      site:{projectId:'park',instanceId:'station'},delivery:{mode:'simulation',gatewayId:gateway,connected:!offline,
      sentAt:now,intervalMs:2000,staleMs:120000,frames:10}})
    if (path==='/api/energy-history') return failure?route.fulfill({status:503}):json({samples,source:'simulation'})
    if (path.startsWith('/api/')) return json({status:'unconfigured',events:[],assets:[],devices:[],positions:[]})
    const file=resolve(dist,'.'+decodeURIComponent(path))
    return file.startsWith(dist+sep)?route.fulfill({path:file}):route.abort()
  })
  const click=name=>page.getByRole('button',{name,exact:true}).first().click()
  const panel=page.locator('.dispatch')
  await page.goto(origin+'#/microgrid?tab=strategy')
  await click('生成备选策略')
  const candidates=page.getByRole('region',{name:'备选策略'})
  assert.equal(await candidates.locator('tbody tr').count(),3)
  await click('查看推演')
  await page.getByText(/含补传 2 段采样区间/).waitFor()
  assert.match(await panel.innerText(),/123 → 123/)
  await click('储能 SOC')
  await panel.locator('[data-series=projected-soc] path').first().waitFor({state:'attached'})
  await panel.getByLabel('策略',{exact:true}).click()
  await page.getByRole('option',{name:'分时充放与限需'}).click()
  assert.equal(await panel.locator('[data-series=projected-soc]').count(),0)
  await panel.getByLabel('最低 SOC（%）').fill('99')
  await panel.getByRole('alert').waitFor()
  await panel.getByLabel('最低 SOC（%）').fill('25')
  await click('运行推演')
  await click('并网交换')
  await panel.locator('[data-series=baseline-grid] path').first().waitFor({state:'attached'})
  const download=page.waitForEvent('download')
  await click('导出调度明细')
  const csv=await readFile(await (await download).path(),'utf8')
  assert.match(csv,/分时充放与限需/)
  assert.match(csv,/123/)
  await click('保存本地记录')
  await page.getByText('已保存本地推演记录。').waitFor()
  for (const width of [1366,390,320]) {
    await page.setViewportSize({width,height:820})
    await panel.locator('summary').first().click()
    assert.ok(await panel.evaluate(el=>el.scrollWidth <= el.clientWidth+1))
    if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,'microgrid-trial-'+width+'.png')})
  }
  await click('策略记录')
  await page.getByRole('region',{name:'微网推演记录列表'}).waitFor()
  gateway='second'
  await page.reload()
  await page.getByText('暂无推演记录。').waitFor()
  await click('控制策略')
  await click('运行推演')
  offline=true
  await page.reload()
  await panel.getByText(/缺少连续/).waitFor()
  offline=false
  failure=true
  await page.reload()
  await page.getByText('历史读取失败',{exact:true}).first().waitFor()
  assert.equal(await panel.locator('form').count(),0)
  failure=false
  account='operator'
  await page.reload()
  await click('运行推演')
  await panel.getByText(/含补传 2 段采样区间/).waitFor()
  await click('保存本地记录')
  await click('策略记录')
  await page.getByRole('region',{name:'微网推演记录列表'}).waitFor()
  account='second'
  await page.reload()
  await page.getByText('本站暂无控制策略运行记录。').waitFor()
  assert.deepEqual(errors,[])
  assert.deepEqual(writes,[])
  console.log('Microgrid dispatch: measured intervals, candidates, CSV, mobile, errors, gateway and account boundaries passed.')
} catch(e) {
  console.error(errors, (await page.locator('body').innerText()).slice(-650))
  throw e
} finally { await browser.close() }
