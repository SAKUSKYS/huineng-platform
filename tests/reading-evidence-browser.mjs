// Run with FIELD_BUILD pointing at a Vite build. No running project or device is used.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'

const build = resolve(process.env.FIELD_BUILD || 'projects/enterprise-demo/build')
await access(join(build, 'index.html'))
const root = resolve('.qa/projects')
await mkdir(root, { recursive: true })
const dir = await mkdtemp(join(root, 'reading-evidence-'))
console.log('Reading evidence:', dir)
const t = Math.floor(Date.now() / 1000) * 1000
const beijing = ms => new Date(ms + 28800000).toISOString().slice(0, 19).replace('T', ' ')

// Drive the actual ingest, durable gateway and signed customer endpoint. The only
// controlled inputs are the two meter readings, the clock and when to deliver.
const source = `
from contextlib import contextmanager
import json, sys
from pathlib import Path
from secrets import token_hex
from socketserver import BaseServer
from threading import Thread
from unittest.mock import patch
from gateway.model import POINT_IDS
from gateway.protocol import encode
from gateway.server import GatewayServer
from gateway.transport import Receiver
from server import HuinengServer, Handler
from service_health import local_response

folder, build, start = json.loads(sys.stdin.readline())
folder, build = Path(folder), Path(build)
secret, token = token_hex(24), token_hex(24)
clock = start
for mod in ('gateway.server','gateway.publisher','gateway.outbox','gateway_receiver',
            'gateway.transport','received_samples','server'):
    patch(mod + '.now_ms', new=lambda: clock).start()
# History and alarms call time_ns directly. Keep that test-process clock
# aligned with telemetry while leaving monotonic HTTP timeouts untouched.
patch('server.time.time_ns', new=lambda: clock * 1_000_000).start()
Handler.log_request = lambda *args: None

@contextmanager
def serve(app):
    with app:
        worker = Thread(target=BaseServer.serve_forever, args=(app, .02))
        worker.start()
        try:
            yield app
        finally:
            BaseServer.shutdown(app)
            worker.join()

def stage(name):
    print(json.dumps(dict(stage=name, port=station.server_port, clock=clock)), flush=True)
    if not sys.stdin.readline():
        raise SystemExit

def measure(values):
    with local_response(edge.server_port, 'POST', '/api/ingest', 4,
            body=encode(dict(customerId='qa-site', timestamp=clock, values=values)),
            headers={'Content-Type':'application/json','Authorization':'Bearer '+token}) as response:
        assert response.status == 200 and json.loads(response.read())['accepted'] == len(values)
    pending, pub.live = pub.live, None
    pub._post_live(pending)
    assert pub.outbox.status()['pending'] == 0

app = HuinengServer(0, folder/'site.db', instance_id='qa-site', dist=build,
        gateway=dict(id='qa-edge', mode='ingest', port=1, push=True, intervalMs=2000, secret=secret))
spec = json.loads(Path('projects/power-room/project.json').read_text(encoding='utf8'))
spec['inventory'].update(devices=['in1','out1'], excludePoints=[
    p for p in POINT_IDS if p.split('.')[0] in ('in1','out1') and p not in ('in1.p','out1.p')])
app.project_release = dict(spec, release=spec['initialRelease'], digest='0'*64)
with serve(app) as station, serve(GatewayServer(0, instance_id='qa-edge', customer_id='qa-site',
        mode='ingest', secret=secret, ingest_token=token, outbox_path=folder/'edge.db',
        receiver=Receiver(f'http://127.0.0.1:{station.server_port}'))) as edge:
    pub = edge.publisher
    measure({'in1.p': 0, 'out1.p': 12})
    stage('both')
    # Keep gateway and second meter publishing while the first meter goes silent.
    for step in range(1, 16):
        clock = start + 2000 * step
        measure({'out1.p': 12 + step})
    stage('silent')
    clock += 8000
    stage('disconnected')
    clock += 2000
    measure({'in1.p': 18.5, 'out1.p': 29})
    stage('restored')
`

