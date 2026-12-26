// Read-only test of the local demos. Set HUINENG_INSPECTION_BUILD to override static files during development.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import { resolve, join, sep } from 'node:path'
import { chooseField } from './select-fields.mjs'

const errors = []
const browser = await chromium.launch({channel:'msedge'})
const button = (root,name) => root.getByRole('button',{name,exact:true})
async function exercise(port, device) {
  const url = 'http://127.0.0.1:'+port+'/'
  const p = await browser.newPage({ viewport:{width:1366,height:768}, reducedMotion:'reduce' })
  p.setDefaultTimeout(9500)
  p.on('pageerror',e=>errors.push([port,e.message]))
  p.on('request',r=>{if(r.method()!=='GET' && new URL(r.url()).pathname.startsWith('/api/'))errors.push([port,r.method(),r.url()])})
  const build = process.env.HUINENG_INSPECTION_BUILD
  if (build) {
    const root=resolve(build)
    const manifest=/<script[^>]*id="project-modules"[^>]*>.*?<\/script>/s
    const page=(await (await p.request.get(url)).text()).match(manifest)?.[0]
    assert.ok(page)
    const body=(await readFile(join(root,'index.html'),'utf8')).replace(manifest,page)
    await p.route(url+'**',async r=>{
      const path=new URL(r.request().url()).pathname
      if(path.startsWith('/api/'))return r.continue()
      if(path==='/')return r.fulfill({body,contentType:'text/html'})
      const file=join(root,path)
      if(!file.startsWith(root+sep))return r.abort()
      return r.fulfill({path:file})
    })
  }
  try {
    const probe=p.locator('.probe')
    await p.goto(url+'#/devices')
    await p.locator('.device-list tbody tr').first().waitFor()
    await p.locator('[data-device="'+device+'"] .quick-values button').first().click()
    await probe.locator('.coverage').waitFor()
    assert.equal(await probe.locator('.probe-title span').innerText(),device+'.p')
    assert.equal(await p.locator('.device-table-scroll').evaluate(el=>el.scrollWidth>el.clientWidth+1),false)
    if (port>=18751) {
      assert.ok(await p.locator('.device-channels .reading').count()>=18)
      assert.equal(await probe.locator('.periods tbody tr').count(),6)
    } else {
      await probe.locator('.phase-grid button').nth(1).click()
      assert.equal(await probe.locator('.probe-title span').innerText(),device+'.ib')
      const electrical=probe.getByRole('link',{name:'站房监测'})
      assert.match(await electrical.getAttribute('href'),/metric=ia/)
      const comparison = probe.locator('.peer-compare a').first()
      const params = new URLSearchParams((await comparison.getAttribute('href')).split('?')[1])
      assert.equal(params.get('points').split(',')[0],device+'.ib')
      assert.notEqual(params.get('points').split(',')[1],device+'.ib')
      await probe.locator('.peer-rank button[aria-pressed=false]').first().click()
      assert.notEqual(await probe.locator('.probe-title span').innerText(),device+'.ib')
    }
    await p.goto(url+'#/points?device='+device)
    const row = code => p.locator('[data-runtime-point="'+device+'.'+code+'"]')
    await row('p').locator('button').click()
    await button(probe,'1 小时').click()
    await probe.locator('.probe-stats button').first().click()
    assert.match(await probe.getByRole('link',{name:'定位时刻'}).getAttribute('href'),/hours=1&at=\d+/)
    await button(p,'记录基准').click()
    assert.ok(await p.locator('.baseline-reading').count()>=2)
    await p.locator('.baseline button').first().click()
    assert.equal(await p.locator('.baseline button').first().getAttribute('aria-pressed'),'true')
    await p.locator('.baseline button').first().click()
    const [file]=await Promise.all([p.waitForEvent('download'),button(p,'导出 CSV').click()])
    const csv=await readFile(await file.path(),'utf8')
    assert.ok(csv.includes('基准值') && csv.includes(device+'.p'))
    await button(p,'清除基准').click()
    assert.equal(await p.locator('.baseline-reading').count(),0)
    await row('s').locator('button').click()
    await probe.getByText('合闸次数',{exact:false}).waitFor()
    await p.setViewportSize({width:390,height:844})
    await row('p').locator('button').click()
    const modal=p.getByRole('dialog',{name:'测点速览'})
    await modal.waitFor()
    await chooseField(modal,'速览测点',device+'.ia')
    assert.equal(await modal.locator('.probe-title span').innerText(),device+'.ia')
    await p.keyboard.press('Escape')
    await modal.waitFor({state:'hidden'})
    if (port<18751) {
      await p.setViewportSize({width:1440,height:900})
      await p.goto(url+'#/power-quality')
      await p.locator('.pq-quality-readings button').nth(2).click()
      await p.waitForFunction(()=>document.querySelector('.pq-quality-readings button:nth-child(3)')?.getAttribute('aria-pressed')==='true')
      await p.getByRole('tab',{name:'谐波报表'}).click()
      const table=p.getByRole('region',{name:'总谐波畸变率汇总'})
      await table.locator('tbody tr').nth(1).waitFor()
      assert.match(await table.innerText(),/电流 THD/)
      await p.getByRole('tab',{name:'周期评估'}).click()
      await p.locator('.pq-advanced-table tbody tr').filter({hasText:'功率因数'}).waitFor()
    }
    console.log(port, 'passed')
  } finally { await p.close() }
}
try {
  await Promise.all([[18731,'in1'],[18741,'in1'],[18751,'pv1'],[18761,'ess1']].map(pair=>exercise(...pair)))
  assert.deepEqual(errors,[])
} finally { await browser.close() }
