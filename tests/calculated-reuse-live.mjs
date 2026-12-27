// Run against an enterprise build and a temporary authenticated station. No project data is modified.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { planningStation } from './planning-browser-fixture.mjs'

const site = await planningStation()
const screenshots = process.env.HUINENG_TEST_SCREENSHOTS
let browser
try {
  if (screenshots) await mkdir(screenshots,{recursive:true})
  browser = await chromium.launch({channel:'msedge'})
  const context = await browser.newContext({ reducedMotion:'reduce', viewport:{width:1440,height:920} })
  const origin = new URL(site.url).origin
  const auth = await context.request.post(site.url+'api/session/setup', {
    headers:{Origin:origin},data:{username:'calc-review',name:'值班长',password:randomUUID()},
  })
  assert.equal(auth.status(),200)
  const headers = {Origin:origin,'X-CSRF-Token':(await auth.json()).csrfToken}
  async function write(data) {
    const response = await context.request.post(site.url+'api/calculated-points',{headers,data})
    assert.equal(response.status(),200,await response.text())
    return response.json()
  }
  const first = (await write({action:'save',id:null,version:0,name:'进线功率差',formula:'[in1.p] - [out1.p]'})).items[0]
  await write({action:'save',id:null,version:0,name:'分支电流均值',formula:'([out2.ia]+[out2.ib]+[out2.ic])/3'})
  await write({action:'save',id:null,version:0,name:'备用回路分摊',formula:'[in1.p] / [out4.p]'})
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const errors = [], wrong = []
  let mode = '', details = 0
  page.on('pageerror',err=>errors.push(err.message))
  page.on('request',req=>{
    const url = new URL(req.url())
    if (!url.pathname.startsWith('/api/')) return
    if (url.pathname === '/api/calculated-points') {
      if (req.method() !== 'GET') wrong.push(req.method())
      if (url.search) details++
    } else if (req.url().includes('calc-') || req.postData()?.includes('calc-')) wrong.push(url.pathname)
  })
  await page.route('**/api/calculated-points*',async route=>{
    if (mode === 'down') return route.fulfill({status:503,json:{error:'服务不可用'}})
    if (mode === 'revoked') return route.fulfill({status:403,json:{error:'无权访问'}})
    if (mode === 'no-history' && !new URL(route.request().url()).search) {
      const response = await route.fetch()
      return route.fulfill({response,json:{...await response.json(),canHistory:false}})
    }
    await route.continue()
  })
  const btn = name => page.getByRole('button',{name,exact:true})
  const take = async name => {
    await page.waitForTimeout(180)
    const overflows = await page.evaluate(()=>[document.documentElement,
      ...document.querySelectorAll('.calc-read,.cr-tools,.cr-cards article,.twin-header,.trend-heading,.board-strip,.energy-view,.cr-detail')]
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+2)
      .map(e=>[e.className,e.clientWidth,e.scrollWidth]))
    assert.deepEqual(overflows,[],name)
    if (screenshots) await page.screenshot({path:screenshots+'/calc-'+name+'.png'})
  }
  const exportFile = async name => {
    const [file] = await Promise.all([page.waitForEvent('download'),btn(name).click()])
    return readFile(await file.path())
  }
  await page.goto(site.url+'#/history?view=calculated&calc='+first.id)
  await page.locator('.cr-plot [data-series]').waitFor()
  assert.match(await page.locator('.cr-info').innerText(),/qa-edge/)
  await page.locator('.cr-stats button').first().click()
  await take('history')
  assert.match((await exportFile('导出 CSV')).toString(),/进线功率差/)
  await page.getByLabel('查找虚拟测点').fill('电流')
  await page.locator('.cr-index mark').waitFor()
  await page.locator('.cr-index button').first().click()
  assert.match(await page.locator('.cr-title').innerText(),/分支电流均值/)
  await page.getByLabel('查找虚拟测点').fill('')
  await page.setViewportSize({width:390,height:844})
  await take('history-mobile')
  mode='no-history'
  await btn('刷新虚拟测点').click()
  await page.getByText('无虚拟测点历史权限').waitFor()
  assert.equal(await page.locator('.cr-plot').count(),0)
  const before = details
  await btn('刷新虚拟测点').click()
  await page.waitForTimeout(250)
  assert.equal(details,before)
  mode=''
  await page.goto(site.url+'#/reports?view=calculated')
  await page.locator('.cr-list tbody tr').first().waitFor()
  await take('report-mobile')
  await page.setViewportSize({width:1440,height:920})
  await take('report')
  assert.equal((await exportFile('导出 PDF')).subarray(0,4).toString(),'%PDF')
  await page.getByLabel('仅失效').check()
  const invalid = (await exportFile('导出 CSV')).toString()
  assert.match(invalid,/备用回路分摊/)
  assert.doesNotMatch(invalid,/进线功率差/)
  await page.getByLabel('仅失效').uncheck()
  mode='down'
  await btn('更新快照').click()
  await page.locator('.calc-report [role=alert]').waitFor()
  assert.match(await page.locator('.cr-list tbody').innerText(),/连接中断/)
  assert.ok(await btn('导出 CSV').isDisabled())
  mode='revoked'
  await btn('更新快照').click()
  await page.getByText('无虚拟测点查看权限').waitFor()
  assert.equal(await page.locator('.cr-list').count(),0)
  mode=''
  await page.goto(site.url+'#/my-dashboard')
  await btn('虚拟测点').click()
  const firstCard = page.locator('.cr-board article').filter({hasText:'进线功率差'})
  await firstCard.getByText('固定',{exact:true}).click()
  await page.locator('.cr-board').getByText('完成',{exact:true}).click()
  await page.reload()
  await firstCard.waitFor()
  assert.equal(await page.locator('.cr-board article').count(),1)
  const boards = page.locator('.board-selector button')
  await boards.nth(1).click()
  assert.equal(await page.locator('.cr-board article').count(),0)
  await boards.first().click()
  await firstCard.waitFor()
  await take('dashboard')
  await page.setViewportSize({width:390,height:844})
  await btn('虚拟测点').click()
  await take('dashboard-mobile')
  await page.goto(site.url+'#/twin?device=out1')
  await page.locator('.twin-calc').click()
  const twin = page.locator('.cr-twin')
  await twin.getByText('进线功率差',{exact:true}).waitFor()
  assert.equal(await twin.locator('article').count(),1)
  assert.ok(await twin.evaluate(el=>el.getBoundingClientRect().top < window.innerHeight-100))
  await take('twin-mobile')
  await page.setViewportSize({width:1440,height:920})
  await twin.locator('button[title="in1.p"]').click()
  await page.waitForURL(/point=in1.p/)
  await take('twin')
  await twin.getByText('当前设备').click()
  assert.equal(await twin.locator('article').count(),3)
  assert.match(await twin.locator('button[title="out4.p"]').innerText(),/0 kW/)
  await btn('虚拟测点').click()
  await page.locator('.twin-readings:not(.cr-twin)').waitFor()
  await write({action:'delete',id:first.id,version:first.version})
  await page.goto(site.url+'#/my-dashboard')
  await page.getByText(/项已删除或不可见/).waitFor()
  assert.equal(await page.locator('.cr-board article').count(),0)
  await btn('虚拟测点').click()
  await btn('清理失效固定项').click()
  await page.locator('.cr-board').getByText('完成',{exact:true}).click()
  assert.equal(await page.locator('.cr-board').count(),0)
  // Legacy standalone stations publish no delivery descriptor or receiver-backed catalog.
  await page.goto('about:blank')
  let requests = 0
  await page.route('**/api/telemetry*',async route=>{
    const response = await route.fetch()
    const telemetry = await response.json()
    delete telemetry.delivery
    await route.fulfill({response,json:telemetry})
  })
  page.on('request',req=>{ if (req.url().includes('/api/calculated-points')) requests++ })
  await page.goto(site.url+'#/points?tab=calculated')
  await page.locator('.point-table tbody tr').first().waitFor()
  assert.equal(await page.locator('.calculated-link').count(),0)
  for (const [route,selector] of [['history','.trend-workspace'],['reports','.report-view-tabs'],['twin','.twin-readings'],['my-dashboard','.board-strip']]) {
    await page.goto(site.url+'#/'+route+'?view=calculated')
    await page.locator(selector).first().waitFor()
    assert.equal(await page.locator('.calc-read,.board-calculated,.twin-calc').count(),0)
    assert.equal(await page.locator('.report-view-tabs,.trend-heading').getByText('虚拟测点').count(),0)
  }
  assert.equal(requests,0)
  assert.deepEqual(wrong,[])
  assert.deepEqual(errors,[])
  console.log('Virtual readings passed · dashboard pins, history, PDF / CSV, twin sources, revocation and mobile layout')
} finally {
  await browser?.close()
  await site.close()
}
