// Standalone Vite, all API traffic stays within the browser test.
import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { verifyQuality } from './history-quality-browser.mjs'

const server = await createServer({
  configFile: false, root: 'projects/enterprise-demo', publicDir: '../../public', plugins: [vue()],
  cacheDir: '../../node_modules/.vite-statistics', optimizeDeps: { entries: ['index.html'] },
  server: { host: '127.0.0.1', port: 19649, strictPort: true, hmr: false, watch: null, fs: { allow: [process.cwd()] } },
})
const day = 86_400_000
const midnight = Date.parse('2026-12-27T00:00:00+08:00')
const generatedAt = midnight + 8 * 3_600_000 + 100
const columns = { count:0, backfillCount:0, min:null, max:null, avg:null, firstAt:null, lastAt:null, minAt:null, maxAt:null }
function snapshot(params, empty, sparse) {
  const days = Number(params.get('days'))
  const elapsed = params.get('date') ? Date.parse(params.get('date') + 'T00:00:00+08:00') : midnight
  const stepMs = days === 1 ? 60_000 : days > 30 ? day : 3_600_000
  const point = params.get('point')
  const start = elapsed - (days - 1) * day + Number(params.get('hour')) * 3600000
  const end = Math.min(params.has('hour') ? start + 3600000 : elapsed + day, generatedAt + 1)
  const buckets = Array.from({length:Math.ceil((end-start)/stepMs)}, (_,i) => {
    const time = start + i * stepMs
    if (empty || i % 7 === 1 || (sparse && time < end - stepMs * 4)) return { ...columns, time }
    const avg = Math.round(Math.sin(i/9)*10 + 30)
    return { time, count:2, avg, min:avg-3, max:avg+3, firstAt:time, minAt:time, maxAt:time+1, lastAt:time+1,
      backfillCount:i===2 ? 1 : 0 }
  })
  const values = buckets.filter(b=>b.count)
  const min = values.reduce((a,b)=>a.min<=b.min?a:b,values[0])
  const max = values.reduce((a,b)=>a.max>=b.max?a:b,values[0])
  const summary = !values.length ? columns : {
    avg: values.reduce((sum,b)=>sum+b.avg,0)/values.length, min:min.min, max:max.max,
    minAt:min.minAt, maxAt:max.maxAt, firstAt:values[0].firstAt, lastAt:values.at(-1).lastAt,
    count:values.length*2, backfillCount:1,
  }
  return {point, days, unit:point==='in1.i'?'A':'kW', stepMs, start, end, generatedAt, stale:true,
    lastReceivedAt:generatedAt-120000, source:'ingest', gatewayId:'station-gateway', summary, buckets}
}

