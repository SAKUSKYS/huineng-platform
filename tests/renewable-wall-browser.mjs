// Both local station origins are fully intercepted. Use gateway fixtures and the staged Vite bundle.
import { chromium } from 'playwright-core'
import { readFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const dist = process.argv[2] || '.qa/rw-test'
const folder = process.env.HUINENG_TEST_SCREENSHOTS || '.qa/renewable-review'
await mkdir(folder, {recursive:true})
const html = await readFile(join(dist,'index.html'),'utf8')
const fixture = JSON.parse(execFileSync('python',['-B','-X','utf8','-c',`
from gateway.model import sampled_values, MEASURES, DEVICE_NAMES
from gateway.energy import energy_frame
from datetime import datetime
import json
at=int(datetime.fromisoformat('2026-12-20T13:30:00+08:00').timestamp()*1000)
points=[dict(id=k,name=MEASURES[k.split('.')[1]][0],device=DEVICE_NAMES[k.split('.')[0]],unit=MEASURES[k.split('.')[1]][1],value=v,quality='good',time=at) for k,v in sampled_values(at,'normal').items() if k.startswith(('ess1.','pv1.'))]
history={k:[] for k in ('pv1.p','pv1.pdc','pv1.irr')}
samples=[]
for t in range(at-86400000,at+1,300000):
    current=sampled_values(t,'normal')
    for k in history: history[k].append(dict(time=t,value=current[k]))
    samples.append(dict(timestamp=t,**energy_frame(t,0)))
print(json.dumps(dict(at=at,points=points,history=history,samples=samples)))
`],{encoding:'utf8',windowsHide:true}))
const browser = await chromium.launch({channel:'msedge'})
try {
for(const [type,port] of [['solar',18751],['storage',18761]]){
  const page=await browser.newPage({viewport:{width:1366,height:768},reducedMotion:'reduce'})
  const errors=[]
  const {name,profile,modules,home}=JSON.parse(await readFile('projects/'+type+'-station/project.json','utf8'))
  const origin='http://127.0.0.1:'+port
  const solar=type==='solar'
  const points=fixture.points.filter(p=>p.id.startsWith(solar?'pv1.':'ess1.'))
  let connected=true
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.clock.setFixedTime(fixture.at)
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==origin || route.request().method()!=='GET') return route.abort()
    const path=url.pathname
    const json=data=>route.fulfill({json:data})
    if(path==='/')return route.fulfill({contentType:'text/html',body:html.replace(/(<script id="project-modules"[^>]*>).*?(<\/script>)/,'$1'+JSON.stringify({name,profile,modules,home})+'$2')})
    if(path==='/api/session')return json({mode:'demo',user:null})
    if(path==='/api/telemetry')return json({timestamp:fixture.at,scenario:'normal',points,delivery:{
      mode:'simulation',gatewayId:type,intervalMs:1000,sentAt:fixture.at,connected,staleMs:60000,lastReceivedAt:fixture.at}})
    if(path==='/api/history'){
      const point=url.searchParams.get('point')
      return json({point,source:'simulation',transport:'push',unit:points.find(p=>p.id===point)?.unit,stepMs:300000,samples:fixture.history[point]})
    }
    if(path==='/api/energy-history')return json({samples:fixture.samples})
    if(path.startsWith('/api/'))return json({status:'unconfigured',events:[]})
    return route.fulfill({path:join(dist,path)}).catch(()=>route.abort())
  })
  const save=async name=>{
    await page.waitForTimeout(240)
    await page.screenshot({path:join(folder,type+'-'+name+'.png')})
    const sizes=await page.locator('.renewable-wall, .renewable-wall main, .board-space,.board,.panel,.converters').evaluateAll(nodes=>nodes.filter(e=>e.clientWidth<e.scrollWidth-1 || e.clientHeight<e.scrollHeight-1).map(e=>[e.className,e.clientWidth,e.scrollWidth,e.clientHeight,e.scrollHeight]))
    console.log(type,name,JSON.stringify(sizes))
    assert.deepEqual(sizes.filter(([id,w,scroll])=>id!=='board-space' || scroll>w+1 || page.viewportSize().width>=980),[])
    assert.deepEqual(errors,[])
  }
  await page.goto(origin+'/#/screen')
  await page.locator('.board [data-series] path').first().waitFor()
  const theme = async expected => {
    const wall = page.locator('.renewable-wall')
    assert.equal(await wall.getAttribute('data-screen-theme'), expected)
    assert.equal(await wall.evaluate(el => getComputedStyle(el).backgroundImage.includes('grid-valley.webp')), expected === 'electric')
  }
  await theme('electric')
  await page.getByRole('button',{name:'切换到原版主题'}).click()
  await theme('classic')
  await page.reload()
  await page.locator('.board [data-series] path').first().waitFor()
  await theme('classic')
  await page.getByRole('button',{name:'切换到电气主题'}).click()
  await theme('electric')
  await save('screen')
  await page.getByRole('link',{name:'进入值守',exact:true}).click()
  await page.locator('.board [data-series] path').first().waitFor()
  await theme('electric')
  await save('display')
  assert.equal(await page.locator('.flow-stage svg').getAttribute('data-direction'),solar?'1':'-1')
  await page.setViewportSize({width:1920,height:1080})
  await save('large')
  await page.getByRole('button',{name:solar?'交直流':'SOC',exact:true}).click()
  await page.locator(solar?'[data-series="pv1.pdc"]':'[data-series="soc"]').waitFor()
  await page.setViewportSize({width:430,height:932})
  await save('phone')
  await page.setViewportSize({width:390,height:844})
  await save('mobile')
  await page.setViewportSize({width:320,height:720})
  await save('compact')
  if(!solar){ await page.getByRole('button',{name:'日内计划',exact:true}).click(); await save('plan') }
  const dc=points.find(p=>p.id.endsWith('.pdc'))
  const breaker=points.find(p=>p.id.endsWith('.s'))
  const idle=async()=>{
    await page.reload()
    await page.locator('.board [data-series] path').first().waitFor()
    assert.equal(await page.locator('.flow-stage svg').getAttribute('data-direction'),'0')
    assert.equal(await page.locator('.pulse').count(),0)
  }
  breaker.value=0
  await idle()
  breaker.value=1
  dc.value*=-1
  await idle()
  dc.value*=-1
  dc.time-=2000
  await idle()
  dc.time=fixture.at
  connected=false
  await page.reload()
  await page.locator('.board').getByText(/网关上报中断/).waitFor()
  assert.equal(await page.locator('.flow-stage svg').getAttribute('data-direction'),'0')
  assert.equal(await page.locator('.pulse').count(),0)
  assert.deepEqual(errors,[])
  await page.close()
}
} finally {await browser.close()}
