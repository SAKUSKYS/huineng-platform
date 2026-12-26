// Read-only smoke check of the two independently deployed demonstration projects.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const port = Number(process.env.HUINENG_PROVIDER_PORT || '18732')
const provider = 'http://127.0.0.1:' + port
const captures = process.env.PROJECT_CAPTURES
const data = async url => {
  const r = await fetch(url, {signal: AbortSignal.timeout(10000)})
  assert.equal(r.status, 200, url)
  return r.json()
}
const { services } = await data(provider + '/api/architecture')
const ids = new Set()
const sites = new Map()
const gateways = new Set()
for (const [project, count] of [['enterprise-demo', 196], ['power-room', 148]]) {
  const item = services.find(s => s.manifest?.projectId === project)
  assert.ok(item, project)
  const url = 'http://127.0.0.1:' + item.port
  sites.set(project, url)
  ids.add(item.id)
  assert.equal(item.manifest.status, 'available')
  const live = await data(url + '/api/management/v1/manifest')
  assert.equal(live.digest, item.manifest.digest)
  assert.equal(live.instanceId, item.id)
  const gateway = services.find(s => s.role === 'gateway' && s.customerId === item.id)
  assert.ok(gateway, project)
  gateways.add(gateway.id)
  const snapshot = await data(url + '/api/telemetry')
  assert.equal(snapshot.source, 'simulation')
  assert.equal(snapshot.delivery.connected, true)
  assert.equal(snapshot.points.length, count)
  const visible = item.inventory.sites.flatMap(site => site.devices.flatMap(d => d.points.map(p => p.id)))
  assert.deepEqual(visible.sort(), snapshot.points.map(p => p.id).sort())
  if (project === 'power-room') {
    assert.ok(!snapshot.energy)
    assert.ok(!visible.includes('pv1.p') && !visible.includes('out1.rpm'))
    for (const path of ['energy-history','history?point=pv1.p','history?point=out1.rpm']) {
      assert.ok([400,404].includes((await fetch(url + '/api/' + path)).status),path)
    }
  }
  console.log(project, live.release, gateway.id, count, 'points')
}
assert.equal(ids.size, 2)
assert.equal(gateways.size, 2)
if (captures) await mkdir(captures, {recursive:true})
const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
  ? {executablePath:process.env.HUINENG_TEST_BROWSER} : {channel:'msedge'})
try {
  for (const [id, url, selector] of [
    ['enterprise',sites.get('enterprise-demo'),'.enterprise-metrics'],
    ['enterprise-twin',sites.get('enterprise-demo')+'/#/twin','.tv-field.is-ready'],
    ['room',sites.get('power-room'),'.tv-field.is-ready'],
    ['management',provider + '/#/architecture?instance=room', 'text=power-room'],
  ]) {
    const page = await browser.newPage({viewport:{width:1560,height:940},reducedMotion:'reduce'})
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('response', r => { if(r.status()>=400) errors.push(r.status()+' '+r.url()) })
    await page.goto(url)
    await page.locator(selector).first().waitFor()
    if(id==='management') await page.getByText('enterprise-demo',{exact:true}).first().waitFor()
    await page.waitForTimeout(550)
    if(captures) await page.screenshot({path:join(captures,id+'.png')})
    const stats=await page.evaluate(()=>{
      const entries = [performance.getEntriesByType('navigation')[0], ...performance.getEntriesByType('resource')]
        .filter(x=>!new URL(x.name).pathname.startsWith('/api/'))
      return {requests:entries.length, encodedBytes:entries.reduce((n,x)=>n+x.encodedBodySize,0),
        overflow:document.documentElement.scrollWidth-innerWidth}
    })
    console.log(id, JSON.stringify(stats))
    assert.ok(stats.overflow<=1)
    assert.deepEqual(errors,[])
    await page.close()
  }
} finally { await browser.close() }
