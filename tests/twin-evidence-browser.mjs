// Isolated signed ingest frames, no project data, sampler or deployed services.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'

const root = resolve('.qa/projects')
await mkdir(root, {recursive:true})
const dir = await mkdtemp(join(root,'twin-readings-'))
const build = resolve(process.env.TWIN_BUILD || 'projects/enterprise-demo/build')
const source = `
import json, sys
from pathlib import Path
from secrets import token_hex
from socketserver import BaseServer
from threading import Thread
from unittest.mock import patch
from gateway.client import signed_post
from server import Handler, HuinengServer
base, build, clock = json.loads(sys.stdin.readline())
secret = token_hex(24)
Handler.log_request = lambda *args: None
for module in ('gateway_receiver','received_samples','server'):
    patch(module + '.now_ms', new=lambda: clock).start()
with HuinengServer(0,Path(base)/'site.db',instance_id='qa-site',dist=Path(build),
        gateway=dict(id='qa-edge',mode='ingest',port=1,push=True,intervalMs=2000,secret=secret)) as site:
    worker = Thread(target=BaseServer.serve_forever,args=(site,.02))
    worker.start()
    try:
        for line in sys.stdin:
            clock, points = json.loads(line)
            if points is not None:
                frame = dict(customerId='qa-site',gatewayId='qa-edge',mode='ingest',scenario=None,
                    sentAt=clock,samples={'in1.'+code:[clock,value] for code,value in points.items()})
                reply = signed_post(site.server_port,'/internal/telemetry',secret.encode(),frame)
                assert reply['ok'] and reply['sentAt'] == clock
            print(site.server_port, flush=True)
    finally:
        BaseServer.shutdown(site)
        worker.join()
`
const browser = await chromium.launch({channel:'msedge'})
const proc = spawn('python',['-B','-X','utf8','-u','-c',source],{stdio:['pipe','pipe','inherit'],windowsHide:true})
const exited = once(proc,'exit')
const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]()
const errors = []
try {
  console.log('Isolated twin readings',dir)
  const t = Math.floor(Date.now()/1000)*1000
  const recordedAt = new Date(t+8*3600000).toISOString().slice(5,19).replace('T',' ')
  proc.stdin.write(JSON.stringify([dir,build,t])+'\n')
  const page = await browser.newPage({viewport:{width:1600,height:980},timezoneId:'Asia/Shanghai',reducedMotion:'reduce'})
  page.on('pageerror',e=>errors.push(String(e)))
  page.setDefaultTimeout(14000)
  const capture = async name => {
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),name)
    await page.screenshot({path:join(dir,name+'.png'),animations:'disabled'})
  }
  async function advance(offset, points) {
    await page.clock.setFixedTime(new Date(t+offset))
    proc.stdin.write(JSON.stringify([t+offset,points])+'\n')
    const line = await lines.next()
    assert.ok(!line.done && Number(line.value)>0)
    return 'http://127.0.0.1:'+line.value
  }
  const url = await advance(0,{s:0,p:0,i:0,u:0})
  await page.goto(url+'/#/twin?device=in1&point=in1.s')
  await page.locator('.tv-switch[data-closed="0"]').waitFor()
  assert.equal(await page.locator('.primary-reading strong').innerText(),'分闸')
  const normal = page.locator('.meter-loupe')
  await page.locator('.tv-instrument').click()
  await normal.locator('[data-bit="0"]').waitFor()
  const power = normal.locator('[data-reading="in1.p"]')
  assert.equal(await power.locator('b').innerText(),'0 kW')
  assert.equal(await normal.locator('.meter-issue').count(),0)
  await capture('zero')

  await advance(30000,{i:0})
  await power.locator('.meter-issue').filter({hasText:'读数过期'}).waitFor()
  assert.equal(await normal.locator('[data-bit]').count(),0)
  assert.equal(await page.locator('.tv-switch').count(),0)
  assert.equal(await power.locator('b').innerText(),'—')
  assert.match(await normal.innerText(),/in1.s · 读数过期 · 最后有效/)
  assert.ok((await normal.innerText()).includes('in1.s · 读数过期 · 最后有效 '+recordedAt))
  assert.equal(await page.locator('.twin-strip [data-equipment="in1"]').getAttribute('data-health'),'partial')
  assert.equal(await normal.locator('[data-reading="in1.i"] b').innerText(),'0 A')
  assert.equal(await page.locator('.primary-reading strong').innerText(),'—')
  assert.match(await page.locator('.primary-reading .sample-issue').innerText(),/in1.s · 设备上报 · 读数过期 · 最后有效/)
  await capture('expired')
  await page.keyboard.press('Escape')
  const pin = page.locator('[data-metric="in1.s"]').first()
  await pin.waitFor()
  assert.match(await pin.getAttribute('title'),/读数过期 · 最后有效/)
  assert.equal(await pin.locator('b').innerText(),'—')
  await page.goto(url+'/#/model-library?model=in1')
  await page.locator('[data-model-status="部分失效"]').waitFor()
  const bound = page.locator('[data-model-point="in1.p"]')
  assert.equal(await bound.locator('strong').innerText(),'—')
  assert.match(await bound.innerText(),/读数过期 · 最后有效/)
  await page.locator('.mp-inspect').click()
  await power.locator('.meter-issue').waitFor()
  await capture('model')

  await advance(39000,null)
  await page.locator('[data-model-status="网关断联"]').waitFor()
  await normal.getByText('无有效读数').waitFor()
  assert.match(await normal.innerText(),/in1.s · 网关断联 · 最后有效/)
  assert.equal(await normal.locator('[data-status="good"]').count(),0)
  // Our clock jumps ahead while visual notification timers are still running.
  for (const close of await page.locator('[data-notice-close]').all()) await close.click()
  await page.setViewportSize({width:390,height:844})
  await normal.scrollIntoViewIfNeeded()
  assert.ok(await normal.evaluate(panel=>panel.scrollWidth <= panel.clientWidth+1))
  await capture('mobile')
  await advance(40000,{s:1,p:0,u:0,i:0})
  await normal.locator('[data-bit="1"]').waitFor()
  assert.equal(await power.locator('b').innerText(),'0 kW')
  assert.equal(await normal.locator('.meter-issue').count(),0)
  await page.route('**/api/telemetry', route=>route.fulfill({status:503,json:{error:'offline'}}))
  await power.locator('.meter-issue').filter({hasText:'请求失败'}).waitFor()
  assert.equal(await normal.locator('[data-bit]').count(),0)
  assert.equal(await power.locator('b').innerText(),'—')
  assert.match(await normal.innerText(),/in1.s · 请求失败 · 最后有效/)
  await page.unroute('**/api/telemetry')
  await normal.locator('[data-bit="1"]').waitFor()
  assert.equal(await normal.locator('.meter-issue').count(),0)
  assert.deepEqual(errors,[])
  console.log('Twin and model reader: zero, contact state, expiry, disconnection, failed request and recovery passed')
} finally {
  proc.stdin.end()
  await browser.close()
  await exited
}
