// Default: serve frontend files through Playwright, use a running local API for data.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { snapshot, alarmList } from '../projects/power-room/web/model.js'

// Exercise data-quality rules in memory, without changing gateway scenarios or records.
const timestamp = Date.now()
const source = {timestamp, points:[
  {id:'in1.i',quality:'alarm',time:timestamp,value:205.1,unit:'A'},
  {id:'in1.s',quality:'good',time:timestamp,value:2,unit:''},
  {id:'in1.u',quality:'good',time:timestamp,value:null,unit:'V'},
  {id:'in1.p',quality:'stale',time:timestamp,value:12,unit:'kW'},
  {id:'out1.i',quality:'good',time:timestamp,value:Infinity,unit:'A'},
  {id:'out2.p',quality:'good',time:timestamp-60000,value:15,unit:'kW'},
  {id:'out3.s',quality:'good',time:timestamp,value:0,unit:''},
  {id:'out4.i',quality:'good',time:timestamp,value:0,unit:'V'}
]}
const snap = snapshot(source)
assert.equal(snap.point('in1.i').text,'205.1')
assert.equal(snap.point('in1.i').quality,'告警')
assert.equal(snap.point('out3.s').text,'分闸')
for (const id of ['in1.s','in1.u','in1.p','out1.i','out2.p','out4.i','hv-in.p']) assert.equal(snap.point(id).text,'—')
assert.equal(snapshot({...source,scenario:'offline'}).point('in1.i').value,null)
assert.equal(snapshot({timestamp,points:[]}).online,false)
assert.equal(alarmList({events:[{pointId:'out1.rpm'},{pointId:'pv1.p'}]}).length,0)

const origin = process.env.ROOM_URL || 'http://127.0.0.1:18731'
const browser = await chromium.launch(process.env.EDGE_PATH ? { executablePath:process.env.EDGE_PATH } : { channel:'msedge' })
const page = await browser.newPage({ viewport:{width:1440,height:900} })
const errors = []
page.on('pageerror',e=>errors.push(e.message))
page.on('request',req=>{
  if (req.method()!=='GET' || new URL(req.url()).origin!==new URL(origin).origin) errors.push(req.url())
})
page.setDefaultTimeout(7000)
const shot = async name => {
  const path = join(tmpdir(),'power-room-'+name+'.png')
  await page.screenshot({path})
  console.log(path)
}
const goto = hash => page.goto(origin+'/#/'+hash)

