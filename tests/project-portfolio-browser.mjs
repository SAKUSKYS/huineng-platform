// Read-only check against the four local projects. Each Playwright profile is temporary.
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const browser = await chromium.launch({channel:'msedge'})
const errors = []
const captures = process.env.PROJECT_CAPTURES
if(captures) await mkdir(captures,{recursive:true})
const root = port => 'http://127.0.0.1:'+port+'/'
async function inspect(port, route = '') {
  const page = await browser.newPage({viewport:{width:1600,height:940},reducedMotion:'reduce'})
  page.setDefaultTimeout(9000)
  page.on('pageerror',e=>errors.push([page.url(),e.message]))
  page.on('response',r=>{if(r.status()>=400)errors.push([page.url(),r.status(),r.url()])})
  await page.goto(root(port)+route)
  return page
}
async function shot(page,name,width=1600) {
  await page.setViewportSize({width,height:940})
  await page.waitForTimeout(350)
  if(captures)await page.screenshot({path:join(captures,name+'.png')})
  if(await page.evaluate(()=>document.documentElement.scrollWidth > innerWidth+1)) errors.push([name,'overflow'])
}
async function station(profile,port,code,expected) {
  const spec=JSON.parse(readFileSync('projects/'+profile+'-station/project.json','utf8'))
  const page = await inspect(port)
  await page.waitForFunction(hash=>location.hash.startsWith('#/'+hash),spec.home)
  await page.waitForTimeout(1300)
  const data=await (await page.request.get(root(port)+'api/telemetry')).json()
  assert.ok(data.delivery.connected)
  assert.equal(data.points.length,expected)
  let samples = 0
  if (profile === 'solar') {
    assert.deepEqual(data.site.bindings,spec.inventory.bindings)
    assert.deepEqual(data.delivery.channels.map(c=>c.gatewayId),['pv-east','pv-west'])
    for (const {deviceId,gatewayId} of data.site.bindings) {
      const points = data.points.filter(p=>p.id.startsWith(deviceId+'.'))
      assert.equal(points.length,18)
      assert.ok(points.every(p=>p.gatewayId===gatewayId))
      const history=await (await page.request.get(root(port)+'api/history?hours=24&point='+deviceId+'.p')).json()
      assert.equal(history.gatewayId,gatewayId)
      assert.ok(history.samples.some(s=>s.value!=null))
      samples+=history.samples.length
    }
  } else {
    assert.ok(data.points.every(p=>p.id.startsWith(code+'.')))
    const history=await (await page.request.get(root(port)+'api/energy-history?hours=24')).json()
    // A recently restarted site may only have the latest reading after an offline interval.
    assert.ok(history.samples.length>0)
    assert.ok(history.samples.every((x,i)=>!('solarKw' in x) && Number.isFinite(x.batteryKw)
      && Number.isFinite(x.soc) && (i===0 || x.timestamp>history.samples[i-1].timestamp)))
    samples=history.samples.length
  }
  await shot(page,profile)
  await shot(page,profile+'-mobile',390)
  await page.setViewportSize({width:1600,height:940})
  for(const route of [...spec.modules.slice(1),'settings','display','device?device='+code]) {
    await page.goto(root(port)+'#/'+route)
    await page.waitForTimeout(route==='twin'?1750:420)
    const text=await page.locator('body').innerText()
    const found=text.match(/(?:园区配电站|西区配电站|配电值班|主进线有功功率|负荷分析|页面不存在|没有此页面的访问权限|功能未启用|服务器错误|加载失败|暂无访问权限)/g)
    if(found||text.length<60) errors.push([profile,route,found,text.slice(-120)])
    if(['twin','screen','model-library','display','my-dashboard','solar-analysis','storage-analysis','points','devices','sites'].includes(route))await shot(page,profile+'-'+route)
  }
  console.log(profile,expected+' points',spec.modules.length+' modules',samples+' samples')
  await page.close()
}
async function hub() {
  const page=await inspect(18731,'#/project-hub?view=projects')
  await page.locator('.hub-grid article').nth(2).waitFor()
  await shot(page,'hub')
  const targets=await page.locator('.hub-grid .primary').evaluateAll(links=>links.map(x=>x.href))
  assert.deepEqual(targets,[18741,18751,18761].map(root))
  await page.locator('.hub-choices button').nth(0).click()
  await page.locator('.hub-choices button').nth(3).click()
  await page.locator('.hub-apply .primary').click()
  await page.waitForURL(/scenes=solar(?:%2C|,)storage/)
  await page.locator('.enterprise-metrics button').nth(1).waitFor()
  assert.equal(await page.locator('.enterprise-metrics button').count(),2)
  await page.locator('.project-hub-switch').click()
  await page.locator('.hub-grid article').nth(2).waitFor()
  await page.locator('.nav-group-toggle[aria-expanded=false]').filter({hasText:'光储与微网'}).all().then(async links=>{for(const link of links)await link.click()})
  const menu=await page.locator('#platform-sidebar').innerText()
  assert.match(menu,/光伏分析/)
  assert.match(menu,/储能分析/)
  assert.doesNotMatch(menu,/微网分析|一次接线图/)
  await shot(page,'hub-compact',390)
  await page.close()
}
try {
  await Promise.all([hub(),station('solar',18751,'pv1',36),station('storage',18761,'ess1',22)])
  assert.deepEqual(errors,[])
  console.log('Independent scopes and combination preview checked.')
} finally {await browser.close()}