let browser
try {
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
    ? { executablePath:process.env.HUINENG_TEST_BROWSER } : { channel:'msedge' })
  const page = await browser.newPage({ viewport:{width:1440,height:910}, reducedMotion:'reduce', timezoneId:'America/New_York' })
  const errors = [], calls = []
  let status = 200, empty = false, sparse = false, historyCalls = 0
  let storage
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/api/session') return route.fulfill({json:{mode:'demo', user:null}})
    if (url.pathname === '/api/alarms') return route.fulfill({json:{source:'ingest',events:[]}})
    if (url.pathname === '/api/telemetry') return route.fulfill({json:{source:'ingest',timestamp:Date.now(),
      points:[['in1.p','有功功率','kW'],['in1.i','进线电流','A']].map(([id,name,unit])=>({
        id, name, unit, value: 12, time: Date.now(), device:'1号进线', quality:'good' }))}})
    if (url.pathname === '/api/history-statistics') {
      calls.push(url.searchParams)
      return route.fulfill({status,json:status===200?{...snapshot(url.searchParams,empty,sparse), storage}:{}})
    }
    if (url.pathname === '/api/history') {
      ++historyCalls
      return route.fulfill({json:{point:url.searchParams.get('point'),unit:'A',source:'ingest',samples:[]}})
    }
    return route.fulfill({status:404,json:{}})
  })
  const panel = page.getByRole('region',{ name:'历史统计' })
  const button = name => panel.getByRole('button',{ name,exact:true })
  const dateInput = panel.locator('input[type=date]')
  const show = (name) => panel.getByText(name).first().waitFor()
  const open = suffix => page.goto(origin + suffix + '#/history?view=statistics&point=in1.p&days=30')
  await open('')
  await show('小时明细')
  assert.equal(historyCalls,0)
  assert.equal(calls.length,1)
  assert.equal(await dateInput.inputValue(),'2026-12-27')
  assert.match(await panel.innerText(),/采集已失效.*2026-12-27 07:58:00/)
  assert.equal(await panel.locator('[data-series]').count(),3)
  assert.ok(Number(await panel.locator('[data-series=avg]').first().getAttribute('data-gap-count'))>0)
  assert.ok(await panel.locator('.backfill-band').count())
  const readPath = panel.getByRole('group',{name:'统计查询来源'})
  assert.equal(await readPath.count(),0)
  async function checkRead(next, expected) {
    storage = next
    await button('刷新').click()
    await panel.getByText(expected,{exact:true}).waitFor()
    assert.equal(await readPath.innerText(),expected)
    assert.equal(await readPath.evaluate(el=>el.classList.contains('warn')),next.state==='fallback')
    assert.match(await panel.innerText(),/station-gateway/)
    assert.match(await panel.innerText(),/采集已失效.*2026-12-27 07:58:00/)
  }
  await checkRead({mode:'local',servedBy:'sqlite',state:'local'},'SQLite')
  await checkRead({mode:'compare',servedBy:'sqlite',state:'matched'},'SQLite · 双库一致')
  await checkRead({mode:'prefer',servedBy:'mysql',state:'matched'},'MySQL · 双库一致')
  await checkRead({mode:'compare',servedBy:'sqlite',state:'fallback',reason:'timeout'},'SQLite · 副本查询超时')
  for (const [reason,message] of Object.entries({
    lag:'副本同步滞后', unavailable:'副本不可用', identity:'副本归属不符', unverified:'副本尚未核对',
    busy:'查询繁忙', configuration:'查询配置异常', timeout:'副本查询超时', mismatch:'双库数据不一致',
  })) {
    await checkRead({mode:'prefer',servedBy:'sqlite',state:'fallback',reason},'已回退 SQLite · '+message)
  }
  for (const width of [1440,1140,880,720,390,320]) {
    await page.setViewportSize({width,height:850})
    const overflow = await panel.evaluate(async target=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      return Math.max(...[target,target.closest('main'),document.documentElement,...target.querySelectorAll('.stat-bar, .stat-tools, .stat-context, .read-path, .metrics')]
        .map(e=>e.scrollWidth-e.clientWidth))
    })
    assert.ok(overflow<=1, width+'px layout overflow '+overflow)
    if (process.argv.includes('--capture')) {
      await mkdir('.qa/history-statistics',{recursive:true})
      await page.screenshot({path:'.qa/history-statistics/'+width+'.png'})
    }
  }
  await button('下一页').click()
  await button('上一页').click()
  await button('含补传').click()
  assert.equal(await panel.locator('tbody tr').count(),1)
  const [download] = await Promise.all([page.waitForEvent('download'),button('导出 CSV').click()])
  const csv = await readFile(await download.path(),'utf8')
  assert.match(csv,/station-gateway.*含补传/)
  assert.equal(csv.trim().split('\n').length,2)
  storage = {mode:'prefer',servedBy:'mysql',state:'matched'}
  await panel.getByRole('button',{name:/查看当日分钟统计/}).click()
  await show('分钟明细')
  assert.equal(await readPath.innerText(),'MySQL · 双库一致')
  assert.equal(calls.at(-1).get('date'),'2026-11-28')
  assert.equal(calls.at(-1).get('days'),'1')
  await page.goBack()
  await show('小时明细')
  await button('365 天').click()
  await show('日明细')
  assert.equal(calls.at(-1).get('days'),'365')
  await dateInput.fill('2026-12-20')
  await panel.getByText(/2025-12-21 至 2026-12-20/).waitFor()
  await page.getByRole('button',{name:/进线电流/}).click()
  await panel.locator('.metrics').waitFor()
  assert.equal(calls.at(-1).get('point'),'in1.i')
  assert.equal(calls.at(-1).get('date'),'2026-12-20')
  status = 503
  await button('刷新').click()
  await show('刷新失败 · 保留上次统计')
  assert.equal(await readPath.innerText(),'上次查询 MySQL · 双库一致')
  assert.ok(await panel.locator('.metrics').isVisible())
  status = 409
  await button('刷新').click()
  await show('本站尚未启用历史统计')
  assert.equal(await panel.locator('.metrics').count(),0)
  assert.equal(await readPath.count(),0)
  status = 200
  empty = true
  await button('刷新').click()
  await show('所选时段暂无有效样本')
  await button('有记录').click()
  await show('没有符合条件的时段')
  assert.ok(await button('导出 CSV').isDisabled())
  empty = false
  sparse = true
  await button('1 天').click()
  await button('显示完整时段').waitFor()
  const gaps = () => panel.locator('[data-series=avg]').first().getAttribute('data-gap-count').then(Number)
  assert.ok(await gaps() < 6)
  await button('显示完整时段').click()
  assert.ok(await gaps() > 100)
  await button('聚焦有记录时段').click()
  assert.ok(await gaps() < 6)
  assert.equal(historyCalls,0)
  await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/history'),
    page.getByRole('button',{name:'采样曲线'}).click()])
  assert.equal(historyCalls,1)
  sparse = false
  // A shared link must restore the cursor in site time, including minute zero.
  const hourly = origin + '/#/history?view=statistics&date=2026-12-27&point=in1.p&days=1&hour=0'
  const pinned = panel.locator('tr[aria-current=time]')
  await page.goto(hourly + '&minute=70')
  await show('分钟明细')
  assert.equal(await pinned.count(),0)
  await page.goto(hourly + '&minute=0')
  assert.match(await pinned.innerText(), /00:00/)
  assert.ok(await button('上一分钟').isDisabled())
  await button('下一分钟').click()
  assert.match(await pinned.innerText(), /00:01.*无记录/)
  await button('下一分钟').click()
  assert.match(await pinned.innerText(), /00:02/)
  await button('含补传').click()
  assert.match(await pinned.innerText(), /00:02/)
  await button('下一分钟').click()
  assert.match(await pinned.innerText(), /00:03/)
  assert.equal(await button('全部').getAttribute('aria-pressed'),'true')
  await page.reload()
  assert.match(await pinned.innerText(), /00:03/)
  await page.getByRole('button',{name:/进线电流/}).click()
  await panel.locator('.metrics').waitFor()
  assert.equal(calls.at(-1).get('point'),'in1.i')
  assert.equal(await pinned.count(),0)
  assert.doesNotMatch(page.url(),/minute=/)
  await verifyQuality(page,origin,midnight,generatedAt,calls)
  assert.deepEqual(errors,[])
  console.log('History statistics: read routing, fallback, date ranges, filters, gaps, late readings, CSV, drilldown, stale, offline and 320–1440px passed')
} finally {
  await browser?.close()
  await server.close()
}
