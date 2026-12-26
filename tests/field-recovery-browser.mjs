// Real UI and HTTP traffic, two disposable processes, no changes to active projects.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { createServer } from 'node:net'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

const root = resolve('.qa/projects')
await mkdir(root, {recursive:true})
const dir = await mkdtemp(join(root, 'field-run-'))
const dist = resolve(process.env.FIELD_BUILD || 'projects/enterprise-demo/build')
const secret = randomBytes(32).toString('hex')
const source = `
import json,sys
from pathlib import Path
from gateway.server import GatewayServer
from server import HuinengServer,Handler
from threading import Thread
app, site, field, base, build, key = json.loads(sys.stdin.readline())
Handler.log_request = lambda *args: None
if app == 'site':
    service = HuinengServer(site, Path(base)/'site.db', instance_id='qa-site', dist=Path(build),
        gateway=dict(id='qa-edge',port=field,push=True,mode='simulation',intervalMs=400,secret=key))
else:
    service = GatewayServer(field, instance_id='qa-edge', customer_id='qa-site', customer_port=site,
        interval_ms=400, secret=key, outbox_path=Path(base)/'gateway'/'field.db')
with service:
    t=Thread(target=service.serve_forever,args=(.02,))
    t.start()
    print('ready', flush=True)
    try:
        sys.stdin.readline()
    finally:
        service.shutdown()
        t.join()
`
const sockets = [createServer(), createServer()]
await Promise.all(sockets.map(async s => { s.listen(0,'127.0.0.1'); await once(s,'listening') }))
const [site, field] = sockets.map(s => s.address().port)
await Promise.all(sockets.map(s=>new Promise(done=>s.close(done))))
const siteURL = 'http://127.0.0.1:' + site, fieldURL = 'http://127.0.0.1:' + field
const procs = new Map()
async function launch(name) {
  const proc = spawn('python',['-u','-B','-X','utf8','-c',source],{stdio:['pipe','pipe','inherit'],windowsHide:true})
  procs.set(name,proc)
  const reader = createInterface({input:proc.stdout})
  proc.stdin.write(JSON.stringify([name,site,field,dir,dist,secret])+'\n')
  const ready = await Promise.race([once(reader,'line'),once(proc,'exit')])
  assert.equal(ready[0],'ready',name + ' startup')
}
async function stop(name,crash=false){
  const proc=procs.get(name)
  if (!proc) return
  procs.delete(name)
  if (proc.exitCode!==null || proc.signalCode!==null) return
  const done=once(proc,'exit')
  if(crash)proc.kill('SIGKILL')
  else proc.stdin.end()
  await done
}
async function read(path, origin=siteURL) {
  const r=await fetch(origin+path,{headers:{'X-Role':'operator',Connection:'close'},signal:AbortSignal.timeout(6000)})
  assert.equal(r.status,200,path)
  return r.json()
}
const status=()=>read('/api/edge-collection')
const queue=async()=> (await read('/api/delivery',fieldURL)).outbox
async function wait(readValue,check,what){
  const end=Date.now()+24000
  while(Date.now()<end){
    const value=await readValue()
    if(check(value))return value
    await sleep(160)
  }
  throw new Error('Timeout waiting for '+what)
}
const browser=await chromium.launch({channel:'msedge'})
const errors=[]
const snap=async (page,name)=> {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name)
  await page.screenshot({path:join(dir,name+'.png')})
}
try {
  console.log('Disposable session',dir)
  await launch('site');await launch('field')
  await wait(status,s=>s.connected && s.canSimulate,'initial frame')
  const app=await browser.newPage({viewport:{width:1500,height:900},deviceScaleFactor:.8})
  const local=await browser.newPage({viewport:{width:1366,height:850},deviceScaleFactor:.8})
  for(const page of [app,local]){
    page.on('pageerror',e=>errors.push(String(e)))
    page.setDefaultTimeout(13000)
  }
  const button=name=>app.getByRole('button',{name,exact:true})
  await app.goto(siteURL+'/#/settings?tab=edge')
  await button('暂停上报').click()
  await button('恢复上报').waitFor()
  await local.goto(fieldURL)
  await local.getByText('上报已暂停',{exact:true}).first().waitFor()
  const paused=await wait(queue,q=>q.paused && q.pending>=4,'offline accumulation')
  // Abruptly lose the process while offline, then reuse its original SQLite file.
  await stop('field',true)
  assert.equal((await status()).outbox,null)
  await launch('field')
  const persisted=await wait(queue,q=>q.paused && q.pending>paused.pending,'restart')
  assert.equal(persisted.oldestAt,paused.oldestAt)
  const buffered=await wait(queue,q=>q.pending>=24,'multiple replay batches')
  assert.ok(!(await read('/api/telemetry')).delivery.connected)
  await snap(app,'offline')
  await snap(local,'field')
  await local.setViewportSize({width:360,height:800})
  await snap(local,'field-mobile')
  await button('恢复上报').click()
  const online=await wait(status,s=>s.connected && !s.outbox.pending && s.backfill.frames>=buffered.pending,'replay')
  assert.ok(online.backfill.ranges.length>=2)
  assert.equal(online.backfill.firstSampleAt,paused.oldestAt)
  const { pointReview: review, ranges } = online.backfill
  assert.ok(review && review.total>0, 'Missing reconciliation for actual replay')
  assert.equal(review.receivedAt,ranges[0].receivedAt)
  assert.equal(ranges.reduce((n,r)=>n+r.count,0),online.backfill.frames)
  for(const r of ranges){
    assert.equal(r.counts.total,196*r.count)
    assert.equal(r.counts.written,r.counts.total)
    assert.equal(r.counts.duplicate+r.counts.expired+r.counts.skipped,0)
  }
  assert.equal(review.total,review.written)
  assert.equal(review.duplicate+review.expired+review.skipped,0)
  assert.equal(review.details.length,20)
  assert.ok(review.truncated && review.details.every(d=>d.reason==='written' && d.time===d.sentAt))
  const history=await read('/api/history?point=in1.p&hours=1&recent=1')
  const marked=history.recent.filter(s=>s.backfilled)
  assert.equal(marked.length,online.backfill.frames)
  assert.equal(new Set(marked.map(s=>s.time)).size,marked.length)
  assert.ok(marked.every(s=>Number.isFinite(s.value)&&s.time<s.receivedAt))
  assert.ok(!history.recent.at(-1).backfilled)
  await app.getByRole('table',{name:'离线补传记录'}).locator('tbody tr').first().waitFor()
  const receipt = app.getByRole('article',{name:'最近签收批次'})
  await receipt.locator('dt').filter({hasText:'实写'}).waitFor()
  await app.waitForFunction(at => document.querySelector('.point-review tbody a')?.href.includes('at='+at), review.details[0].time)
  await receipt.locator('summary').click()
  const signedRows = app.getByRole('table',{name:'离线补传记录'}).locator('tbody tr')
  assert.equal(await signedRows.count(),ranges.length)
  for (let i=0;i<ranges.length;i++) {
    const writes = await signedRows.nth(i).locator('td[data-label="实写"]').innerText()
    assert.equal(writes,ranges[i].counts.written.toLocaleString('zh-CN'))
  }
  const details = receipt.getByRole('table')
  assert.equal(await details.locator('tbody tr').count(),review.details.length)
  const first = details.locator('tbody tr').first().getByRole('link')
  assert.equal(await first.innerText(),review.details[0].pointId)
  const href = await first.getAttribute('href')
  assert.equal(new URLSearchParams(href.split('?')[1]).get('at'),String(review.details[0].time))
  await receipt.locator('summary').click()
  await snap(app,'recovered')
  await app.goto(siteURL+'/#/history?point=in1.p&hours=1')
  await app.locator('.backfill-band').first().waitFor()
  await button('离线补传 · 查看记录').click()
  await app.getByRole('table',{name:'离线补传记录'}).waitFor()
  await snap(app,'history')
  console.log('Abrupt gateway restart, original timestamps and marked samples:',marked.length)
  await app.close()
  // Real receiver outage without the test switch. Confirm the field endpoint stays available.
  await stop('site')
  const outage=await wait(queue,q=>q.pending>=5 && q.retries>0,'real customer outage')
  await local.reload()
  await local.locator('#pending').filter({hasText:/\d/}).waitFor()
  await launch('site')
  const recovered=await wait(status,s=>s.connected&&!s.outbox.pending&&s.backfill.frames>=marked.length+outage.pending,'customer recovery')
  assert.ok(recovered.backfill.pointReview.written>0)
  assert.ok(recovered.backfill.pointReview.receivedAt>review.receivedAt)
  console.log('After independent customer process outage',recovered.backfill.frames,'frames committed, queue empty')
  assert.deepEqual(errors,[])
} finally {
  await browser.close()
  await stop('field')
  await stop('site')
}
