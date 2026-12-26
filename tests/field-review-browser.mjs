// Run from the project root. Only the clocks and delivery schedule are controlled.
// The ingest endpoint, signed HTTP traffic, SQLite stores and both UIs are real.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'
import { command } from './customer-tools.mjs'

const root = resolve('.qa/projects')
await mkdir(root, { recursive: true })
const dir = await mkdtemp(join(root, 'field-review-'))
const build = resolve(process.env.FIELD_BUILD || 'projects/enterprise-demo/build')
const t = Math.floor(Date.now() / 1000) * 1000 - 5000
const week = 7 * 86400000
console.log('Isolated field review', dir)
const source = `
from contextlib import contextmanager
import json, sys
from pathlib import Path
from secrets import token_hex
from socketserver import BaseServer
from threading import Thread
from unittest.mock import patch
from gateway.protocol import encode
from gateway.server import GatewayServer
from gateway.transport import Receiver
from server import HuinengServer, Handler
from service_health import local_response

base, build, t = json.loads(sys.stdin.readline())
base = Path(base)
secret, token = token_hex(24), token_hex(24)
week = 7 * 86400000
clock = t - week + 20000
for mod in ('gateway.server', 'gateway.publisher', 'gateway.outbox', 'gateway_receiver',
            'gateway.transport', 'received_samples', 'server'):
    patch(mod + '.now_ms', new=lambda: clock).start()
Handler.log_request = lambda *args: None

@contextmanager
def serve(app):
    # Keep the gateway timer and automatic sender off to drive exact clock boundaries.
    with app:
        worker = Thread(target=BaseServer.serve_forever, args=(app, .02))
        worker.start()
        try:
            yield app
        finally:
            BaseServer.shutdown(app)
            worker.join()

def site():
    return HuinengServer(0, base/'site.db', instance_id='qa-site', dist=Path(build),
        gateway=dict(id='qa-edge', mode='ingest', port=1, push=True, intervalMs=2000, secret=secret))

def field():
    return GatewayServer(0, instance_id='qa-edge', customer_id='qa-site', mode='ingest',
        secret=secret, ingest_token=token, outbox_path=base/'edge.db',
        receiver=Receiver(f'http://127.0.0.1:{station.server_port}'))

def upload(at, value):
    with local_response(edge.server_port, 'POST', '/api/ingest', 4,
            body=encode(dict(customerId='qa-site', timestamp=at, values={'in1.p':value})),
            headers={'Content-Type':'application/json','Authorization':'Bearer '+token}) as response:
        assert response.status == 200 and json.loads(response.read())['accepted'] == 1

def stage(name, app, gateway=None):
    print(json.dumps(dict(stage=name, site=app.server_port,
                          field=gateway.server_port if gateway else None)), flush=True)
    if not sys.stdin.readline():
        raise SystemExit

with serve(site()) as station:
    with serve(field()) as edge:
        edge.publisher.set_link_paused(True)
        upload(t-week, 12.5)
        assert edge.publisher.outbox.status()['pending'] == 1
        assert station.monitoring.latest_frame() is None
    clock = t
    with serve(field()) as edge:
        pub = edge.publisher
        assert pub.paused and pub.outbox.status()['pending'] == 1
        pub.set_link_paused(False)
        pub.check()
        pub.send(None)
        pub._replay()
        clock += 1000
        pub.send(None)  # Relay the queue status after the first receipt.
        stage('expired', station, edge)

        pub.set_link_paused(True)
        clock = t+2000
        upload(clock-50, 23.5)
        pub.set_link_paused(False)
        clock = t+3000
        upload(clock, 31.5)
        # Deliver the newer reading first, leaving only the offline one for replay.
        live, pub.live = pub.live, None
        pub._post_live(live)
        pub._replay()
        clock += 1000
        pub.send(None)
        with station.monitoring.read() as db:
            rows = db.execute('SELECT point,time,value,received_at FROM received_ingest_replay').fetchall()
            assert [tuple(r) for r in rows] == [('in1.p', t+1950, 23.5, t+3000)]
        stage('recovered', station, edge)

# Reopen only the station on a fresh ephemeral port. No gateway can supply a new review.
with serve(site()) as restored:
    stage('reopened', restored)
`

