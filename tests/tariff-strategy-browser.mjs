import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { planningStation } from './planning-browser-fixture.mjs'
import { command } from './customer-tools.mjs'
import { chooseField } from './select-fields.mjs'

const station = await planningStation()
const {url} = station
let browser
try {
  browser = await chromium.launch({channel:'msedge',headless:true})
  const p = await browser.newPage({viewport:{width:1440,height:920},reducedMotion:'reduce'})
  p.setDefaultTimeout(9000)
  await command(p.context(),url,'/api/session/setup',{username:'flex.user',name:'电价分析',password:randomUUID()+'X!1'})
  const errors = [], history = []
  const button = name => p.getByRole('button',{name,exact:true})
  const click = name => button(name).click()
  const field = name => p.getByLabel(name,{exact:true})
  const capture = async name => {
    const promise = p.waitForEvent('download')
    await click(name)
    return readFile(await (await promise).path(),'utf8')
  }
  async function verifyWidths(name) {
    for(const width of [1440,930,390,320]) {
      await p.setViewportSize({width,height:900})
      // Let the navigation rail respond to matchMedia before measuring the workspace.
      await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
      const overflow = await p.locator('main.tariffs-view,.exchange,.tariff-shift').evaluateAll(els=>
        els.filter(el=>el.scrollWidth>el.clientWidth+1 || el.getBoundingClientRect().right>innerWidth+1).map(el=>el.className))
      assert.deepEqual(overflow,[],name+' '+width+' '+overflow)
      if (process.env.HUINENG_TEST_SCREENSHOTS && [1440,390].includes(width))
        await p.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,name+'-'+width+'.png')})
    }
    await p.setViewportSize({width:1440,height:920})
  }
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{
    if (r.method()!=='GET') errors.push(r.method()+' '+new URL(r.url()).pathname)
    const {pathname,searchParams} = new URL(r.url())
    if(pathname==='/api/history') history.push([searchParams.get('hours'),searchParams.get('resolution')])
  })
  await p.goto(url+'#/tariffs')
  await p.locator('.tariff-overview').waitFor()
  await click('购售电核算')
  await p.locator('.hourly .exchange-bars').waitFor()
  await chooseField(p,'购电方向','-1')
  await p.locator('.exchange').getByText(/净费用待算/).waitFor()
  await field('售电价（元/kWh）').fill('0.34')
  await verifyWidths('exchange')
  assert.match(await capture('导出购售电明细'),/0\.34/)
  await click('近 7 天')
  await p.locator('.exchange button.flow').nth(6).waitFor()
  await click('移峰策略')
  await p.locator('.shift-profile').waitFor()
  assert.deepEqual(history.at(-1),['168','5m'])
  await field('可移比例 / %').fill('18')
  await field('移峰成本（元/kWh）').fill('0.012')
  await p.locator('.work-hours summary').click()
  await click('周日')
  await chooseField(p,'移入开始','88')
  await chooseField(p,'移入结束','24')
  await verifyWidths('shift')
  const csv = await capture('导出移峰明细')
  assert.match(csv,/18.*0\.012/)
  assert.match(csv,/周一、二、三、四、五、六.*22:00–06:00/)
  await click('备选电价')
  assert.equal(await p.locator('.shift-summary strong').last().innerText(),'0.00')
  await click('近 24 小时')
  await p.locator('.shift-profile').waitFor()
  assert.deepEqual(history.at(-1),['24','5m'])
  await p.route('**/api/history?*',route=>route.fulfill({status:503,json:{}}))
  await click('刷新数据')
  await p.getByText(/历史或电价已失效/).waitFor()
  assert.ok(await button('导出移峰明细').isDisabled())
  await p.unroute('**/api/history?*')
  await click('刷新数据')
  await p.locator('.shift-profile').waitFor()
  await click('分时对比')
  await p.locator('.tariff-overview').waitFor()
  assert.deepEqual(history.at(-1),['24',null])
  assert.deepEqual(errors,[])
  console.log('Signed gateway: direction, sale price, shifts, no writes, CSV, stale protection, resolution switches and 4 widths OK')
} finally {
  await browser?.close()
  await station.close()
}
