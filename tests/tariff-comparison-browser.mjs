import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

// Serve an isolated Vite build entirely through the test browser. No station or live sessions.
const dist = process.argv[2]
if (!dist) throw new Error('Pass the local Vite outDir')
const room = JSON.parse(await readFile('projects/power-room/project.json','utf8'))
const browser = await chromium.launch({ channel:'msedge', headless:true })
const now = Date.parse('2026-12-18T10:36:00+08:00')
const buttons = (page,name) => page.getByRole('button',{name,exact:true})
const screenshot = async (page,name) => {
  if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,name+'.png')})
}
const errors = []
try {
  for (const width of [1366,390]) {
    const distribution = width === 390
    const page = await browser.newPage({ viewport:{width,height:width === 390 ? 844 : 820},timezoneId:'America/Los_Angeles' })
    page.setDefaultTimeout(5000)
    page.on('pageerror',err=>errors.push(err.message))
    await page.addInitScript(mode => localStorage.setItem('huineng.appearance.v1',JSON.stringify({mode,shape:'flat',accent:'blue'})),width === 390 ? 'light' : 'dark')
    let fail = false
    await page.route('**/*',async route=>{
      const url = new URL(route.request().url())
      const path = url.pathname
      if (url.hostname !== 'localhost') return route.abort()
      if (!path.startsWith('/api/')) {
        const file = join(dist,path === '/' ? 'index.html' : decodeURIComponent(path))
        if (distribution && path === '/') {
          const body = (await readFile(file,'utf8')).replace(/<script id="project-modules"[^>]*>[\s\S]*?<\/script>/,
            '<script id="project-modules" type="application/json">' + JSON.stringify(room) + '</script>')
          return route.fulfill({body,contentType:'text/html'})
        }
        return route.fulfill({path:file}).catch(()=>route.abort())
      }
      if (path === '/api/session') return route.fulfill({json:distribution
        ? {mode:'authenticated',user:{id:'viewer',name:'分析员',permissions:['analysis.view'],administrator:false,siteScope:['@current-station']}}
        : {mode:'demo',user:null}})
      if (path === '/api/telemetry') return route.fulfill({json:{timestamp:now,scenario:'normal',points:['in1.p','out1.p'].map((id,i)=>({
        id,device:i?'动力回路':'1号进线',name:'有功功率',unit:'kW',time:now,value:75,quality:'good'
      }))}})
      if (path === '/api/history') {
        if (fail) return route.fulfill({status:503,json:{}})
        const point = url.searchParams.get('point')
        const hours = Number(url.searchParams.get('hours'))
        const count = hours === 24 ? 360 : 420
        const samples = Array.from({length:count+1},(_,i)=>({time:now-hours*3600000*(count-i)/count,value:i>40 && i<50 ? null : (point === 'in1.p' ? 150 : 80)+20*Math.sin(i/25)}))
        return route.fulfill({json:{source:'simulation',point,unit:'kW',samples}})
      }
      return route.fulfill({json:{events:[]}})
    })
    await page.goto('http://localhost/#/tariffs')
    if (distribution) assert.equal(JSON.parse(await page.locator('#project-modules').textContent()).profile,'distribution')
    const pageMain = page.locator('.tariffs-view')
    const click = name => buttons(pageMain,name).click()
    const bars = pageMain.locator('.bars button')
    await bars.first().waitFor()
    assert.equal(await bars.count(),25)
    assert.ok(await pageMain.evaluate(el=>el.scrollWidth<=el.clientWidth))
    await screenshot(page,'tariff-'+width)
    await bars.nth(5).click()
    assert.equal(await pageMain.locator('.tariff-data-table tbody th').count(),1)
    await pageMain.locator('.tariff-data-table tbody button').first().click()
    await pageMain.locator('.proof a').waitFor()
    await pageMain.getByRole('button',{name:/清除筛选/}).click()
    await click('缺测')
    assert.ok(await pageMain.locator('.tariff-data-table tbody th').count() < 5)
    await click('全部')
    await chooseField(pageMain,'费用回路','out1.p')
    await click('近 7 天')
    await pageMain.locator('.bars button').nth(7).waitFor()
    await click('差额')
    await click('电量')
    await click('编辑示例规则')
    const end = page.getByLabel('第 1 段结束')
    await end.fill('00:01')
    await click('保存规则')
    await page.getByRole('alert').waitFor()
    await end.fill('07:00')
    await page.getByLabel('峰价（元/kWh）',{exact:true}).fill('1.234')
    await click('保存规则')
    const station = await page.evaluate(()=>localStorage.getItem('huineng.tariffs.v1'))
    assert.deepEqual(JSON.parse(station).rates,{峰:1.234,平:.58,谷:.31})
    await click('电价方案')
    await click('添加日期规则')
    await click('分时')
    await chooseField(pageMain,'第 1 段类别','深谷')
    await page.getByLabel('深谷价（元/kWh）').fill('0.12')
    await screenshot(page,'editor-'+width)
    await click('当前方案')
    await click('添加日期规则')
    await chooseField(pageMain,'执行方式','range')
    await page.getByLabel('开始日期').fill('2026-12-15')
    await page.getByLabel('结束日期').fill('2026-12-16')
    await click('不分时')
    await page.getByLabel('全天价（元/kWh）').fill('0.4321')
    await click('保存方案')
    await page.getByText(/本机方案已保存/).waitFor()
    assert.equal(await page.evaluate(()=>localStorage.getItem('huineng.tariffs.v1')),station)
    await page.reload()
    await pageMain.getByText(/深谷.*0.12/).first().waitFor()
    await pageMain.locator('.tariff-data-table').getByText(/单一.*0.4321/).first().waitFor()
    await page.evaluate(()=>localStorage.setItem('huineng.tariffs.v1','{malformed'))
    await page.reload()
    await pageMain.getByText(/基础价读取失败/).waitFor()
    await pageMain.locator('.tariff-data-table').getByText(/单一.*0.4321/).first().waitFor()
    await page.evaluate(stored=>localStorage.setItem('huineng.tariffs.v1',stored),station)
    await page.reload()
    await pageMain.getByText(/深谷.*0.12/).first().waitFor()
    const [download] = await Promise.all([page.waitForEvent('download'),click('导出全量 CSV')])
    const csv = await readFile(await download.path(),'utf8')
    assert.match(csv,/深谷/)
    assert.match(csv,/历史样本/)
    fail = true
    await click('刷新数据')
    await pageMain.getByText(/刷新失败/).waitFor()
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('Tariffs · desktop, mobile, filters, dates, v1, CSV and stale snapshot passed')
} finally { await browser.close() }