const browser = await chromium.launch({channel:'msedge'})
const proc = spawn('python', ['-B', '-u', '-X', 'utf8', '-c', source], {
  stdio:['pipe', 'pipe', 'inherit'], windowsHide:true
})
const exited = once(proc, 'exit')
const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]()
const errors = []
async function stage(name) {
  const next = await lines.next()
  assert.ok(!next.done, 'Service stopped before ' + name)
  const data = JSON.parse(next.value)
  assert.equal(data.stage, name)
  const origin = port => 'http://127.0.0.1:' + port
  return {site:origin(data.site), field:data.field && origin(data.field)}
}
async function read(page,url) {
  const r = await page.request.get(url,{timeout:6000})
  assert.equal(r.status(), 200, url)
  return r.json()
}
async function shot(page, name) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth), name)
  await page.screenshot({path:join(dir,name+'.png'),animations:'disabled'})
}
const gap = {receivedAt:t,total:1,written:0,duplicate:0,expired:1,skipped:0,truncated:false,
             details:[{pointId:'in1.p',time:t-week,sentAt:t-week+20000,reason:'expired'}]}
const written = {receivedAt:t+3000,total:1,written:1,duplicate:0,expired:0,skipped:0,truncated:false,
                 details:[{pointId:'in1.p',time:t+1950,sentAt:t+2000,reason:'written'}]}
try {
  proc.stdin.write(JSON.stringify([dir,build,t])+'\n')
  const local = await browser.newPage({viewport:{width:1366,height:910},timezoneId:'Asia/Shanghai'})
  const app = await browser.newPage({viewport:{width:1500,height:1050},timezoneId:'Asia/Shanghai'})
  for (const page of [local, app]) {
    page.on('pageerror', e => errors.push(String(e)))
    page.setDefaultTimeout(11000)
  }
  for (const name of ['expired','recovered','reopened']) {
    const {site,field} = await stage(name)
    const first = name === 'expired'
    const frames = first ? 1 : 2
    if (first) {
      // Real ingest diagnostics require a customer administrator, even on loopback.
      await command(app.context(),site,'/api/session/setup',{
        username:'edge.qa',name:'现场验收',password:'Qa-'+randomBytes(18).toString('hex')
      })
    }
    const state = await read(app,site+'/api/edge-collection')
    assert.equal(state.mode, 'ingest')
    assert.equal(state.backfill.frames, frames)
    assert.deepEqual(state.backfill.lastGapReview, gap)
    assert.deepEqual(state.backfill.pointReview, first ? gap : written)
    if (field) {
      const q = (await read(local,field+'/api/delivery')).outbox
      assert.equal(state.outbox.pending, 0)
      assert.equal(state.outbox.replayed, frames)
      assert.deepEqual([q.pending,q.replayed,q.expired,q.retries], [0,frames,0,0])
      assert.deepEqual(q.pointReview, {reviewedFrames:frames,unreviewedFrames:0,total:frames,
        written:frames-1,duplicate:0,expired:1,skipped:0,lastReceivedAt:first?t:t+3000,lastExpiredAt:t})
      await local.goto(field)
      await local.getByText('队列已清空',{exact:true}).waitFor()
      await local.locator('#reviewGap').filter({hasText:'过期未写入 1 次'}).waitFor()
      assert.match(await local.locator('#reviewTotals').innerText(), first?/新写入 0/:/新写入 1/)
      await shot(local, 'gateway-'+name)
      if (!first) {
        await local.setViewportSize({width:375,height:850})
        await shot(local, 'gateway-mobile')
      }
    } else {
      assert.equal(state.outbox, null)
    }
    await app.goto(site+'/#/settings?tab=edge')
    const article = title => app.getByRole('article',{name:title,exact:true})
    const latest = article('最近签收批次')
    const prior = article('最近过期缺口')
    const expired = first ? latest : prior
    await expired.getByText('过期缺口 1 条',{exact:true}).waitFor()
    const row = expired.getByRole('table').locator('tbody tr')
    assert.equal(await row.locator('td').first().innerText(), 'in1.p')
    assert.equal(await row.locator('td').last().innerText(), '过期')
    assert.equal(await row.getByRole('link').count(), 0)
    if (first) {
      assert.equal(await prior.count(), 0)
    } else {
      await latest.locator('summary').click()
      const link = latest.getByRole('link',{name:'in1.p 历史趋势'})
      assert.equal(new URLSearchParams((await link.getAttribute('href')).split('?')[1]).get('at'), String(t+1950))
      assert.equal(await latest.getByRole('table').locator('tbody td').last().innerText(), '实写')
    }
    const closeNotice = app.locator('[data-notice-close]').first()
    if (await closeNotice.isVisible()) {
      await closeNotice.click()
      await closeNotice.waitFor({state:'hidden'})
    }
    await expired.scrollIntoViewIfNeeded()
    await shot(app, 'project-'+name)
    console.log(name, 'verified. Frames:',frames,'written:',frames-1,'expired: 1')
    if (name==='recovered') await local.close()
    if (name!=='reopened') await app.goto('about:blank')
    proc.stdin.write('next\n')
  }
  assert.equal((await exited)[0], 0)
  assert.deepEqual(errors, [])
} finally {
  proc.stdin.end()
  await browser.close()
  await exited
}
