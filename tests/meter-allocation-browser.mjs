import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { chooseField } from './select-fields.mjs'

const server = await createServer({cacheDir:'node_modules/.vite-meter-allocation',
  server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[process.cwd()]}}})
const now = Date.parse('2026-12-21T12:00:00+08:00')
const first = Date.parse('2026-10-01T00:00:00+08:00')
const next = Date.parse('2026-11-01T00:00:00+08:00')
const last = Date.parse('2026-12-01T00:00:00+08:00')
const formal = {mode:'authenticated',user:{id:'reader',username:'reader',name:'只读',administrator:false,permissions:['analysis.view'],
  siteScope:['@current-station'],mustChangePassword:false}}
const meters = ['E-1','E-2','E-3'].map((id,i) => ({id, code:id, medium:'electricity', role:i?'branch':'supply',
  name:['进线总表','办公区','厂房'][i],serial:'ABC'+i,multiplier:1000,dailyLimit:5000}))
const book = {version:1,siteId:'@current-station',revision:4,meters,
  readings:meters.flatMap((m,i) => [first,next,last].map((at,j) => ({at,meterId:m.id,bottom:j*[100000,42000,35000][i],note:''}))),
  bills:[{id:'test',period:'2026-10',meterId:'E-1',medium:'electricity',usage:'100000000',rate:15000,amount:'15000',archivedAt:next+1}]}
const errors = []
let browser
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({channel:'msedge'})
  for (const account of [false,true]) {
    const page = await browser.newPage({viewport:{width:1440,height:970},timezoneId:'America/Los_Angeles',reducedMotion:'reduce'})
    page.setDefaultTimeout(8000)
    await page.clock.setFixedTime(now)
    page.on('pageerror',e => errors.push(e.message))
    let calls=0
    await page.route('**/api/**',route => {
      const {pathname} = new URL(route.request().url())
      if (route.request().method()!=='GET') errors.push('Unexpected write '+pathname)
      if (pathname==='/api/telemetry') return route.fulfill({json:{timestamp:now,points:[]}})
      if (pathname==='/api/session') return route.fulfill({json:account ? formal : {mode:'demo'}})
      if (pathname==='/api/metering') { calls++; return route.fulfill({json:book}) }
      return route.fulfill({json:{}})
    })
    await page.goto(origin+'#/metering?tab=allocation')
    const main=page.locator('main.metering-page')
    const button = name => main.getByRole('button',{name,exact:true})
    const root=main.locator('.allocation')
    await root.getByText('账期未归档').waitFor()
    await root.getByLabel('参考单价（元/kWh）').fill('1.01')
    await root.getByLabel('E-2 分户名称').fill('甲户')
    await root.getByLabel('E-3 分户名称').fill('乙户')
    await chooseField(root,'表差处理',{label:'计入公摊'})
    await chooseField(root,'分摊方式','weight')
    await root.getByRole('alert').filter({hasText:'请填写各户正权重'}).waitFor()
    assert.ok(await button('分户 CSV').isDisabled())
    await root.getByLabel('甲户 权重').fill('1')
    await root.getByLabel('乙户 权重').fill('3')
    await root.getByText(/尾差按余数/).waitFor()
    if (account) {
      const rows=await root.getByRole('region',{name:'分户明细'}).locator('tbody tr').allInnerTexts()
      assert.match(rows[0],/42.*5.75.*47.75.*48.23/s)
      assert.match(rows[1],/35.*17.25.*52.25.*52.77/s)
    }
    await root.getByLabel('E-3 公用').check()
    await root.getByLabel('E-2 公用').check()
    await root.getByText('至少保留一个分户',{exact:true}).first().waitFor()
    await root.getByLabel('E-2 公用').uncheck()
    assert.ok(await root.getByLabel('E-3 分户名称').isDisabled())
    await button('上个账期').click()
    await root.getByText(/归档账单 ·/).waitFor()
    assert.equal(await root.getByLabel('参考单价（元/kWh）').count(),0)
    await root.getByLabel('E-2 分户名称').fill('厂区一')
    if (!account) {
      await button('水').click()
      await root.getByLabel('W-2 分户名称').fill('厂区一')
      await button('气').click()
      await root.getByLabel('G-2 分户名称').fill('厂区一')
      for (const [name, prefix, unit] of [['蒸汽','S','t'],['冷量','C','kWh'],['压缩空气','A','Nm³']]) {
        await button(name).click()
        await root.getByLabel(prefix+'-2 分户名称').fill('厂区一')
        assert.equal(await root.locator('dt').first().innerText(), '总表 / '+unit)
      }
      await button('电').click()
      assert.equal(await root.getByLabel('E-2 分户名称').inputValue(),'厂区一')
    }
    const captured = page.waitForEvent('download')
    await button('汇总 CSV').click()
    const csv=await readFile(await (await captured).path(),'utf8')
    assert.match(csv,/2026-10.*厂区一.*总计/s)
    if (account) assert.match(csv,/总计（元）","150"/)
    else assert.match(csv,/电费（元）.*水费（元）.*气费（元）.*蒸汽费（元）.*冷量费（元）.*压缩空气费（元）/s)
    for (const width of [1440,800,390,320]) {
      await page.setViewportSize({width,height:970})
      await page.waitForTimeout(80)
      const dir=process.env.HUINENG_TEST_SCREENSHOTS
      if (dir && !account) await page.screenshot({path:join(dir,'allocation-'+width+'.png')})
      const overflow = await main.evaluate(el => [document.documentElement,el,...el.querySelectorAll('.business-surface,.allocation,.metering-tools')]
        .filter(n => n.clientWidth && n.scrollWidth > n.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth]))
      assert.deepEqual(overflow,[], 'width '+width)
    }
    assert.equal(calls, account ? 1 : 0)
    await button('账单归档').click()
    await main.getByRole('region',{name:'账单归档表'}).waitFor()
    if (account) assert.equal(await button('生成账单').count(),0)
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('Allocation: no writes, existing bills, weights, common areas, cross-resource totals, CSV and mobile layouts passed.')
} finally {
  await browser?.close()
  await server.close()
}
