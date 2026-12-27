import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { chooseField } from './select-fields.mjs'

const server = await createServer({ cacheDir: 'node_modules/.vite-contract',
  server: {host:'127.0.0.1',port:0,hmr:false,fs:{allow:[process.cwd()]}} })
let browser
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({channel:'msedge'})
  const page = await browser.newPage({viewport:{width:1440,height:970},timezoneId:'America/Los_Angeles',reducedMotion:'reduce'})
  page.setDefaultTimeout(8000)
  const now = Date.parse('2026-12-21T10:00:00+08:00')
  await page.clock.setFixedTime(now)
  const errors = []
  page.on('pageerror',error => errors.push(error.message))
  let fail = false
  await page.route('**/api/**', route => {
    const {pathname,searchParams:q} = new URL(route.request().url())
    if (route.request().method() !== 'GET') errors.push('Unexpected write ' + pathname)
    if (pathname === '/api/session') return route.fulfill({json:{mode:'demo'}})
    if (pathname === '/api/telemetry') return route.fulfill({json:{timestamp:now,
      points:['in1.p','out1.p'].map((id,i) => ({id,device:i?'风机':'主进线',name:'有功功率',unit:'kW',value:100,time:now,quality:'good'}))}})
    if (pathname !== '/api/history') return route.fulfill({json:{}})
    if (fail) return route.fulfill({status:503,json:{}})
    const point = q.get('point')
    const samples = Array.from({length:2017},(_,i) => ({time:now-(2016-i)*300000,value:i>2012?100:68,
      backfilled:i===1700,breakBefore:point==='out1.p' && i===166}))
    return route.fulfill({json:{point,samples,unit:'kW',source:'ingest',stepMs:300000}})
  })
  await page.goto(origin + '#/load-analysis?tab=demand')
  const link = name => page.getByRole('link',{name,exact:true})
  const button = name => page.getByRole('button',{name,exact:true})
  const main = page.locator('main.demand-page')
  await link('合同需量').click()
  assert.match(page.url(),/demandView=contract/)
  await main.getByText('全部窗口有效').waitFor()
  const fill = async () => {
    await main.getByLabel('现合同 / kW').fill('80')
    await main.getByLabel('需量单价（元/kW）').fill('30')
    await main.getByLabel('宽限比例 / %').fill('5')
    await main.getByLabel('超限倍率').fill('2')
  }
  await fill()
  await main.getByText('95 kW · 2,865.00 元').waitFor()
  const capture = page.waitForEvent('download')
  await button('导出 CSV').click()
  const text = await readFile(await (await capture).path(),'utf8')
  assert.match(text,/含补传.*现合同.*免超限临界值.*2865/s)
  assert.equal(text.split('\r\n').filter(v => v.startsWith('"2026-')).length,672)
  for (const width of [1440,800,390,320]) {
    await page.setViewportSize({width,height:970})
    await page.waitForTimeout(90)
    const dir=process.env.HUINENG_TEST_SCREENSHOTS
    if (dir) await page.screenshot({path:join(dir,'contract-'+width+'.png')})
    assert.deepEqual(await main.evaluate(node => [document.documentElement,node,...node.querySelectorAll('.business-surface')]
      .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth+1).map(el => [el.className,el.scrollWidth,el.clientWidth])), [], 'width '+width)
  }
  await chooseField(main,'回路','out1.p')
  await main.getByText('窗口不全 · 暂停方案优选').waitFor()
  assert.equal(await main.getByLabel('现合同 / kW').inputValue(),'')
  await fill()
  assert.equal(await main.getByText('候选最低').count(),0)
  await main.getByRole('region',{name:'候选方案对照'}).waitFor()
  fail = true
  await button('刷新').click()
  await main.getByText('采集或历史已失效 · 暂停方案优选').waitFor()
  assert.ok(await button('导出 CSV').isDisabled())
  await link('需量分析').click()
  await main.getByRole('region',{name:'当日需量指标'}).waitFor()
  assert.deepEqual(errors,[])
  console.log('Contract demand peak, trial, export, gap, point switch, failed refresh and 320–1440px passed.')
} finally {
  await browser?.close()
  await server.close()
}
