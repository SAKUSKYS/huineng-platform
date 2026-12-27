import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { chooseField } from './select-fields.mjs'

const server = await createServer({cacheDir:'node_modules/.vite-flow',server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[process.cwd()]}}})
const room = JSON.parse(await readFile('projects/power-room/project.json','utf8'))
const now = Date.parse('2026-12-21T10:00:00+08:00')
const peak = now-10*3_600_000
const points = ['进线总表','动力回路','照明回路','空调回路','备用出线'].map((device,i) => ({
  id:i?'out'+i+'.p':'in1.p',device,name:'有功功率',unit:'kW',value:[70,25,15,23,0][i],time:now,quality:'good',
}))
const histories = points.map(({id:point,value},index) => ({point,source:'ingest',gatewayId:'room-feed',stepMs:300_000,unit:'kW',
  samples:Array.from({length:2017},(_,i) => {
    const time=now-(2016-i)*300_000
    const extra = time>=peak && time<=peak+2*3_600_000 && index<=1 ? 18:0
    if (time===peak+5*300_000 && index===3) return {time,value:null}
    return {time,value:value+extra,backfilled:time===peak && index===1}
  })
}))
const screenshots = process.env.HUINENG_TEST_SCREENSHOTS
const errors = []
let browser
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({channel:'msedge'})
  for (const distribution of [false,true]) {
    const page = await browser.newPage({ viewport:{width:distribution?390:1440,height:970},timezoneId:'America/Los_Angeles',reducedMotion:'reduce' })
    page.setDefaultTimeout(7500)
    await page.clock.setFixedTime(now)
    page.on('pageerror',error => errors.push(error.message))
    if (distribution) {
      await page.addInitScript(() => localStorage.setItem('huineng.appearance.v1',JSON.stringify({mode:'light',shape:'flat',accent:'blue'})))
      await page.route(origin,async route => {
        const response = await route.fetch()
        const body = (await response.text()).replace(/<script id="project-modules"[^>]*>[\s\S]*?<\/script>/,
          '<script id="project-modules" type="application/json">'+JSON.stringify(room)+'</script>')
        return route.fulfill({response,body})
      })
    }
    let calls = 0, fail = ''
    await page.route('**/api/**',route => {
      const {pathname,searchParams:q} = new URL(route.request().url())
      if (pathname==='/api/session') return route.fulfill({json:{mode:'demo'}})
      if (pathname==='/api/telemetry') return route.fulfill({json:{timestamp:now,points}})
      if (pathname!=='/api/history') return route.fulfill({json:{}})
      calls++
      assert.equal(q.get('hours'),'168')
      assert.equal(q.get('resolution'),'5m')
      if (fail==='all' || fail===q.get('point')) return route.fulfill({status:503,json:{error:'中断'}})
      return route.fulfill({json:histories.find(h => h.point===q.get('point'))})
    })
    await page.goto(origin+'#/energy?view=flow')
    const main = page.locator('.flow-page')
    const button = name => main.getByRole('button',{name,exact:true})
    const take = async (name,width) => {
      await page.setViewportSize({width,height:970})
      await page.waitForTimeout(120)
      if (screenshots) await page.screenshot({path:join(screenshots,name+'-'+width+'.png')})
      const overflow = await main.evaluate(node => [node,document.documentElement,...node.querySelectorAll('.flow-grid,.business-surface,.night-row')]
        .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth+1).map(el => [el.className,el.scrollWidth,el.clientWidth]))
      assert.deepEqual(overflow,[],name+' '+width)
    }
    const csv = async () => {
      const download = page.waitForEvent('download')
      await button('导出 CSV').click()
      return readFile(await (await download).path(),'utf8')
    }
    await main.locator('[data-flow="out1.p"]').click()
    assert.match(page.url(),/point=out1.p/)
    assert.match(await main.locator('aside').innerText(),/含离线补传/)
    assert.equal(await main.locator('.sankey path').count(),5)
    assert.ok((await main.locator('a[href*="history"]').first().getAttribute('href')).includes('out1.p'))
    await main.locator('[data-flow="difference"]').click()
    await main.getByText('计量差额').waitFor()
    await main.locator('[data-circuit="out1.p"]').click()
    await button('近 7 天').click()
    assert.match(await csv(),/共同正向/)
    await chooseField(main,'按日',{label:'2026-12-20'})
    assert.match(page.url(),/flowDay=2026-12-20/)
    assert.match(await csv(),/2026-12-20 00:00:00/)
    await button('近 24 小时').click()
    const widths = distribution?[390,320]:[1440,1024,800]
    for (const width of widths) await take('flow',width)
    await main.getByRole('link',{name:'夜间排查'}).click()
    const night = main.locator('[data-night="out1.p"]')
    await night.locator('[data-state="连续异常"]').first().waitFor()
    assert.equal(await night.locator('[data-state="连续异常"]').count(),4)
    assert.equal(await main.locator('[data-night="out3.p"] [data-state="缺测"]').count(),1)
    for (const width of widths) await take('night',width)
    assert.match(await csv(),/连续异常/)
    assert.equal(calls,5)
    await chooseField(main,'限值',{label:'固定功率'})
    await main.getByRole('alert').waitFor()
    await main.getByLabel('固定限值').fill('200')
    await main.getByText('已判定时段内无连续异常').waitFor()
    await chooseField(main,'限值',{label:'同期基线'})
    await chooseField(main,'持续',{label:'30 分钟'})
    await chooseField(main,'夜间开始',{label:'18:00'})
    await chooseField(main,'夜间结束',{label:'09:00'})
    assert.equal(await night.locator('.night-grid button').count(),30)
    await take('night-long',widths.at(-1))
    await night.locator('[data-state="连续异常"]').first().click()
    await chooseField(main,'复核半小时',{label:'04:00–04:30'})
    await main.locator('aside').getByText('未超限',{exact:true}).waitFor()
    await main.getByRole('link',{name:'能流分析'}).click()
    fail='all'
    await button('刷新').click()
    await main.getByText(/刷新失败/).waitFor()
    assert.ok(await button('导出 CSV').isDisabled())
    fail='out1.p'
    await button('刷新').click()
    await main.getByText('回路读取不全').waitFor()
    assert.equal(await main.locator('.sankey').count(),0)
    fail=''
    await button('刷新').click()
    await main.locator('.sankey').waitFor()
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('Energy flow and nights: two project profiles, signed directions, heat map, night policy, gaps, partial refresh and exports passed')
} finally {
  await browser?.close()
  await server.close()
}
