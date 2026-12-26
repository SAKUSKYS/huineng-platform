// Read-only test against the locally activated gateway-fed sites.
// Offline behaviour is exercised by failing a request in this browser only.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
const b = await chromium.launch({channel:'msedge'})
const caps = process.env.PROJECT_CAPTURES
if (caps) await mkdir(caps, {recursive:true})
const errors = []
try {
  for (const [port, route, id, mobile] of [[18731,'model-library?model=in1','in1',false],
    [18741,'twin?device=hv-in','hv-in',true], [18751,'twin?zone=solar','pv1',false],
    [18761,'model-library?model=storage','ess1',false]]) {
    const p = await b.newPage({ viewport: mobile ? {width:390,height:844} : {width:1440,height:880}, reducedMotion:'reduce' })
    p.setDefaultTimeout(12000)
    p.on('pageerror', e=>errors.push(e.message))
    let offline = false
    await p.route('**/api/telemetry', r => offline ? r.abort('internetdisconnected') : r.continue())
    await p.goto('http://127.0.0.1:'+port+'/#/'+route)
    const panel = p.locator('.meter-loupe')
    const btn = p.locator('.mp-inspect, .tv-instrument')
    await btn.waitFor()
    if (port === 18731) {
      await p.locator('.mp-stage[data-renderer="webgl"]').waitFor()
      await p.getByRole('button', {name:'正视',exact:true}).click()
      await p.waitForTimeout(250)
      const viewport = p.locator('.mp-viewport canvas')
      const c = await viewport.boundingBox()
      await p.mouse.move(c.x + c.width/2 - c.height*.094, c.y + c.height*.246)
      await p.locator('canvas.mp-pick').waitFor()
      await p.mouse.down()
      await p.mouse.up()
    } else {
      await btn.click()
    }
    await panel.waitFor()
    await panel.locator('[data-status="good"],[data-status="alarm"]').first().waitFor()
    assert.ok(await panel.locator('[data-reading]').evaluateAll((items, prefix) =>
      items.length && items.every(item => item.dataset.reading.startsWith(prefix + '.')), id))
    const original = await panel.locator('.meter-title b').textContent()
    await panel.getByRole('button',{name:'仪表下一页'}).click()
    assert.notEqual(await panel.locator('.meter-title b').textContent(), original)
    assert.ok(await panel.evaluate(el=>el.scrollWidth <= el.clientWidth + 1))
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1))
    if (caps) await p.screenshot({path:join(caps,'meter-'+id+'.png')})
    if (port === 18731) {
      offline = true
      await panel.getByText('无有效读数').waitFor()
      assert.equal(await panel.locator('[data-bit]').count(),0)
      assert.equal(await panel.locator('.meter-line:not([data-status="empty"])').count(),0)
      offline = false
      await panel.locator('[data-status="good"]').first().waitFor()
    }
    await p.keyboard.press('Escape')
    await panel.waitFor({state:'detached'})
    if (port === 18731) await p.getByText('100%',{exact:true}).first().waitFor()
    console.log(port, id, 'meter navigation, data, layout and close passed')
    await p.close()
  }
  assert.deepEqual(errors, [])
} finally { await b.close() }