const browser = await chromium.launch({ channel: 'msedge' })
const child = spawn('python', ['-B', '-u', '-X', 'utf8', '-c', source], {
  stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
})
const exit = once(child, 'exit')
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
const errors = []
const app = await browser.newPage({ viewport: { width: 1440, height: 930 }, timezoneId: 'Asia/Shanghai' })
app.on('pageerror', error => errors.push(String(error)))
app.setDefaultTimeout(10000)
let origin
const row = id => app.locator('[data-runtime-point="' + id + '"]')
const device = code => app.locator('tr[data-device="' + code + '"]')
const detail = app.locator('[data-device-point="in1.p"]')
async function stage(name) {
  child.stdin.write((origin ? 'next' : JSON.stringify([dir, build, t])) + '\n')
  const line = await lines.next()
  assert.ok(!line.done, 'Stopped before ' + name)
  const data = JSON.parse(line.value)
  assert.equal(data.stage, name)
  const site = 'http://127.0.0.1:' + data.port
  if (!origin) {
    origin = site
    await app.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  }
  assert.equal(site, origin)
  // A fast terminal clock must not disconnect a healthy station.
  await app.clock.setFixedTime(new Date(data.clock + (name === 'both' ? 300000 : 0)))
  const r = await app.request.get(site + '/api/telemetry')
  assert.equal(r.status(), 200)
  assert.equal(Number(r.headers()['x-huineng-server-time']), data.clock)
  const frame = await r.json()
  assert.equal(frame.source, 'ingest')
  assert.equal(frame.delivery.connected, name !== 'disconnected')
  assert.equal(frame.delivery.freshMs, 30000)
  assert.equal(frame.points.length, 2)
  return Object.fromEntries(frame.points.map(p => [p.id, p]))
}
async function textAt(locator, value) {
  await locator.filter({ hasText: value }).waitFor()
  assert.equal((await locator.innerText()).trim(), value)
}
async function health(label) {
  await textAt(app.locator('.topbar-health'), label)
  await textAt(app.locator('.site-simulation'), '设备上报')
}
async function shot(name) {
  const close = app.locator('[data-notice-close]').first()
  if (await close.isVisible()) await close.click()
  assert.ok(await app.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await app.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
}
async function stale(target, reason) {
  await textAt(target.locator('.point-quality small'), reason)
  await textAt(target.locator('.measure-value,.point-value'), '—')
  await textAt(target.locator('.sample .previous'), '上次 0 kW')
  assert.equal(await target.locator('.sample').getAttribute('title'), beijing(t) + ' 北京时间')
}

try {
  const both = await stage('both')
  assert.equal(both['in1.p'].value, 0)
  await app.goto(origin + '/#/points')
  await health('采集正常')
  await textAt(row('in1.p').locator('.measure-value'), '0 kW')
  await textAt(row('out1.p').locator('.measure-value'), '12 kW')

  const silent = await stage('silent')
  assert.deepEqual(silent['in1.p'].lastValid, { time: t, value: 0 })
  assert.equal(silent['in1.p'].value, null)
  assert.equal(silent['in1.p'].staleReason, 'sampleExpired')
  assert.equal(silent['out1.p'].time, t + 30000)
  await health('部分失效')
  await stale(row('in1.p'), '读数过期')
  await textAt(row('out1.p').locator('.measure-value'), '27 kW')
  // Reopen with no client-side memory. The independent 5-minute window
  // query should see the same 16 readings even though one meter went silent.
  await app.reload()
  await health('部分失效')
  await stale(row('in1.p'), '读数过期')
  await row('out1.p').locator('.window-cell[title*="16 个样本"]').waitFor()
  await row('in1.p').locator('.window-cell[title*="1 个样本"]').waitFor()
  await shot('points-silent')
  await app.goto(origin + '/#/devices')
  await health('部分失效')
  await textAt(device('in1').locator('.device-status'), '停报')
  await textAt(device('out1').locator('.device-status'), '在线')
  await textAt(device('in1').locator('.quick-values b'), '—')
  await textAt(device('out1').locator('.quick-values b'), '27 kW')
  assert.ok((await device('in1').locator('td.device-sample').innerText()).includes(beijing(t).slice(11)))
  await shot('devices-silent')
  await app.setViewportSize({ width: 1440, height: 1220 })
  await device('in1').locator('.device-identity a').click()
  await textAt(app.locator('.detail-state'), '停报')
  await stale(detail, '读数过期')
  await textAt(app.locator('.detail-sampled'), '最近有效采样 ' + beijing(t))
  await app.locator('.detail-communication').getByText('qa-edge', {exact:true}).waitFor()
  await app.locator('.detail-communication').getByText('0 / 1', {exact:true}).waitFor()
  await detail.scrollIntoViewIfNeeded()
  await shot('detail-silent')

  const disconnected = await stage('disconnected')
  assert.ok(Object.values(disconnected).every(p => p.value === null && p.staleReason === 'gatewayTimeout'))
  await health('网关断联')
  await textAt(app.locator('.detail-state'), '网关断联')
  await stale(detail, '网关断联')
  await detail.scrollIntoViewIfNeeded()
  await shot('detail-disconnected')
  await app.goto(origin + '/#/devices')
  for (const code of ['in1', 'out1']) {
    await textAt(device(code).locator('.device-status'), '网关断联')
    await textAt(device(code).locator('.quick-values b'), '—')
  }
  await device('in1').locator('.device-identity a').click()
  await stale(detail, '网关断联')

  const fresh = await stage('restored')
  assert.deepEqual(fresh['in1.p'].lastValid, { time: t + 40000, value: 18.5 })
  const history = await (await app.request.get(origin + '/api/history?point=in1.p&hours=6')).json()
  assert.deepEqual(history.samples.filter(s => s.value !== null).map(s => [s.time, s.value]),
    [[t, 0], [t + 40000, 18.5]])
  await health('采集正常')
  await textAt(app.locator('.detail-state'), '在线')
  await textAt(detail.locator('.point-value'), '18.5 kW')
  assert.equal(await detail.locator('.sample .previous').count(), 0)
  await textAt(app.locator('.detail-sampled'), '最近有效采样 ' + beijing(t + 40000))
  await app.locator('.detail-communication').getByText('1 / 1', {exact:true}).waitFor()
  await detail.scrollIntoViewIfNeeded()
  await shot('detail-restored')
  await app.setViewportSize({ width: 1440, height: 930 })
  await app.goto(origin + '/#/points')
  await textAt(row('in1.p').locator('.measure-value'), '18.5 kW')
  await textAt(row('out1.p').locator('.measure-value'), '29 kW')
  await health('采集正常')
  await shot('points-restored')
  assert.deepEqual(errors, [])
  child.stdin.end('done\n')
  assert.equal((await exit)[0], 0)
  console.log('Verified fresh zero, one expired meter, gateway timeout and fresh measurements.')
} catch (error) {
  console.error(errors, (await app.locator('body').innerText()).slice(-900))
  await app.screenshot({ path: join(dir, 'failure.png') })
  throw error
} finally {
  if (!child.stdin.writableEnded) child.stdin.end()
  await browser.close()
  await exit
}