// Account setup is confined to an ephemeral Python process, never ROOM_URL.
async function sessionChecks() {
  const service=spawn('python',['-B','-u','-c',`
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from server import HuinengServer
import json
project = Path("projects/power-room")
with TemporaryDirectory() as folder:
    with HuinengServer(0, Path(folder)/"test.sqlite3", dist=project/"web", instance_id="room-test") as app:
        app.project_release=json.loads((project/"legacy-project.json").read_text(encoding="utf-8"))
        Thread(target=app.serve_forever,daemon=True).start()
        print(app.server_port)
        try:
            input()
        finally:
            app.shutdown()
`],{cwd:fileURLToPath(new URL('../',import.meta.url)),stdio:['pipe','pipe','inherit'],windowsHide:true})
  const exited=once(service,'exit')
  const lines=createInterface({input:service.stdout})
  const admin=await browser.newContext()
  const reader=await browser.newContext({viewport:{width:1366,height:768}})
  try {
    const [port]=await Promise.race([once(lines,'line'),exited])
    assert.match(port,/^\d+$/)
    const base='http://127.0.0.1:'+port
    const post=async (ctx,path,data,session)=>{
      const res=await ctx.request.post(base+'/api/'+path,{
        data,headers:{Origin:base,...(session?{'X-CSRF-Token':session.csrfToken}:{})}
      })
      if (!res.ok()) throw Error(path+' '+await res.text())
      return res.json()
    }
    const owner=await post(admin,'session/setup',{name:'测试管理员',username:'room.admin',password:'Temporary-Owner-587'})
    const member={name:'值守人员',username:'room.screen',password:'Room-Screen-257'}
    await post(admin,'accounts',{...member,groupId:'viewer',denials:['analysis.view','alarms.view','devices.view'],
      siteScope:['@current-station']},owner)
    const ownerPage=await admin.newPage()
    await ownerPage.goto(base+'/#/overview')
    await ownerPage.getByRole('link',{name:'账号管理'}).waitFor({timeout:6000})
    const board=await reader.newPage()
    board.setDefaultTimeout(6000)
    const reads=[]
    board.on('request',req=>{ if (/\/api\/(telemetry|alarms|history)/.test(req.url())) reads.push(req.url()) })
    await board.route('**/accounts.html*',r=>r.fulfill({contentType:'text/html',body:'<title>Accounts</title>'}))
    async function redirect() {
      await board.goto(base+'/#/display?return=https://example.invalid')
      await board.waitForURL('**/accounts.html?return=*')
      assert.equal(new URL(board.url()).searchParams.get('return'),'/#/display')
      assert.equal(reads.length,0)
    }
    await redirect()
    const first=await post(reader,'session/login',{username:member.username,password:member.password})
    assert.ok(first.user.mustChangePassword)
    await redirect()
    const session=await post(reader,'session/password',{currentPassword:member.password,newPassword:'Replacement-865-Test'},first)
    await board.goto(base+'/#/display')
    await board.locator('#switch-summary .counts').waitFor()
    assert.equal(await board.locator('nav a').count(),2)
    assert.equal(await board.locator('main a').count(),0)
    await board.goto(base+'/#/history')
    await board.waitForURL('**/#/overview')
    await board.locator('#connection .good').waitFor()
    assert.ok(reads.length && reads.every(url=>url===base+'/api/telemetry'))
    assert.equal((await reader.request.get(base+'/api/history?point=in1.p&hours=1')).status(),403)
    await post(reader,'session/logout',{},session)
    await board.click('#reload')
    await board.waitForURL('**/accounts.html?return=*')
  } finally {
    service.stdin.end('\n')
    await Promise.all([admin.close(),reader.close(),exited])
  }
}
if (!process.env.ROOM_URL) await page.route('**/*', async route=>{
  const file = new URL(route.request().url()).pathname.slice(1) || 'index.html'
  if (file.startsWith('api/')) return route.continue()
  if (!/^[a-z.-]+$/.test(file)) return route.abort()
  return route.fulfill({path:fileURLToPath(new URL('../projects/power-room/web/'+file,import.meta.url))})
})
try {
  await goto('overview')
  await page.locator('#connection .good').waitFor()
  await page.locator('.chart canvas').waitFor()
  await shot('overview')
  await page.click('nav a[href="#/display"]')
  await page.locator('#cabinet-strip').waitFor()
  await page.reload()
  await page.locator('.chart canvas').waitFor()
  assert.equal(await page.locator('nav').isVisible(),false)
  assert.equal(await page.locator('#cabinet-strip>div').count(),9)
  assert.equal(await page.evaluate(()=>document.fullscreenElement),null)
  assert.ok(await page.locator('#clock').isVisible())
  assert.equal(await page.evaluate(()=>document.documentElement.scrollHeight),900)
  await shot('display')
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{
    value:{writeText:async text=>{window.testCopy=text}}
  }) && true)
  await page.click('#copy')
  assert.equal(await page.evaluate(()=>window.testCopy),new URL('/#/display',origin).href)
  if (await page.locator('#fullscreen').isVisible()) {
    await page.click('#fullscreen')
    await page.waitForFunction(()=>!!document.fullscreenElement)
    await page.click('#fullscreen')
    await page.waitForFunction(()=>!document.fullscreenElement)
  }
  await page.click('#leave')
  await page.locator('#cabinet-table').waitFor()
  assert.equal(await page.locator('.drawing a').count(),9)
  assert.equal(await page.locator('#cabinet-table tbody tr').count(),9)
  assert.doesNotMatch(await page.locator('body').innerText(),/光伏|储能|NaN|undefined/)
  await page.click('[data-voltage="1"]')
  assert.equal(await page.locator('#cabinet-table tbody tr').count(),4)
  await page.click('#expand')
  await page.locator('dialog .drawing a[href$="hv-pt"]').click()
  await page.locator('#point-table tbody').waitFor()
  assert.equal(await page.locator('#point-table tbody tr').count(),6)
  await shot('devices')
  await page.locator('#point-table a[href*="hv-pt.uab"]').click()
  await page.locator('canvas').waitFor()
  await page.locator('canvas').press('ArrowLeft')
  await page.locator('output').waitFor()
  await shot('history')
  await page.selectOption('#range','6')
  await page.locator('canvas').waitFor()
  await goto('points')
  await page.locator('#point-table tbody').waitFor()
  assert.equal(await page.locator('#point-table tbody tr').count(),148)
  await page.fill('#query','out3.pf')
  assert.equal(await page.locator('#point-table tbody tr').count(),1)
  await page.selectOption('#type','digital')
  assert.equal(await page.locator('#point-table tbody tr').count(),0)
  await page.fill('#query','')
  assert.equal(await page.locator('#point-table tbody tr').count(),8)
  await shot('points')
  await page.click('nav a[href="#/alarms"]')
  await page.locator('#events').waitFor()
  await page.selectOption('#level','3')
  await shot('alarms')
  await page.setViewportSize({width:390,height:844})
  await goto('overview')
  await page.locator('.chart canvas').waitFor()
  await shot('mobile')
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390)
  await page.click('#right')
  assert.ok(await page.locator('#diagram').evaluate(node=>node.scrollLeft>0))
  await page.click('#left')
  await page.route('**/api/telemetry',route=>route.abort())
  await page.click('#reload')
  await page.locator('#connection .warn').waitFor()
  assert.equal(await page.locator('.drawing .unknown').count(),8)
  assert.equal(await page.locator('.drawing .closed').count(),0)
  const restrictedCalls = []
  await page.route(/\/api\/(history|alarms)\b/,route=>{
    restrictedCalls.push(route.request().url())
    return route.abort()
  })
  await page.route('**/project-modules.json',route=>route.fulfill({json:{home:'overview',modules:['points','overview']}}))
  await page.reload()
  await goto('alarms')
  await page.locator('#totals').waitFor()
  assert.equal(await page.locator('nav a').count(),2)
  assert.equal(await page.locator('a[href*="devices"],a[href*="history"],a[href*="alarms"]').count(),0)
  assert.deepEqual(restrictedCalls,[])
  assert.deepEqual(errors,[])
  if (process.env.ROOM_SESSION_CHECK==='1') await sessionChecks()
  console.log('Power room browser checks passed')
} catch(error) {
  console.error(errors, (await page.locator('body').innerText()).slice(0,300))
  throw error
} finally {
  await browser.close()
}
