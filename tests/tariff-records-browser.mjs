import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { planningStation } from './planning-browser-fixture.mjs'
import { command } from './customer-tools.mjs'
import { chooseField } from './select-fields.mjs'

// Each run has its own gateway, HTTP station, accounts, monitoring history and database.
const station = await planningStation()
const { url } = station
const target = url + '#/tariffs'
const api = '**/api/analysis/tariffs'
const credentials = {username:'tariff-user', password:randomUUID() + 'Xp!'}
const main = page => page.locator('main.tariffs-view')
const dialog = page => page.getByRole('dialog')
const button = (page,name) => page.getByRole('button',{name,exact:true})
const click = (page,name) => button(page,name).click()
const peak = page => page.getByLabel('峰价（元/kWh）',{exact:true})
const version = (page,n) => main(page).locator('.energy-source').filter({hasText:n ? 'V'+n : '默认价'}).waitFor()
const legacy = page => page.evaluate(() => Object.entries(localStorage).filter(([k]) =>
  k === 'huineng.tariffs.v1' || k.startsWith('huineng.tariffComparison.v1/')).sort())
const errors = []
const posts = []
let browser
async function openPage(width) {
  const page = await browser.newPage({viewport:{width,height:840}, reducedMotion:'reduce'})
  page.setDefaultTimeout(8000)
  page.on('pageerror', e => errors.push(String(e)))
  page.on('request', req => {
    if (req.method() === 'POST' && req.url() === url+'api/analysis/tariffs') posts.push(req.postDataJSON())
  })
  return page
}
async function signIn(page,setup = false) {
  return command(page.context(),url,setup ? '/api/session/setup' : '/api/session/login',
    setup ? {...credentials,name:'电费核算员'} : credentials)
}
async function fits(locator) {
  assert.ok(await locator.evaluate(el => el.scrollWidth <= el.clientWidth+1 && el.getBoundingClientRect().right <= innerWidth+1))
}
try {
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ?
    {executablePath:process.env.HUINENG_TEST_BROWSER} : {channel:'msedge'})
  const a = await openPage(1366)
  const b = await openPage(390)
  await a.goto(target)
  await click(a,'编辑基础规则')
  await peak(a).fill('1.234')
  await click(a,'保存规则')
  await click(a,'电价方案')
  await a.getByLabel('规则名',{exact:true}).fill('本机备选方案A')
  await a.getByLabel('全天价（元/kWh）').fill('0.456')
  await click(a,'保存方案')
  await main(a).getByText(/本机方案已保存/).waitFor()
  assert.equal((await legacy(a)).length,2)
  const owner = await signIn(a,true)
  const id = owner.user.id
  const reader = {username:'price.reader', password:randomUUID()+'Xp!'}
  await command(a.context(),url,'/api/accounts',{...reader,name:'电费复核员',groupId:'viewer',
    grants:[],denials:[],siteScope:['@current-station']},owner)
  await a.reload()
  await version(a,0)
  // Only the shared base price is discoverable. A different user's comparison is private.
  await click(a,'选择迁入')
  assert.equal(await a.getByLabel('迁入电价方案').count(),0)
  await click(a,'取消')
  // Seed this account's pre-upgrade comparison using the real local-only schema.
  await a.evaluate(id => {
    const [k,v] = Object.entries(localStorage).find(([key]) => key.startsWith('huineng.tariffComparison.v1/'))
    localStorage.setItem(k.replace('"demo",null','"authenticated",'+JSON.stringify(id)),v)
  },id)
  const originals = await legacy(a)
  assert.equal(originals.length,3)
  await a.reload()
  await version(a,0)
  await click(a,'编辑基础规则')
  assert.equal(await peak(a).inputValue(),'0.86')
  await click(a,'取消')
  await click(a,'选择迁入')
  assert.ok(await button(a,'确认迁入').isDisabled())
  assert.equal(posts.length,0)
  await a.getByLabel('迁入基础价').check()
  await click(a,'确认迁入')
  await version(a,1)
  assert.equal(posts[0].value.book,null)
  await click(a,'选择迁入')
  assert.equal(await a.getByLabel('迁入基础价').count(),0)
  await a.getByLabel('迁入电价方案').check()
  await click(a,'确认迁入')
  await version(a,2)
  assert.equal(posts[1].value.plan.rates.峰,1.234)
  assert.equal(await button(a,'选择迁入').count(),0)
  assert.equal((await signIn(b)).user.id,id)
  await b.goto(target)
  await version(b,2)
  await fits(main(b))
  await click(b,'电价方案')
  await fits(dialog(b))
  assert.equal(await b.getByLabel('规则名',{exact:true}).inputValue(),'本机备选方案A')
  await click(b,'取消')
  await Promise.all([a,b].map(page=>click(page,'编辑基础规则')))
  assert.equal(await peak(b).inputValue(),'1.234')
  await fits(dialog(b))
  await peak(a).fill('10001')
  await click(a,'保存规则')
  await dialog(a).getByText(/单价上限/).waitFor()
  assert.equal(posts.length,2)
  await peak(a).fill('1.5')
  await click(a,'保存规则')
  await version(a,3)
  assert.deepEqual(posts[2].value.book,posts[1].value.book)
  await peak(b).fill('1.6')
  await click(b,'保存规则')
  await dialog(b).getByText(/其他终端已更新/).waitFor()
  assert.equal(await peak(b).inputValue(),'1.6')
  assert.equal(await button(b,'保存规则').count(),0)
  await click(b,'放弃修改并重载')
  await version(b,3)
  await click(b,'编辑基础规则')
  assert.equal(await peak(b).inputValue(),'1.5')
  await click(b,'取消')
  // A failed refresh preserves the known value. An initial read failure cannot enable fallback writes.
  const unavailable = route => route.fulfill({status:503,json:{error:'不可用'}})
  await b.route(api,unavailable,{times:1})
  await click(b,'刷新数据')
  await main(b).getByText(/保留上次电价/).waitFor()
  await version(b,3)
  assert.ok(await button(b,'编辑基础规则').isDisabled())
  await click(b,'重新读取')
  await version(b,3)
  await a.route(api,unavailable,{times:1})
  await a.reload()
  await main(a).getByText(/暂不试算/).waitFor()
  assert.equal(await button(a,'选择迁入').count(),0)
  assert.ok(await button(a,'电价方案').isDisabled())
  await click(a,'重新读取')
  await version(a,3)
  // A corrupt comparison must not be overwritten while saving its associated base rate.
  await a.route(api,async route=>{
    const response = await route.fetch()
    const json = await response.json()
    json.value.book.alternative = []
    await route.fulfill({response,json})
  },{times:1})
  await a.reload()
  await main(a).getByText(/暂不试算/).waitFor()
  assert.ok(await button(a,'编辑基础规则').isDisabled())
  await click(a,'重新读取')
  await version(a,3)
  // Commit a price change but lose the reply. The editor must not offer a blind retry.
  await b.route(api,async route=>{
    assert.ok((await route.fetch()).ok())
    await route.abort('failed')
  },{times:1})
  await click(b,'电价方案')
  await b.getByLabel('全天价（元/kWh）').fill('0.52')
  await click(b,'添加日期规则')
  await chooseField(dialog(b),'执行方式','range')
  await b.getByLabel('结束日期').fill('2030-12-31')
  await chooseField(dialog(b),'执行方式','date')
  await b.getByLabel('规则名',{exact:true}).fill('本机备选方案Ａ')
  await click(b,'保存方案')
  await dialog(b).getByText(/规则名称重复/).waitFor()
  await b.getByLabel('规则名',{exact:true}).fill('调休日')
  await click(b,'保存方案')
  await dialog(b).getByText(/保存结果待核对/).waitFor()
  assert.equal(await button(b,'保存方案').count(),0)
  await click(b,'放弃修改并重载')
  await version(b,4)
  assert.equal(posts.at(-1).value.book.alternative[1].to,'')
  await click(b,'电价方案')
  assert.equal(await b.getByLabel('全天价（元/kWh）').inputValue(),'0.52')
  await click(b,'取消')
  assert.deepEqual(await legacy(a),originals)
  assert.deepEqual(await legacy(b),[])
  // SSO is view-only, including dates and per-band inspection.
  await a.route('**/api/session',async route=>{
    const response = await route.fetch()
    const json = await response.json()
    json.user.sso = true
    await route.fulfill({response,json})
  })
  await a.reload()
  await version(a,4)
  assert.equal(await button(a,'选择迁入').count(),0)
  await click(a,'查看基础规则')
  assert.ok(await peak(a).isDisabled())
  assert.equal(await button(a,'保存规则').count(),0)
  await click(a,'返回')
  await click(a,'查看电价方案')
  await click(a,'当前方案')
  await click(a,'备选方案')
  assert.ok(await a.getByLabel('全天价（元/kWh）').isDisabled())
  assert.equal(await button(a,'保存方案').count(),0)
  await click(a,'返回')
  await a.unroute('**/api/session')
  await a.reload()
  await version(a,4)
  await click(a,'退出')
  await main(a).waitFor({state:'detached'})
  assert.equal(await a.getByText(/本机备选方案/).count(),0)
  // The same browser must not treat another account's cloud or legacy comparison as its own.
  const initial = await command(a.context(),url,'/api/session/login',reader)
  await command(a.context(),url,'/api/session/password',{currentPassword:reader.password,newPassword:randomUUID()+'Xp!'},initial)
  await a.reload()
  await a.goto(target)
  await version(a,0)
  await click(a,'选择迁入')
  assert.equal(await a.getByLabel('迁入电价方案').count(),0)
  await click(a,'取消')
  await click(a,'编辑基础规则')
  assert.equal(await peak(a).inputValue(),'0.86')
  await click(a,'取消')
  assert.deepEqual(await legacy(a),originals)
  assert.deepEqual(posts.map(p=>p.revision),[0,1,2,2,3])
  assert.deepEqual(errors,[])
  console.log('Tariff accounts passed: explicit migration, desktop/mobile, concurrency, lost replies, read failures, SSO and logout.')
} finally {
  await browser?.close()
  await station.close()
}
