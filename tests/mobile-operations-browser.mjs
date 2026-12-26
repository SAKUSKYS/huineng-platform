// Pass the isolated customer Vite build as argv[2]. No live project or gateway is contacted.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chooseField } from './select-fields.mjs'

const build = process.argv[2]
assert.ok(build, 'Pass a local Vite build directory')
const worker = spawn('python', ['-B','-u','-c',`
from pathlib import Path
from threading import Thread
from tempfile import TemporaryDirectory
from server import HuinengServer
import sys
with TemporaryDirectory() as root, HuinengServer(0, Path(root)/'test.db',dist=Path(sys.argv[1]),
    gateway=dict(id="test", mode="simulation", push=True, port=1, secret='x'*40)) as app:
    Thread(target=app.serve_forever, args=(0.05,),daemon=True).start()
    print(app.server_port)
    sys.stdin.readline()
    app.shutdown()
`,build],{stdio:['pipe','pipe','inherit'],windowsHide:true})
const exit = once(worker,'exit')
const now = Date.now()
const long = 'API_POINT_GATEWAY_012345678901234567890123456789012345678901234567890'
const event = {id:long,device:'1号柜',pointId:long,message:'<b>电压</b>'+long,level:3,start:now-80000000,end:null,acknowledgedAt:null,records:[]}
const order = {id:long,device:long,title:'柜门检查记录',assignee:'李工',createdAt:now-3600000,updatedAt:now,completedAt:null,status:'pending',priority:'urgent',alarmId:long,records:[]}
const edge = {gatewayId:long,mode:'ingest',connected:true,canSimulate:false,serverTime:now,outbox:null,
  backfill:{frames:6,ranges:[{start:now-22000,end:now-20000,receivedAt:now,count:2},
    {start:now-190000,end:now-180000,receivedAt:now-10000,count:4}]}}
