// Pass an isolated Vite output directory. Only the temporary test server is contacted.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const build = process.argv[2]
assert.ok(build, 'Pass a local Vite build directory')
const worker = spawn('python', ['-B','-u','-c',`
from pathlib import Path
from threading import Thread
from tempfile import TemporaryDirectory
from server import HuinengServer
import sys
with TemporaryDirectory() as root, HuinengServer(0, Path(root)/'test.db',dist=Path(sys.argv[1])) as app:
    Thread(target=app.serve_forever, args=(0.05,),daemon=True).start()
    print(app.server_port)
    sys.stdin.readline()
    app.shutdown()
`,build],{stdio:['pipe','pipe','inherit'],windowsHide:true})
const exit = once(worker,'exit')
const errors = []
let browser
try {
  const [ready] = await Promise.race([once(worker.stdout,'data'),exit])
  assert.match(String(ready).trim(),/^\d+$/)
  const origin = 'http://127.0.0.1:' + String(ready).trim()
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ?
    {executablePath:process.env.HUINENG_TEST_BROWSER} : {channel:'msedge'})
  const now = Date.now()
  const point = (id,device,name,value,quality,extra) => ({ id,device,name,value,unit:'kW',quality,time:now,...extra })
  const frame = {timestamp:now,scenario:'normal',source:'ingest',
    delivery:{gatewayId:'review-gateway',mode:'ingest',connected:true,sentAt:now,intervalMs:2000,freshMs:8000,staleMs:120000,frames:3},
    points:[
      point('in1.p','1号进线','有功功率',0,'good'),
      point('in1.ia','1号进线','A 相电流',null,'stale',{unit:'A',staleReason:'sampleExpired',lastValid:{time:now-120000,value:0}}),
      point('in1.ib','1号进线','B 相电流',null,'stale',{unit:'A',staleReason:'neverReported'}),
      point('out1.p','动力回路','有功功率',null,'stale',{staleReason:'deviceOffline',lastValid:{time:now-90000000,value:17.6}}),
      point('out2.p','照明回路','有功功率',13,'alarm'),
      point('out3.p','空调回路','有功功率',null,'stale'),
    ]}
  const page = await browser.newPage({reducedMotion:'reduce',timezoneId:'America/New_York'})
  page.setDefaultTimeout(6500)
  page.on('pageerror',error=>errors.push(error.message))
  let failed = false
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort()
    if (url.pathname === '/api/telemetry') return route.fulfill(failed ? {status:503,json:{}} : {json:frame})
    if (url.pathname === '/api/point-window') return route.fulfill({json:{end:now,points:{}}})
    if (url.pathname === '/api/alarms') return route.fulfill({json:{events:[]}})
    if (url.pathname === '/api/history') return route.fulfill({json:{samples:[],source:'ingest',point:'in1.p',unit:'kW'}})
    return route.continue()
  })
  const go = async (path,selector) => {
    await page.goto(origin+'/#/'+path)
    await page.locator(selector).first().waitFor()
  }
  const check = async (name,width,containers) => {
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    const overflow = await page.locator('html, main, '+containers).evaluateAll(nodes =>
      nodes.filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2)
        .map(el=>[el.className,el.scrollWidth-el.clientWidth]))
    if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,name+'-'+width+'.png')})
    assert.deepEqual(overflow,[],name+' at '+width+': '+JSON.stringify(overflow))
  }
  const points = page.locator('[data-runtime-point]')
  const devices = page.locator('.device-table [data-device]')
  const detail = page.locator('[data-device-point]')
  const beijing = ms => new Date(ms + 8*3600000).toISOString().slice(11,19)
  for (const width of [1366,768,390,320]) {
    await page.setViewportSize({width,height:870})
    await go('points','[data-runtime-point]')
    if (width===390) await page.evaluate(()=>window.huinengAppearance.write({mode:'light',shape:'glass-v3'}))
    assert.equal(await page.locator('[data-runtime-point="in1.p"] .measure-value').innerText(),'0 kW')
    const expired = page.locator('[data-runtime-point="in1.ia"]')
    assert.equal(await expired.locator('.measure-value').innerText(),'—')
    assert.match(await expired.innerText(),/上次 0 A/)
    assert.match(await expired.innerText(),/读数过期/)
    assert.equal(await page.locator('[data-runtime-point="out3.p"] .point-time').innerText(),'—')
    await check('points',width,'.points-main,.point-table-wrap')
    if (width===1366) assert.equal(await page.locator('.probe-state time').innerText(), beijing(now))
    await expired.locator('.pick-point').click()
    const probe = page.locator('.probe-state')
    await probe.getByText('读数过期',{exact:true}).waitFor()
    assert.match(await probe.innerText(),/上次 0 A/)
    assert.ok((await probe.innerText()).includes(beijing(now-120000)))
    await check('probe',width,'.probe,.probe-body')
    if (width<=1260) {
      assert.match(await page.locator('dialog[open]').evaluate(el=>getComputedStyle(el).backgroundColor),/^rgb\(/)
      await page.keyboard.press('Escape')
    }
    await page.locator('.quality-options button.stale').click()
    await chooseField(page,'失效原因筛选','sampleExpired')
    assert.equal(await points.count(),1)
    assert.equal(await points.first().getAttribute('data-runtime-point'),'in1.ia')
    await check('expired',width,'.points-main,.point-table-wrap')
    if (width===1366) {
      const [csv] = await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'导出 CSV',exact:true}).click()])
      const data = (await readFile(await csv.path(),'utf8')).replaceAll('"','').trim().split(/\r?\n/)
      assert.equal(data.length,2)
      assert.match(data[1],/in1.ia,A,,,失效,.*设备上报,review-gateway,读数过期,.*,0$/)
    }
    await go('devices','.device-table tbody tr')
    for (const [code,text] of [['in1','部分失效'],['out1','停报'],['out2','在线'],['out3','未知']])
      assert.equal(await page.locator('[data-device="'+code+'"] .device-status').innerText(),text)
    await check('devices',width,'.device-list,.device-table-scroll')
    for (const key of ['partial','offline','online','unknown']) {
      await chooseField(page,'设备状态筛选',key)
      assert.equal(await devices.count(),1)
      assert.equal(await devices.locator('.device-status.'+key).count(),1)
    }
    await go('device?device=in1','[data-device-point]')
    assert.match(await page.locator('.detail-communication').innerText(),/部分失效.*设备上报.*review-gateway.*8 秒.*1 \/ 3/s)
    assert.match(await page.locator('[data-device-point="in1.ia"]').innerText(),/上次 0 A/)
    await page.locator('.detail-table').scrollIntoViewIfNeeded()
    await page.getByText('近 5 分钟统计截至 ' + beijing(now)).waitFor()
    await check('detail',width,'.detail-content,.detail-table')
    await chooseField(page,'实时测点分类','reason-neverReported')
    assert.equal(await detail.count(),1)
    assert.equal(await detail.first().getAttribute('data-device-point'),'in1.ib')
  }
  frame.points.push(point('out4.p','空调回路','有功功率',16,'good'))
  await go('devices?q=out4','[data-device="out4"]')
  await devices.locator('.device-identity a').click()
  await page.locator('[data-device-point="out4.p"]').waitFor()
  assert.equal(await detail.count(),1)
  assert.equal(await page.locator('.detail-state').innerText(),'在线')
  frame.points.pop()
  frame.delivery.connected = false
  await go('devices?status=disconnected','.device-table .disconnected')
  assert.equal(await devices.count(),4)
  assert.doesNotMatch(await devices.first().locator('.device-values').innerText(),/0 kW/)
  await go('points?quality=stale','[data-runtime-point="in1.p"] .point-quality .stale')
  assert.equal(await points.count(),6)
  assert.match(await points.first().innerText(),/网关断联/)
  failed = true
  await page.locator('[data-runtime-point="in1.p"] .point-quality').getByText('请求失败').waitFor()
  assert.deepEqual(errors,[])
  console.log('Reading filters, source, previous values, CSV and device states OK')
} finally {
  await browser?.close()
  worker.stdin.end()
  await exit
}
