// Read-only checks against an unclaimed local demo. Use the isolated suite for writes.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ?
  {executablePath:process.env.HUINENG_TEST_BROWSER} : {channel:'msedge'})
try {
  for (const [port,count,adjustable,models] of [[18741,148,15,9],[18731,196,22,11],[18751,36,0,2],[18761,22,3,1]]) {
    const origin = 'http://127.0.0.1:'+port
    const page = await browser.newPage({viewport:{width:1536,height:900},reducedMotion:'reduce'})
    page.setDefaultTimeout(12000)
    const blocked = []
    const errors = []
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*', route=>{
      const req=route.request()
      if (!req.url().startsWith(origin+'/')) return route.abort()
      if (req.method()==='GET') return route.continue()
      blocked.push([req.method(),req.url()])
      return route.abort()
    })
    const go = async path => page.goto(origin+'/#/'+path)
    const read = async path => page.request.get(origin+'/api/'+path,{headers:{'X-Role':'operator'}})
    const table = await read('point-table')
    if (port===18751) {
      assert.equal(table.status(),404)
      const data=await (await read('telemetry')).json()
      assert.equal(data.points.length,count)
      assert.equal(data.delivery.channels.length,models)
      await go('settings?tab=edge')
      const select=page.locator('.edge select')
      await select.waitFor()
      assert.deepEqual(await select.locator('option').evaluateAll(rows=>rows.map(o=>o.value)),['pv-east','pv-west'])
      await select.selectOption('pv-west')
      await page.locator('.edge').getByRole('button',{name:'模拟断网'}).waitFor()
    } else {
      const state = await table.json()
      const points = state.models.flatMap(m=>m.points)
      assert.equal(points.length,count)
      assert.equal(points.filter(p=>p.editable).length,adjustable)
      assert.equal(state.models.length,models)
      await go('settings?tab=point-table')
      await page.locator('.point-config .ok').filter({hasText:'回读一致 V'+state.version}).waitFor()
    }
    const runtime = await (await read('project-runtime')).json()
    assert.ok(runtime.components.length>0)
    const controls=await read('station-control')
    if(port===18731 || port===18741){
      assert.equal(controls.status(),200)
      const before=await controls.json()
      await go('twin')
      await page.locator('.twin-switch-list').click()
      const picker=page.getByRole('dialog',{name:'仿真开关',exact:true})
      await picker.waitFor()
      assert.equal(await picker.locator('[data-switch-option]').count(),3)
      await page.keyboard.press('Escape')
      await go('live')
      const live=page.locator('[data-item-id][data-switch-point]')
      await live.first().waitFor()
      assert.deepEqual((await live.evaluateAll(nodes=>nodes.map(n=>n.dataset.switchPoint))).sort(),['out1.s','out2.s','out3.s'])
      await live.first().click()
      const panel=page.getByRole('dialog',{name:'仿真分合闸'})
      await panel.waitFor()
      assert.equal(await panel.getByRole('button',{name:'核对操作'}).isDisabled(),true)
      await page.keyboard.press('Escape')
      await panel.waitFor({state:'detached'})
      await page.setViewportSize({width:390,height:844})
      await page.locator('.diagram-switches').click()
      await picker.waitFor()
      assert.equal(await picker.locator('[data-switch-option]').count(),3)
      assert.equal(await page.locator('html').evaluate(e=>e.scrollWidth>e.clientWidth+1),false)
      const after=await (await read('station-control')).json()
      assert.deepEqual(after.records,before.records)
    } else assert.equal(controls.status(),404)
    assert.deepEqual(blocked,[])
    assert.deepEqual(errors,[])
    console.log(port,count,'points',adjustable,'editable',runtime.components.length,'components, controls GET',controls.status(),'no writes')
    await page.close()
  }
} finally { await browser.close() }