const errors = []
let browser
try {
  const [ready] = await Promise.race([once(worker.stdout,'data'),exit])
  assert.match(String(ready).trim(),/^\d+$/)
  const origin = 'http://127.0.0.1:'+String(ready).trim()
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ?
    {executablePath:process.env.HUINENG_TEST_BROWSER} : {channel:'msedge'})
  for (const width of [320,390,430,1366]) {
    const page = await browser.newPage({viewport:{width,height:800},reducedMotion:'reduce',hasTouch:width<700})
    page.on('pageerror',error=>errors.push(error.message))
    page.setDefaultTimeout(6000)
    await page.addInitScript(mode=>localStorage.setItem('huineng.appearance.v1',JSON.stringify({mode,shape:'flat',accent:'blue'})),width===390?'light':'dark')
    await page.route('**/*', async route=>{
      const url = new URL(route.request().url())
      if (url.origin!==origin || route.request().method()!=='GET') return route.abort()
      if (url.pathname==='/api/alarms') return route.fulfill({json:{source:'simulation',events:[event,{...event,id:'2',message:'进线有功高于上限',pointId:'in1.p'}]}})
      if (url.pathname==='/api/alarm') return route.fulfill({json:event})
      if (url.pathname==='/api/workorders') return route.fulfill({json:url.searchParams.has('id') ? order : {orders:[order],devices:[]}})
      if (url.pathname==='/api/edge-collection') return route.fulfill({json:edge})
      if (url.pathname==='/api/health') return route.fulfill({json:{ok:true,detail:long}})
      return route.continue()
    })
    const go = async (path,selector) => {
      await page.goto(origin+'/#/'+path)
      await page.locator(selector).first().waitFor()
      const notice = page.locator('button[data-notice-close]').first()
      if (await notice.isVisible()) await notice.click()
    }
    const main = page.locator('main')
    const button = name=>main.getByRole('button',{name,exact:true})
    const search = (name,value)=>main.getByRole('searchbox',{name,exact:true}).fill(value)
    const check = async (name,selector) => {
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      const overflow = await page.locator('html, main, '+selector).evaluateAll(nodes =>
        nodes.filter(node=>node.clientWidth>0 && node.scrollWidth>node.clientWidth+1)
          .map(node=>[node.className,node.clientWidth,node.scrollWidth]))
      assert.deepEqual(overflow,[],name+' at '+width+': '+JSON.stringify(overflow))
      if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,name+'-'+width+'.png')})
    }
    await go('alarms','.alarm-table')
    const alarm = main.locator('[data-alarm-id]').first()
    const height = (await alarm.boundingBox()).height
    await search('搜索告警','１号柜  ｇＡｔＥＷａｙ 电压')
    await alarm.locator('mark').first().waitFor()
    assert.equal(await main.locator('[data-alarm-id]').count(),1)
    assert.ok((await alarm.locator('mark').allTextContents()).includes('GATEWAY'))
    assert.equal(await alarm.locator('a.detail-link').textContent(),event.message)
    assert.equal(await alarm.locator('a.detail-link b').count(),0)
    assert.equal((await alarm.boundingBox()).height,height)
    await check('alarms','.alarm-table-scroll,.alarm-filters')
    const download = page.waitForEvent('download')
    await button('导出 CSV').click()
    const csv = await readFile(await (await download).path(),'utf8')
    assert.ok(csv.includes(event.message) && !csv.includes('进线有功') && !csv.includes('<mark'))
    await button('处置详情').click()
    await page.getByRole('dialog').locator('h3').first().waitFor()
    await check('disposition','dialog,.ops-dialog-head,.ops-dialog-body')
    await button('关闭详情').click()
    await page.getByRole('dialog').waitFor({state:'detached'})
    await button('清除筛选').click()
    assert.equal(await main.locator('mark').count(),0)
    await go('workorders','.work-table')
    await search('搜索工单','李工 gateway')
    await main.locator('.work-table mark').first().waitFor()
    await check('orders','.work-table-scroll,.work-filters')
    await main.locator('.work-link').first().click()
    await page.getByRole('dialog').locator('h3').first().waitFor()
    await check('order-detail','dialog,.ops-dialog-head,.ops-dialog-body')
    await button('关闭详情').click()
    await page.getByRole('dialog').waitFor({state:'detached'})
    await go('devices','.device-identity')
    const id = main.locator('.device-identity').first()
    const code = await id.evaluate(node=>node.closest('tr').dataset.device)
    await search('搜索设备',code)
    await id.locator('mark').first().waitFor()
    assert.ok((await id.locator('div').boundingBox()).width>115)
    await check('devices','.device-table-scroll,.device-identity')
    await go('settings?tab=runtime','#runtime-detail')
    await button('逐次记录').click()
    await main.locator('.observations table').waitFor()
    await check('runtime','.runtime,.observations .scroll')
    await chooseField(main,'当前状态','issues')
    assert.equal(await main.locator('.check .name span:not([data-state=error],[data-state=warning])').count(),0)
    await go('settings?tab=station','.technical-table')
    await search('搜索档案',code)
    await main.locator('.technical-table mark').first().waitFor()
    await check('inventory','.inventory .scroll')
    await go('settings?tab=edge','.edge table')
    await button('延迟最长优先').click()
    await main.locator('.edge tbody tr:first-child').getByText('2 分 50 秒').waitFor()
    await check('edge','.edge,.edge table')
    await go('settings?tab=api','.ac-detail')
    await button('发送请求').click()
    await main.locator('.ac-output').getByText(/GATEWAY/).waitFor()
    await check('api',width<700?'.ac-detail,.ac-output':'.ac-detail')
    if (width===1366) {
      // Exercise the lazy-loaded pages as well as the shared search component.
      for (const [path,label,cell] of [
        ['device-groups','搜索设备','.dg-device'],
        ['device-topology','搜索拓扑节点','.topology-node span'],
        ['accounts','按姓名、账号、权限组或部门岗位搜索子账号','.customer-accounts-table tbody strong'],
        ['asset-management','搜索资产','.asset-register-table tbody strong'],
        ['sites','搜索项目或站点','.inventory-site-group h3 span'],
        ['product-models','搜索产品模型','.inventory-model-choice strong'],
        ['settings?tab=menu','搜索菜单','fieldset label span'],
        ['settings?tab=monitoring','查找关注测点','.point-choices .code'],
        ['settings?tab=checks','搜索检查结果','.check-table tbody tr td:nth-child(3)'],
      ]) {
        await go(path,cell)
        const first = main.locator(cell).first()
        const text = (await first.textContent()).trim()
        const term = text.split(/\s+/)[0].slice(0,3)
        assert.ok(term,path)
        await search(label,term)
        await first.locator('mark').first().waitFor()
        assert.equal(await first.textContent(),text,path)
        await search(label,'')
        assert.equal(await main.locator('mark').count(),0,path)
      }
      console.log('Directory, device, account and settings highlights passed')
    }
    assert.deepEqual(errors,[])
    await page.close()
    console.log(width+'px: search highlights, CSV, dialogs, devices, inventory, runtime, edge and API passed')
  }
} finally {
  await browser?.close()
  worker.stdin.end()
  await exit
}
