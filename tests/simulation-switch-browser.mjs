// Run with a private Vite output directory. Both servers and databases are disposable.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomInt, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const build = process.argv[2]
assert.ok(build, 'Pass a local Vite build directory')
const worker = spawn('python', ['-B','-u','-X','utf8','-c',`
import socket, sys, secrets
from pathlib import Path
from threading import Thread
from tempfile import TemporaryDirectory
from contextlib import ExitStack
from server import HuinengServer, Handler
from gateway.server import GatewayServer

Handler.log_request = lambda *args: None
with ExitStack() as stack:
    root = Path(stack.enter_context(TemporaryDirectory()))
    secret = secrets.token_hex(32)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        field = sock.getsockname()[1]
        app = stack.enter_context(HuinengServer(0, root/'site.db', instance_id='qa-site', dist=Path(sys.argv[1]),
            gateway=dict(id='qa-edge', port=field, push=True, mode='simulation', intervalMs=500, secret=secret)))
    gateway = stack.enter_context(GatewayServer(field, instance_id='qa-edge', customer_id='qa-site',
        customer_port=app.server_port, interval_ms=500, secret=secret, outbox_path=root/'field.db', point_table_path=root/'controls.db'))
    for server in (app, gateway):
        thread = Thread(target=server.serve_forever,args=(0.05,))
        thread.start()
        stack.callback(thread.join)
        stack.callback(server.shutdown)
    print(app.server_port)
    sys.stdin.readline()
`,build],{stdio:['pipe','pipe','inherit'],windowsHide:true})
const exit = once(worker,'exit')
let browser, page
const errors = []
try {
  const [ready] = await Promise.race([once(worker.stdout,'data'),exit])
  assert.match(String(ready).trim(),/^\d+$/)
  const origin = 'http://127.0.0.1:' + String(ready).trim()
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ?
    {executablePath:process.env.HUINENG_TEST_BROWSER} : {channel:'msedge'})

  page = await browser.newPage({reducedMotion:'reduce',timezoneId:'America/New_York', viewport:{width:1440,height:900}})
  page.setDefaultTimeout(12500)
  page.on('pageerror',error=>errors.push(error.message))
  const writes = []
  const receipts = []
  const password = randomUUID()
  let auth, snapshot, failure, ingest=false, reads=0
  await page.route('**/*',async route=>{
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (auth && url.pathname === '/api/session') return route.fulfill({json:auth})
    if (ingest && url.pathname === '/api/telemetry') {
      const response=await route.fetch()
      const json=await response.json()
      json.delivery.mode='ingest'
      json.source='ingest'
      return route.fulfill({response,json})
    }
    if (url.pathname === '/api/operation-security' && request.method()==='POST' && request.postDataJSON().action==='password')
      return route.continue()
    if (url.pathname === '/api/station-control') {
      if (request.headers()['x-role'] !== 'operator') errors.push('Missing operator role')
      if (request.method()==='POST') {
        const {verification,...command}=request.postDataJSON()
        if (verification?.method!=='password' || verification.password!==password) errors.push('Missing operation proof')
        writes.push(command)
        if (failure==='offline') return route.abort('failed')
        if (failure) return route.fulfill(failure)
      } else {
        reads++
        if (snapshot) return route.fulfill({json:snapshot})
      }
      return route.continue()
    }
    if (request.method()!=='GET') return route.abort()
    return route.continue()
  })
  page.on('response',async r=>{
    if (r.url()===origin+'/api/station-control' && r.request().method()==='POST' && r.ok())
      receipts.push((await r.json()).record)
  })
  const check = async name => {
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    const overflow = await page.locator('html,main,.op-settings,.tv-bar,.meter-top,.ml-header,.ops-dialog,.sim-switch-dialog').evaluateAll(nodes =>
      nodes.filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.scrollWidth-el.clientWidth]))
    if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,name+'.png')})
    assert.deepEqual(overflow,[],name+' overflow')
  }
  const go=path=>page.goto(origin+'/#/'+path)
  const trigger=(scope=page,id='out1.s')=>scope.locator('[data-switch-point="'+id+'"]')
  const dialog=page.getByRole('dialog',{name:'开关操作'})
  const button=name=>dialog.getByRole('button',{name,exact:true})
  const prepare=async reason=>{
    await dialog.getByLabel('操作原因').fill(reason)
    await button('核对操作').click()
    await dialog.getByText('请核对操作').waitFor()
    assert.ok(await dialog.getByRole('button',{name:/^确认[分合]闸$/}).isDisabled())
    const proof = dialog.getByLabel('操作密码',{exact:true})
    assert.ok(!(await proof.inputValue()))
    await proof.fill(password)
  }
  const close=async()=>{
    await button('关闭详情').click()
    await dialog.waitFor({state:'detached'})
  }
  const read=async()=>{
    const response=await page.request.get(origin+'/api/station-control',{headers:{'X-Role':'operator'}})
    assert.equal(response.status(),200)
    return response.json()
  }
  await go('device?device=out1')
  await trigger(page.locator('.detail-actions')).click()
  await dialog.getByRole('link',{name:'前往操作验证'}).click()
  const settings=page.locator('.op-settings')
  await settings.getByRole('button',{name:'设置密码',exact:true}).click()
  await settings.getByLabel('新操作密码',{exact:true}).fill(password)
  await settings.getByLabel('确认操作密码',{exact:true}).fill(password)
  await settings.getByRole('button',{name:'保存操作密码'}).click()
  await settings.getByText('操作密码已保存。').waitFor()
  await settings.getByRole('button',{name:'绑定手机'}).click()
  assert.ok(await settings.getByRole('button',{name:'发送验证码'}).isDisabled())
  await settings.getByRole('button',{name:'告警邮件'}).click()
  await settings.getByText('邮件主题').waitFor()
  await check('settings')
  await go('twin?device=in1')
  await page.locator('.tv-instrument').waitFor()
  await page.getByRole('button',{name:'开关列表',exact:true}).click()
  const picker=page.getByRole('dialog',{name:'开关列表',exact:true})
  await picker.waitFor()
  assert.deepEqual(await picker.locator('[data-switch-option]').evaluateAll(nodes=>nodes.map(node=>node.dataset.switchOption)),
    ['out1.s','out2.s','out3.s'])
  await check('picker')
  await picker.locator('[data-switch-option="out3.s"]').click()
  await dialog.getByText('out3.s',{exact:true}).waitFor()
  await close()
  assert.equal(writes.length,0)
  assert.equal(await trigger(page,'in1.s').count(),0)
  await page.locator('[data-equipment="out1"]').click()
  const bar=page.locator('.tv-bar')
  const meter=page.locator('.meter-loupe')
  await trigger(bar).waitFor()
  await check('selected')
  await trigger(bar).click()
  await dialog.waitFor()
  assert.equal(await button('核对操作').isDisabled(),true)
  await close()
  await page.locator('.tv-instrument').click()
  await trigger(meter).waitFor()
  const canvas=await page.locator('.tv-field canvas').elementHandle()
  const geometry=()=>canvas.evaluate(node=>[node.width,node.height,node.clientWidth,node.clientHeight,node.isConnected])
  const position=await geometry()
  const hash=page.url()
  await check('meter')
  await trigger(meter).click()
  await prepare('负荷检查')
  await check('confirm')
  assert.equal(writes.length,0)
  await button('返回修改').click()
  await prepare('负荷检查')
  const field=dialog.locator('[data-switch-result]')
  await button('确认分闸').click()
  await dialog.locator('[data-switch-result="verified"]').waitFor()
  assert.equal(writes.length,1)
  assert.equal(writes[0].expected,1)
  assert.equal(writes[0].target,0)
  assert.match(writes[0].requestId,/^[0-9a-f]{32}$/)
  assert.equal(writes[0].pointId,'out1.s')
  assert.equal(writes[0].reason,'负荷检查')
  assert.ok(['sending','awaiting','verified'].includes(receipts[0].status))
  const state=await read()
  assert.ok(!JSON.stringify(state).includes(password))
  assert.ok(state.records.every(row=>!('verification' in row)))
  const executed=state.records.find(r=>r.requestId===writes[0].requestId)
  assert.equal(executed.status,'verified')
  assert.equal(executed.readValue,0)
  assert.ok(executed.readAt>executed.sampleTime)
  assert.deepEqual(await dialog.locator('.sim-comparison b').allTextContents(),['分闸','分闸'])
  await check('verified')
  await close()
  await meter.locator('[data-bit="0"]').waitFor()
  assert.deepEqual(await geometry(),position)
  assert.equal(page.url(),hash)
  await meter.getByRole('button',{name:'关闭仪表'}).click()

  await go('model-library?model=out1')
  await trigger(page.locator('.ml-header')).click()
  await dialog.locator('[data-control-record="verified"]').waitFor()
  await close()
  await page.locator('.mp-inspect').click()
  await trigger(meter).click()
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  await meter.waitFor()
  assert.equal(writes.length,1)

  await go('live')
  await page.locator('.diagram-switches').click()
  await picker.waitFor()
  assert.equal(await picker.locator('[data-switch-option]').count(),3)
  await page.keyboard.press('Escape')
  await picker.waitFor({state:'detached'})
  assert.equal(writes.length,1)
  await page.locator('[data-item-id="power-switch"][data-switch-point="out1.s"]').click()
  await dialog.waitFor()
  await check('live')
  await prepare('恢复供电')
  await button('确认合闸').click()
  await dialog.locator('[data-switch-result="verified"]').waitFor()
  assert.equal(writes.length,2)
  assert.equal(writes[1].expected,0)
  assert.equal(writes[1].target,1)
  assert.equal((await read()).records.find(r=>r.requestId===writes[1].requestId).readValue,1)
  await close()
  await page.locator('[data-item-id="main-breaker"]').click()
  assert.equal(await dialog.count(),0)
  await go('device?device=out1')
  await trigger(page.locator('.detail-actions')).click()
  await dialog.waitFor()
  assert.equal(await dialog.locator('[data-control-record="verified"]').count(),2)
  await close()

  // Explicit error, blocked sampling and restricted sessions exercise the UI without issuing more commands.
  failure={status:409,json:{error:'控制位置已变更，请重新核对'}}
  await trigger(page.locator('.detail-actions')).click()
  await prepare('核对错误处理')
  await button('确认分闸').click()
  await dialog.getByText(/控制位置已变更/).waitFor()
  assert.equal(await field.count(),0)
  await close()
  snapshot=await read()
  const pending={...executed,status:'awaiting',readValue:null,readAt:null,detail:'等待签收后的开关读数'}
  snapshot.records=[pending]
  await trigger(page.locator('.detail-actions')).click()
  await dialog.locator('[data-switch-result="awaiting"]').waitFor()
  assert.equal(await dialog.getByText('回读一致',{exact:true}).count(),0)
  assert.equal(await button('核对操作').count(),0)
  snapshot.records=[{...pending,status:'mismatch',readValue:1,readAt:Date.now(),detail:'网关读数仍为合闸'}]
  await button('刷新').click()
  await dialog.locator('[data-switch-result="mismatch"]').waitFor()
  await dialog.getByText('网关读数仍为合闸',{exact:true}).waitFor()
  await close()
  const ackTimeout={...pending,status:'timeout',acceptedAt:null,detail:'网关应答未确认，请核对最新位置'}
  const readTimeout={...pending,status:'timeout',requestId:writes[1].requestId,detail:'未收到新采样'}
  assert.ok(readTimeout.acceptedAt>0)
  for (const [result,label,prior,priorLabel] of [
    [ackTimeout,'网关应答超时',readTimeout,'回读超时'],
    [readTimeout,'回读超时',ackTimeout,'网关应答超时'],
  ]) {
    snapshot.records=[{...result,status:result.acceptedAt==null?'sending':'awaiting'},prior]
    await trigger(page.locator('.detail-actions')).click()
    await field.getByText(result.acceptedAt==null?/应答期限/:/回读期限/).waitFor()
    snapshot.records=[result,prior]
    await button('刷新').click()
    await field.getByText(label,{exact:true}).waitFor()
    await dialog.locator('[data-control-record="timeout"]').getByText(priorLabel,{exact:true}).waitFor()
    await close()
  }
  snapshot=await read()
  await trigger(page.locator('.detail-actions')).click()
  await prepare('过期采样检查')
  snapshot.points.find(p=>p.pointId==='out1.s').sampleTime=Date.now()-9000
  await button('确认分闸').click()
  await dialog.getByText(/确认采样已过期/).waitFor()
  assert.equal(writes.length,3)
  assert.ok(await button('确认分闸').isDisabled())
  await close()
  snapshot=await read()
  snapshot.points=snapshot.points.map(p=>({...p,value:null,sampleTime:null,blocked:'网关未上报或已断联'}))
  await trigger(page.locator('.detail-actions')).click()
  await dialog.getByText('网关未上报或已断联').waitFor()
  assert.equal(await button('核对操作').isDisabled(),true)
  await close()
  auth={mode:'authenticated',canSetup:false,user:{id:'tester',name:'值班员',username:'tester',
    administrator:false,mustChangePassword:false,permissions:['devices.view','monitor.view']}}
  snapshot=await read()
  await page.reload()
  await trigger(page.locator('.detail-actions')).click()
  await dialog.getByText(/仅可查看/).waitFor()
  assert.equal(await button('核对操作').count(),0)
  await close()
  auth=undefined
  snapshot=undefined
  // Intercept all SMS traffic in this context. No phone provider or SMS account is used.
  const securityURL=origin+'/api/operation-security'
  const controlURL=origin+'/api/station-control'
  const profile=await (await page.request.get(securityURL,{headers:{'X-Role':'operator'}})).json()
  const station=await read()
  const phone='+10000000000'
  const masked='100****0000'
  const code=String(randomInt(100000,1000000))
  const challengeId=randomUUID()
  const steps=[]
  let intent, proved=false
  Object.assign(profile,{loginRequired:true,smsReady:true})
  await page.route(securityURL,route=>{
    const req=route.request()
    if(req.method()==='GET') return route.fulfill({json:profile})
    const data=req.postDataJSON()
    steps.push(data.action)
    if(data.action==='bindSend' && data.password===password && data.phone===phone)
      return route.fulfill({json:{...profile,challengeId,expiresIn:300}})
    if(data.action==='bind' && data.challengeId===challengeId && data.code===code) profile.phone=masked
    else if(data.action==='method' && data.password===password && data.method==='sms' && profile.phone) profile.method='sms'
    else if(data.action==='controlSend' || data.action==='currentSend') {
      if(data.action==='controlSend') intent=data
      return route.fulfill({json:{...profile,challengeId,expiresIn:300}})
    } else if(data.action==='method' && data.password===password && data.method==='password' &&
        data.currentChallengeId===challengeId && data.currentCode===code) profile.method='password'
    else return route.fulfill({status:403,json:{error:'验证请求不完整'}})
    return route.fulfill({json:profile})
  })
  await page.route(controlURL,route=>{
    const req=route.request()
    if(req.method()==='GET') {
      const points=station.points.map(point=>({...point,sampleTime:Date.now()}))
      return route.fulfill({json:{...station,points,security:profile}})
    }
    const data=req.postDataJSON()
    const proof=data.verification
    proved=proof?.method==='sms' && proof.challengeId===challengeId && proof.code===code &&
      !('password' in proof) && ['requestId','pointId','target','expected','reason'].every(k=>data[k]===intent?.[k])
    return route.fulfill({status:409,json:{error:'本次操作未执行'}})
  })
  await go('settings?tab=operation-security')
  await page.reload()
  const settingButton=name=>settings.getByRole('button',{name,exact:true})
  await settingButton('绑定手机').click()
  await settings.getByLabel('手机号').fill(phone)
  await settings.getByLabel('操作密码',{exact:true}).fill(password)
  await settingButton('发送验证码').click()
  await settings.getByLabel('短信验证码').fill(code)
  await settingButton('确认绑定').click()
  await settingButton('使用短信验证').click()
  await settings.getByLabel('操作密码',{exact:true}).fill(password)
  await settingButton('确认切换').click()
  await settingButton('使用操作密码').waitFor()
  await go('device?device=out1')
  await trigger(page.locator('.detail-actions')).click()
  await dialog.getByLabel('操作原因').fill('短信核对')
  await button('核对操作').click()
  await button('发送验证码').click()
  await dialog.getByLabel('短信验证码').fill(code)
  await button('确认分闸').click()
  await dialog.getByText('本次操作未执行').waitFor()
  assert.ok(proved)
  await close()
  await go('settings?tab=operation-security')
  await settingButton('使用操作密码').click()
  await settings.getByLabel('操作密码',{exact:true}).fill(password)
  assert.ok(await settingButton('确认切换').isDisabled())
  await settingButton('发送至原手机').click()
  await settings.getByLabel('短信验证码').fill(code)
  await settingButton('确认切换').click()
  await settingButton('使用短信验证').waitFor()
  assert.deepEqual(steps,['bindSend','bind','method','controlSend','currentSend','method'])
  await page.unroute(securityURL)
  await page.unroute(controlURL)
  await go('device?device=out1')
  for (const width of [390,320]) {
    await page.setViewportSize({width,height:830})
    if (width===390) await page.evaluate(()=>window.huinengAppearance.write({mode:'light',shape:'glass-v3'}))
    await go('settings?tab=operation-security')
    await settings.getByRole('button',{name:'修改密码',exact:true}).click()
    await check('settings-'+width)
    await go('twin?device=out1')
    await page.reload()
    await page.locator('.tv-instrument').click()
    await trigger(meter).waitFor()
    await check('meter-'+width)
    await trigger(meter).click()
    await prepare('手机核对')
    await check('confirm-'+width)
    await close()
  }
  const prior=reads
  ingest=true
  await page.reload()
  await page.locator('.tv-instrument').waitFor()
  await page.locator('.tv-switch').waitFor()
  assert.equal(await trigger().count(),0)
  assert.equal(reads,prior)
  assert.equal(writes.length,3)
  // A POST lost before it arrives must never be resent, even if the operator reopens the dialog.
  ingest=false
  failure='offline'
  await page.reload()
  await trigger(bar).click()
  await prepare('请求未到站')
  await button('确认分闸').click()
  await dialog.locator('[data-control-lookup="pending"]').waitFor()
  const lost=writes[3]
  assert.equal((await read()).records.some(r=>r.requestId===lost.requestId),false)
  await page.clock.setFixedTime(new Date(Date.now()+21000))
  const expired=dialog.locator('[data-control-lookup="expired"]')
  await expired.waitFor()
  assert.ok((await expired.innerText()).includes(lost.requestId))
  assert.equal(await button('核对操作').count(),0)
  const atDeadline=reads
  await page.waitForTimeout(1350)
  assert.equal(reads,atDeadline)
  await close()
  await trigger(bar).click()
  await expired.waitFor()
  await check('unknown')
  snapshot=await read()
  snapshot.records=[{...ackTimeout,...lost}]
  await button('刷新').click()
  await field.getByText('网关应答超时',{exact:true}).waitFor()
  assert.equal(await expired.count(),0)
  assert.equal(writes.length,4)
  assert.deepEqual(errors,[])
  console.log('Passed isolated switch control: real gateway open and close readbacks, stable camera, controls, guards and phone layout.')
} catch(error) {
  console.error((await page?.locator('main').last().innerText({timeout:1200}).catch(()=>''))?.slice(-700),errors)
  console.error(await page?.locator('.sim-switch-dialog').allInnerTexts())
  throw error
} finally {
  await browser?.close()
  worker.stdin.end()
  await exit
}
