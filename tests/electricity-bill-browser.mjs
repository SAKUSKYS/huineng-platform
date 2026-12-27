import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { planningStation } from './planning-browser-fixture.mjs'
import { command } from './customer-tools.mjs'
import { chooseField } from './select-fields.mjs'

const station = await planningStation()
const url = station.url
const credentials = {username:'charge.analyst',password:randomUUID()+'X2!'}
const errors = []
const click = (p,name) => p.getByRole('button',{name,exact:true}).click()
const field = (p,name) => p.getByLabel(name,{exact:true})
const fill = (p,name,value) => field(p,name).fill(value)
const root = p => p.locator('main.tariffs-view .bill')
const load = (p,text) => root(p).locator('.bill-bar [role="status"]').filter({hasText:text}).waitFor()
const total = p => root(p).locator('[data-test="bill-total"]').innerText()
let browser
try {
  browser = await chromium.launch({channel:'msedge',headless:true})
  const user = await browser.newContext({viewport:{width:1440,height:980},timezoneId:'America/Los_Angeles',reducedMotion:'reduce'})
  const account = await command(user,url,'/api/session/setup',{...credentials,name:'电费复核'},null)
  const book = () => user.request.get(url+'api/metering').then(r=>r.json())
  const {siteId} = await book()
  let revision = 0
  const record = (path,body) => command(user,url,'/api/metering/'+path,{siteId,revision:revision++,...body},account)
  await record('meters',{medium:'electricity',name:'配电总表',serial:'E-1',multiplier:1000,dailyLimit:5000})
  for (const [month,bottom] of [['08',1000000],['09',1100000]])
    await record('readings',{meterId:'E-1',at:Date.parse('2026-'+month+'-01T00:00:00+08:00'),bottom,confirmed:false,note:''})
  await record('bills',{meterId:'E-1',period:'2026-08',rate:7500})
  const target = url+'#/tariffs?view=bill&month=2026-09&point=in1.p'
  const page = async () => {
    const p = await user.newPage()
    p.setDefaultTimeout(8000)
    p.on('pageerror',e=>errors.push(e.message))
    await p.goto(target)
    return p
  }
  const a = await page()
  await load(a,'新底稿')
  await click(a,'上一账期')
  await click(a,'核对总表归档')
  await click(a,'按单一价带入（电量保留三位）')
  assert.equal(await total(a),'75.00')
  await click(a,'下一账期')
  await click(a,'放弃修改')
  await load(a,'新底稿')
  assert.equal((await book()).revision,revision)
  for (const [name,input] of [['峰电量','1000'],['峰单价','1.03451'],['谷电量','2000'],['谷单价','0.240005']])
    await fill(a,name,input)
  await click(a,'合同需量')
  for (const [name,input] of Object.entries({
    计费容量:'200',容量单价:'19.8',月最大需量:'110',需量单价:'30',合同需量:'100',宽限比例:'5',超限倍率:'2',
    线损:'0.005',输配:'0.11',系统运行:'0.028',基金及附加:'0.015',力调基数:'5000',力调比例:'-0.5',其他调整:'-12.12',账单应付:'5251.4',
  })) await fill(a,name,input)
  assert.equal(await total(a),'5,251.40')
  assert.equal(await root(a).locator('dd.match').innerText(),'0.00')
  await root(a).locator('summary').click()
  await click(a,'分时对比')
  await click(a,'继续编辑')
  await click(a,'保存底稿')
  await load(a,'V1')
  for (const width of [1440,1024,800,390,320]) {
    await a.setViewportSize({width,height:940})
    await a.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
    const bad = await a.locator('main.tariffs-view,.bill,.bill-layout,.bill .business-surface,.bill fieldset,.bill .headline').evaluateAll(els=>
      els.filter(el=>el.scrollWidth>el.clientWidth+1 || el.getBoundingClientRect().right>innerWidth+1).map(el=>el.className))
    assert.deepEqual(bad,[],String(width)+' '+bad)
    if (process.env.HUINENG_TEST_SCREENSHOTS) {
      await a.locator('main.tariffs-view').evaluate(el=>el.scrollTop=0)
      await a.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,'bill-'+width+'.png')})
    }
  }
  await a.setViewportSize({width:1366,height:860})
  const b = await page()
  await load(b,'V1')
  assert.equal(await total(b),'5,251.40')
  await fill(b,'其他调整','-12.11')
  await click(b,'保存底稿')
  await load(b,'V2')
  await fill(a,'其他调整','-12.13')
  await click(a,'保存底稿')
  await root(a).getByText(/其他终端已更新/).waitFor()
  assert.equal(await total(a),'5,251.39')
  assert.equal(await field(a,'其他调整').inputValue(),'-12.13')
  const capture = a.waitForEvent('download')
  await click(a,'导出复核表')
  const csv = await readFile(await (await capture).path(),'utf8')
  assert.match(csv,/2026-09.*待复核[\s\S]+5251.39/)
  await click(a,'重读底稿')
  await click(a,'放弃修改')
  await load(a,'V2')
  assert.equal(await total(a),'5,251.41')
  await click(a,'下一账期')
  await click(a,'沿用上月单价与合同')
  assert.equal(await field(a,'月最大需量').inputValue(),'')
  assert.equal(await field(a,'账单应付').inputValue(),'')
  await fill(a,'峰电量','1200')
  await fill(a,'谷电量','2000')
  await fill(a,'月最大需量','110')
  await root(a).getByText('电量及分时结构').waitFor()
  await click(a,'保存底稿')
  await load(a,'V1')
  await click(a,'年度台账')
  const year = a.locator('main.tariffs-view .year')
  await year.getByText('已录 2 / 12 月').waitFor()
  await year.getByText(/可比 2 \/ 2 月/).waitFor()
  await click(a,'仅看差异 1')
  assert.equal(await year.locator('tbody tr').count(),1)
  const annual = a.waitForEvent('download')
  await click(a,'导出年度台账')
  const report = await readFile(await (await annual).path(),'utf8')
  assert.match(report,/2026-09 \/ 2026-10/)
  await a.setViewportSize({width:320,height:900})
  await a.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
  assert.ok(await year.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  if (process.env.HUINENG_TEST_SCREENSHOTS) await a.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,'year-320.png')})
  await a.setViewportSize({width:1440,height:940})
  if (process.env.HUINENG_TEST_SCREENSHOTS) await a.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,'year-1440.png')})
  await click(a,'上年')
  await year.getByText('已录 0 / 12 月').waitFor()
  assert.equal(await year.locator('tbody tr').count(),0)
  await click(a,'下年')
  await year.getByText('已录 2 / 12 月').waitFor()
  await click(a,'2026-10 月度账单')
  await load(a,'V1')
  await chooseField(a,'费用回路','out1.p')
  await load(a,'新底稿')
  assert.equal(await field(a,'峰电量').inputValue(),'')
  await click(a,'分时对比')
  await a.locator('.tariff-overview').waitFor()
  assert.deepEqual(errors,[])
  console.log('Bills: archived meter, authenticated save, conflict, annual register & CSV, carry-over, circuit isolation, five widths OK')
} finally {
  await browser?.close()
  await station.close()
}
