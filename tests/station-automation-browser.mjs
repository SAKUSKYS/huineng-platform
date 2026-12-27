// Run with a private Vite output directory. Both servers and databases are disposable.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { chooseField, selectField } from './select-fields.mjs'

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
        customer_port=app.server_port, interval_ms=500, secret=secret, outbox_path=root/'field.db'))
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
  page = await browser.newPage({reducedMotion:'reduce',timezoneId:'America/New_York', viewport:{width:1366,height:870}})
  page.setDefaultTimeout(9500)
  page.on('pageerror',error=>errors.push(error.message))
  const writes = []
  let mock, auth, profile, windowMock, windowRequests=0
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/' && profile) {
      const response = await route.fetch()
      const body = (await response.text()).replace(/(<script id="project-modules"[^>]*>)[^<]*/, '$1'+JSON.stringify(profile))
      return route.fulfill({response,body})
    }
    if (url.pathname === '/api/session' && auth) return route.fulfill({json:auth})
    if (url.pathname === '/api/point-window') {
      windowRequests++
      if (windowMock) return route.fulfill({json:windowMock})
    }
    if (url.pathname === '/api/station-rules') {
      if (request.headers()['x-role'] !== 'operator') errors.push('Missing operator role')
      if (request.method() === 'POST') writes.push(request.postDataJSON())
      if (mock) return route.fulfill(mock)
      return route.continue()
    }
    if (request.method() !== 'GET') return route.abort()
    return route.continue()
  })
  const check = async name => {
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    const overflow = await page.locator('html, main, .station-rules, .station-list, .station-detail, .station-event-list, .rule-trend, .ops-dialog, .station-rule-form').evaluateAll(nodes =>
      nodes.filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.scrollWidth-el.clientWidth]))
    if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,name+'.png')})
    assert.deepEqual(overflow,[],name+' overflow')
  }
  const button = (name, scope=page) => scope.getByRole('button',{name,exact:true})
  const dialog = page.getByRole('dialog')
  const tab = page.locator('.station-rules')
  const rows = tab.locator('[data-station-rule]')
  const detail = tab.locator('.station-detail')
  const events = tab.locator('.station-events')
  const chart = tab.getByRole('region',{name:'近 5 分钟测点走势'})
  const read = async () => {
    const response = await page.request.get(origin+'/api/station-rules',{headers:{'X-Role':'operator'}})
    assert.equal(response.status(),200)
    return response.json()
  }
  const refresh = () => button('刷新',tab).click()
  const save = () => button('保存规则',dialog).click()
  const fill = (field,value) => dialog.getByLabel(field,{exact:true}).fill(String(value))
  await page.goto(origin+'/#/automation')
  await button('新建规则').waitFor()
  await button('站端值守').click()
  const starters = tab.locator('[data-starter-point]')
  await starters.first().waitFor()
  assert.ok(page.url().endsWith('automation?tab=station'))
  const candidates = await starters.evaluateAll(nodes=>nodes.map(n=>n.dataset.starterPoint))
  assert.deepEqual(candidates.slice(0,3),['in1.p','in1.i','in1.u'])
  assert.equal(new Set(candidates).size,candidates.length)
  assert.ok(candidates.length>=4 && candidates.length<=6)
  assert.equal(await events.count(),0)
  assert.equal(windowRequests,0)
  await tab.locator('[data-starter-point="in1.i"]').getByText(/ A$/).waitFor()
  for (const width of [1366,390,320]) {
    await page.setViewportSize({width,height:870})
    await check('starters-'+width)
  }
  await button('按 in1.i 新建规则').click()
  await dialog.waitFor()
  assert.equal(await selectField(dialog,'值守测点').inputValue(),'in1.i')
  assert.equal(await dialog.getByLabel('触发阈值').inputValue(),'')
  assert.equal(await dialog.getByLabel('保存后启用').isChecked(),false)
  assert.equal(writes.length,0)
  await page.setViewportSize({width:1366,height:870})
  await chooseField(dialog,'值守测点','in1.p')
  await button('套用预设').click()
  assert.equal(await dialog.getByLabel('保存后启用').isChecked(),false)
  await fill('规则名称','进线功率下限')
  await chooseField(dialog,'触发方向','lt')
  await fill('触发阈值',0)
  await fill('恢复阈值',-1)
  await fill('连续保持（秒）',0)
  await save()
  await dialog.getByText(/恢复阈值不能低于/).waitFor()
  assert.equal(writes.length,0)
  await fill('恢复阈值',0)
  await save()
  await rows.first().getByText('已停用').waitFor()
  const first = (await read()).rules[0]
  assert.equal(first.name,'进线功率下限')
  assert.equal(first.recovery,0)
  assert.equal(first.operator,'lt')
  assert.equal(first.holdSeconds,0)
  await page.reload()
  await rows.first().getByText('进线功率下限').waitFor()
  await button('启用',detail).click()
  await button('停用',detail).waitFor()
  await button('停用',detail).click()
  await button('启用',detail).waitFor()
  assert.equal(await events.locator('[data-station-event="disabled"]').first().getByText('停用',{exact:true}).count(),1)

  // A second operator changes the same rule while the editor is open.
  await button('编辑',detail).click()
  await fill('规则名称','未提交草稿')
  const external = await page.request.post(origin+'/api/station-rules',{headers:{'X-Role':'operator',Origin:origin},
    data:{action:'save',rule:{...writes.at(-1).rule, version:(await read()).rules[0].version,name:'其他操作员已更新'}}})
  assert.equal(external.status(),200)
  await save()
  await dialog.getByText(/规则已变化/).waitFor()
  assert.ok(await button('保存规则',dialog).isDisabled())
  await button('关闭',dialog).click()
  await detail.getByText('其他操作员已更新').waitFor()
  await button('编辑',detail).click()
  await fill('规则名称','进线持续越限')
  await chooseField(dialog,'触发方向','gt')
  await chooseField(dialog,'告警级别','3')
  await fill('触发阈值',-1)
  await fill('恢复阈值',-2)
  await fill('连续保持（秒）',1)
  await dialog.getByLabel('保存后启用').check()
  await check('edit')
  await save()
  await detail.getByText('告警中').waitFor()
  assert.equal(await button('编辑',detail).count(),0)
  assert.equal(await button('删除',detail).count(),0)
  assert.match(await detail.getByRole('link',{name:'查看告警'}).getAttribute('href'),/^#\/alarms\?alarm=/)
  const active = await read()
  const trigger = active.events.find(event=>event.kind==='trigger')
  assert.equal(active.rules[0].state,'active')
  assert.ok(active.rules[0].sampleTime > 0)
  await events.locator('[data-station-event="trigger"]').waitFor()
  await chart.getByText(/\d+ 个样本/).waitFor()
  await chart.getByText('触发 > -1 kW',{exact:true}).waitFor()
  await chart.getByText('恢复 ≤ -2 kW',{exact:true}).waitFor()
  await check('active')
  const verifyAlarm = async (link,closed) => {
    await link.click()
    const original = dialog.locator('[data-station-rule]')
    await original.getByText('V'+trigger.version,{exact:true}).waitFor()
    assert.ok((await original.innerText()).includes(trigger.ruleName))
    const observed = await original.getByText('触发读数',{exact:true}).locator('xpath=following-sibling::dd[1]').innerText()
    assert.equal(Number.parseFloat(observed),trigger.value)
    assert.equal(new URLSearchParams(page.url().split('?')[1]).get('alarm'),trigger.alarmId)
    if (closed) {
      await dialog.getByText(/^人工结束/).first().waitFor()
      await original.getByText('现场检修',{exact:true}).waitFor()
      assert.equal(await original.getByText('恢复读数',{exact:true}).count(),0)
    } else {
      await dialog.getByText('未恢复',{exact:true}).first().waitFor()
    }
    await check(closed ? 'closed-alarm' : 'opened-alarm')
    await page.goBack()
    await tab.waitFor()
  }
  await verifyAlarm(detail.getByRole('link',{name:'查看告警'}),false)
  await button('强制停用',detail).click()
  await dialog.getByText(/人工结束当前告警/).waitFor()
  await fill('停用原因','   ')
  await button('确认强制停用',dialog).click()
  await dialog.getByText(/请填写强制停用原因/).waitFor()
  await fill('停用原因','现场检修')
  await button('确认强制停用',dialog).click()
  await events.getByText('现场检修').waitFor()
  await events.getByText('人工结束',{exact:true}).waitFor()
  assert.equal(writes.at(-1).action,'disable')
  const stopped = (await read()).rules[0]
  assert.equal(stopped.state,'disabled')
  assert.ok(stopped.version > trigger.version)
  await verifyAlarm(events.getByRole('link',{name:'人工结束'}),true)
  await button('删除',detail).click()
  await button('确认删除',dialog).click()
  await events.locator('[data-station-event="deleted"]').waitFor()
  await starters.first().waitFor()
  assert.equal((await read()).rules.length,0)
  assert.equal(writes.length,7)
  const formula = await page.request.post(origin+'/api/calculated-points',{headers:{'X-Role':'editor', Origin:origin},
    data:{action:'save',id:null,version:0,name:'进线功率折算',formula:'[in1.p]*2'}})
  assert.equal(formula.status(),200)
  const virtualKey = (await formula.json()).items[0].id+'@1'
  await button('刷新',tab).click()
  await tab.locator('.station-toolbar button:enabled').first().waitFor()
  await button('按 in1.p 新建规则').click()
  await fill('规则名称','进线电流或功率异常')
  await fill('触发阈值',100000)
  await fill('恢复阈值',99999)
  await button('添加条件',dialog).click()
  await button('任一满足',dialog).click()
  await chooseField(dialog,'条件 2 测点',virtualKey)
  await dialog.locator('.flow').getByText('虚拟 · 进线功率折算').waitFor()
  await button('上移条件 2',dialog).click()
  await dialog.getByText(/主测点需选用设备测点/).waitFor()
  await chooseField(dialog,'条件 2 测点','in1.p')
  await fill('条件 2 触发值',-1)
  await fill('条件 2 恢复值',-2)
  await save()
  await dialog.getByText(/测点不能重复/).waitFor()
  assert.equal(writes.length,7)
  await chooseField(dialog,'条件 2 测点','in1.i')
  const flow = dialog.getByRole('region',{name:'规则流程'})
  await button('切换组合逻辑',flow).click()
  assert.equal(await button('全部满足',dialog).getAttribute('aria-pressed'),'true')
  await button('切换组合逻辑',flow).click()
  await button('上移条件 2',flow).click()
  assert.equal(await selectField(dialog,'值守测点').inputValue(),'in1.i')
  assert.equal(await dialog.getByLabel('触发阈值',{exact:true}).inputValue(),'-1')
  await flow.locator('.node').first().dragTo(flow.locator('.node').last())
  assert.equal(await selectField(dialog,'值守测点').inputValue(),'in1.p')
  await button('编辑条件 2',flow).click()
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'条件 2 触发值')
  assert.equal(writes.length,7)
  await button('添加条件',dialog).click()
  await button('添加条件',dialog).click()
  assert.ok(await button('添加条件',dialog).isDisabled())
  await button('移除条件 4',dialog).click()
  await button('移除条件 3',dialog).click()
  for (const width of [1366,390,320]) {
    await page.setViewportSize({width,height:870})
    await check('group-editor-'+width)
  }
  await save()
  await detail.getByText('2 项 · 任一满足').waitFor()
  await page.reload()
  await button('编辑',detail).click()
  assert.equal(await selectField(dialog,'条件 2 测点').inputValue(),'in1.i')
  assert.equal(await button('任一满足',dialog).getAttribute('aria-pressed'),'true')
  await dialog.getByLabel('保存后启用').check()
  await save()
  await detail.getByText('告警中').waitFor()
  const combination = (await read()).events.find(e=>e.ruleName==='进线电流或功率异常' && e.kind==='trigger')
  assert.equal(combination.conditions[0].pointId,'in1.i')
  assert.ok(combination.readings['in1.i'][1] > -1)
  await detail.getByRole('link',{name:'查看告警'}).click()
  const proof = dialog.getByRole('region',{name:'组合条件'})
  await proof.getByText('2 项 · 任一满足').waitFor()
  assert.equal(await proof.locator('.station-clause').count(),2)
  assert.equal(await proof.locator('.crossed').count(),1)
  await check('group-trigger')
  await page.goBack()
  for (const width of [320,390,1366]) {
    await page.setViewportSize({width,height:870})
    await detail.getByText('告警中').waitFor()
    await check('group-details-'+width)
  }
  await button('强制停用',detail).click()
  await fill('停用原因','运行方式调整')
  await button('确认强制停用',dialog).click()
  await button('编辑',detail).click()
  await button('移除条件 2',dialog).click()
  await save()
  await button('删除',detail).click()
  assert.equal((await read()).rules[0].conditions,undefined)
  await button('确认删除',dialog).click()
  await starters.first().waitFor()
  // Releasing a formula lock and deleting the formula cannot rename or hide
  // past evidence. Exercise the actual event list and alarm dialog together.
  const writeRule = async data => {
    const response = await page.request.post(origin+'/api/station-rules',
      {headers:{'X-Role':'operator',Origin:origin},data})
    assert.equal(response.status(),200)
    return response.json()
  }
  const historical = (await writeRule({action:'save',rule:{name:'折算超限',id:null,version:0,
    enabled:true,pointId:'in1.p',operator:'gt',threshold:100000,recovery:99999,holdSeconds:0,level:2,
    logic:'any',conditions:[{pointId:virtualKey,operator:'gt',threshold:-1,recovery:-2}]}})).rules[0]
  await refresh()
  await detail.getByText('告警中').waitFor()
  await writeRule({action:'disable',id:historical.id,version:1,reason:'核对历史记录'})
  await writeRule({action:'delete',id:historical.id,version:2})
  const remove = await page.request.post(origin+'/api/calculated-points',{headers:{'X-Role':'editor',Origin:origin},
    data:{action:'delete',id:virtualKey.split('@')[0],version:1}})
  assert.equal(remove.status(),200)
  await page.reload()
  const archived = events.locator('[data-station-event="trigger"]').filter({hasText:'折算超限'})
  await archived.getByText(/进线功率折算 · V1 · .* kW/).waitFor()
  await archived.getByRole('link').click()
  await proof.getByText('虚拟 · 进线功率折算').waitFor()
  await proof.locator('.crossed').filter({hasText:/kW/}).waitFor()
  await check('archived-virtual')
  await page.goBack()
  await button('执行记录').click()
  await page.getByText('本机执行记录').waitFor()
  await button('规则').click()
  await page.getByText('暂无联动规则').waitFor()

  // Only the remaining display cases use fixtures. The rule CRUD above reaches both live disposable services.
  const current = active.rules[0]
  const dispatch = {status:'unconnected',reason:'providerUnavailable',accounts:2,assigned:3,
    channels:{email:2,sms:0,wecom:1,dingtalk:0},revision:4,processedAt:trigger.time}
  const fixture = {canManage:true,rules:[{...current,value:null,sampleTime:null},
    {...current,id:'pending',name:'另一条规则',state:'pending',alarmId:null,value:0},
    {...current,id:'waiting',name:'等待下一帧',pointId:'in1.s',state:'waiting',alarmId:null,value:null,sampleTime:null,since:null}],
    events:[{...trigger,dispatch},{...trigger,id:'other',kind:'recovery',ruleId:'pending',ruleName:'另一条规则',value:0,
      dispatch:{...dispatch,status:'skipped',reason:'noSubscription',assigned:0,accounts:0}}]}
  mock={json:fixture}
  const blanks=Array(25).fill(null)
  windowMock={end:trigger.time,start:trigger.time-300000,stepMs:10000,points:{
    'in1.p':{min:-3,max:7,count:47,bins:[-3,0,null,7,2,...blanks]},
    'in1.s':{min:0,max:1,count:39,changes:2,bins:[0,1,null,1,0,...blanks]},
  }}
  await page.goto(origin+'/#/automation?tab=station')
  await detail.getByText(/告警未恢复/).waitFor()
  await events.getByText(/2 个账号 · 3 次分配 · 供应商未接通/).waitFor()
  await events.getByText(/邮件 2 · 企业微信 1/).waitFor()
  await events.getByText(/无本站账号订阅/).waitFor()
  await chart.getByText('47 个样本',{exact:true}).waitFor()
  assert.equal(await chart.locator('.trend-samples').count(),2)
  assert.match(await chart.innerText(),/最小 -3 · 最大 7 kW/)
  assert.doesNotMatch(await tab.innerText(),/已发送|已送达/)
  for (const width of [1366,768,390,320]) {
    await page.setViewportSize({width,height:870})
    if (width===390) await page.evaluate(()=>window.huinengAppearance.write({mode:'light',shape:'glass-v3'}))
    await check('events-'+width)
    if (width<=390) {
      await button('新建站端规则').click()
      await dialog.waitFor()
      await check('create-'+width)
      await button('取消',dialog).click()
    }
  }
  await rows.nth(1).click()
  await detail.getByText('保持中').waitFor()
  await rows.nth(2).click()
  await chart.getByText('变位 2 次',{exact:true}).waitFor()
  assert.match(await chart.locator('.trend-samples').first().getAttribute('d'),/H.+V/)
  await rows.nth(1).click()
  assert.ok(page.url().endsWith('tab=station&rule=pending'))
  await page.reload()
  await detail.getByText('保持中').waitFor()
  await detail.getByText('0 kW',{exact:true}).waitFor()
  await events.getByLabel('仅当前规则').check()
  assert.equal(await events.locator('[data-station-event]').count(),1)
  await page.goto(origin+'/#/automation?tab=station&rule=deleted')
  await tab.getByText(/该规则已删除/).waitFor()
  assert.equal(await detail.count(),0)
  await rows.first().click()
  await detail.getByText('告警中').waitFor()
  fixture.canManage=false
  await refresh()
  await button('新建站端规则').waitFor({state:'detached'})
  assert.equal(await detail.getByRole('button').count(),0)
  // Existing alarm-handling permission must not grant unattended configuration.
  fixture.canManage=true
  auth={mode:'authenticated',canSetup:false,user:{id:'qa',name:'巡检员',username:'qa',
    administrator:false,mustChangePassword:false,permissions:['alarms.view','alarms.manage']}}
  const beforeReadOnly=windowRequests
  await page.reload()
  await detail.getByText('告警中').waitFor()
  assert.equal(await button('新建站端规则').count(),0)
  assert.equal(await detail.getByRole('button').count(),0)
  assert.equal(windowRequests,beforeReadOnly)
  assert.equal(await chart.count(),0)
  mock={json:{...fixture,rules:[],events:[]}}
  await refresh()
  await tab.getByText('暂无站端规则',{exact:true}).waitFor()
  assert.equal(await starters.count(),0)
  mock={json:fixture}
  auth.user.permissions.push('alarms.configure')
  await page.reload()
  await button('新建站端规则').waitFor()
  await button('强制停用',detail).waitFor()
  mock={status:404,json:{error:'unsupported'}}
  await refresh()
  await tab.getByText(/本站暂未提供/).waitFor()
  assert.equal(await rows.count(),0)
  auth=undefined
  mock=undefined
  // The single-inverter edition supports station automation. The two-channel demo does not.
  for (const [project,ids] of [
    ['power-room',['in1.p','in1.i','in1.u']],
    ['solar-station',['pv1.p','pv1.panel','pv1.irr']],
    ['storage-station',['ess1.soc','ess1.p','ess1.tmax']],
  ]) {
    const path = project === 'solar-station' ? 'tests/fixtures/solar-single.json' : 'projects/'+project+'/project.json'
    const {home,modules,profile:kind}=JSON.parse(await readFile(path,'utf8'))
    profile={home,modules,profile:kind}
    await page.goto(origin+'/#/automation?tab=station')
    await page.reload()
    await starters.first().waitFor()
    const available=await starters.evaluateAll(nodes=>nodes.map(n=>n.dataset.starterPoint))
    assert.deepEqual(available.slice(0,3),ids)
    assert.equal(available.length,6)
    await check('starters-'+project)
  }
  assert.deepEqual(errors,[])
  console.log('Station automation passed. Live push, 7 writes including a conflict, trigger, manual close, deletion, local isolation, dispatch and 4 widths.')
} catch (error) {
  console.error((await page?.locator('main').last().innerText({timeout:1200}).catch(()=>''))?.slice(-1000),errors)
  throw error
} finally {
  await browser?.close()
  worker.stdin.end()
  await exit
}
