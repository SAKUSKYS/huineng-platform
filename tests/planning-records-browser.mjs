import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { planningStation } from './planning-browser-fixture.mjs'
import { chooseField } from './select-fields.mjs'

const station = await planningStation()
const { url } = station
const plan = url + '#/load-analysis?tab=plan'
const response = url + '#/load-analysis?tab=response'
const errors = []
const posts = []
const button = (page,name) => page.getByRole('button',{name,exact:true})
const click = (page,name) => button(page,name).click()
const version = (page,n) => page.locator('main').getByText('项目库 · V'+n).first().waitFor()
const main = page => page.locator('main.projection,main.response')
const dialog = page => page.getByRole('dialog')
const legacyRecords = page => page.evaluate(() => Object.entries(localStorage).filter(([k]) =>
  k.startsWith('huineng.load-plan.v1.') || k.startsWith('huineng.responses.v1.')).sort())
const credentials = { username:'plan-admin', password:randomUUID()+'Xp!' }
let browser
async function openPage() {
  const page = await browser.newPage({viewport:{width:1400,height:900}, reducedMotion:'reduce'})
  page.setDefaultTimeout(8000)
  page.on('pageerror', e => errors.push(String(e)))
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('/api/analysis/')) posts.push(req.postDataJSON())
  })
  return page
}
async function signIn(page,setup = false) {
  const result = await page.request.post(url+'api/session/'+(setup?'setup':'login'), {
    headers:{Origin:new URL(url).origin},
    data:setup ? {...credentials,name:'调度员'} : credentials,
  })
  const data = await result.json()
  assert.ok(result.ok(),data.error)
  return data.user.id
}
async function saveResponse(page,name) {
  await click(page,'保存方案')
  await dialog(page).getByLabel('方案名称').fill(name)
  await click(page,'保存快照')
}
async function checkMobile(page) {
  await page.setViewportSize({width:390,height:844})
  await page.locator('.workbench:not(.has-sidebar)').waitFor()
  assert.ok(await main(page).evaluate(el=>el.scrollWidth <= el.clientWidth+1))
}
try {
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ?
    {executablePath:process.env.HUINENG_TEST_BROWSER} : {channel:'msedge'})
  const a = await openPage()
  const b = await openPage()
  // Exercise the existing browser-only workflow with data from the test gateway.
  await a.goto(plan)
  await click(a,'按预测建计划')
  await click(a,'保存草案')
  await click(a,'昨日回测')
  await click(a,'基于预测编制')
  await click(a,'保存草案')
  await button(a,'调整计划').waitFor()
  await a.goto(response)
  await saveResponse(a,'Ａ班本机快照')
  await button(a,'查看记录').waitFor()
  const drafts = await legacyRecords(a)
  assert.equal(drafts.length,3)
  const id = await signIn(a,true)
  // Pre-upgrade account drafts shared the same legacy schema, keyed by user ID.
  await a.evaluate(({drafts,id})=>{
    for (const [k,v] of drafts) localStorage.setItem(k.replace('["demo",','["user:'+id+'",'),v)
  },{drafts,id})
  const originals = await legacyRecords(a)
  assert.equal(originals.length,6)
  await a.reload()
  await a.goto(plan)
  await click(a,'迁入项目库')
  await click(a,'取消')
  assert.equal(posts.length,0)
  await click(a,'迁入项目库')
  await click(a,'确认迁入')
  await version(a,1)
  assert.equal(await button(a,'迁入项目库').count(),0)
  await click(a,'昨日回测')
  await click(a,'迁入项目库')
  await click(a,'确认迁入')
  await version(a,1)
  await main(a).getByText(/历史试编/).first().waitFor()
  await click(a,'明日')
  await version(a,1)
  assert.equal(await signIn(b),id)
  await b.goto(plan)
  await version(b,1)
  await Promise.all([a,b].map(p=>click(p,'调整计划')))
  await a.getByLabel('增减比例').fill('5')
  await b.getByLabel('增减比例').fill('8')
  await click(a,'保存草案')
  await version(a,2)
  await click(b,'保存草案')
  await dialog(b).getByText(/已更新或锁定/).waitFor()
  await click(b,'放弃修改并重载')
  await version(b,2)
  // Unconfirmed reads must never create an empty draft or enable stale writes.
  const unavailable = route => route.fulfill({status:503,json:{error:'不可用'}})
  await b.route('**/api/analysis/plan?*',unavailable,{times:1})
  await click(b,'刷新')
  await main(b).getByText(/保留上次读取结果/).waitFor()
  assert.ok(await button(b,'调整计划').isDisabled())
  await click(b,'重新载入')
  await version(b,2)
  let release
  const gate = new Promise(resolve=>{release=resolve})
  const pending = b.waitForRequest(req=>req.url().includes('/api/analysis/plan?point=out1.p'))
  await b.route('**/api/analysis/plan?point=out1.p*',async route=>{
    const res = await route.fetch()
    await gate
    await route.fulfill({response:res})
  },{times:1})
  await chooseField(main(b),'回路','out1.p')
  await pending
  await chooseField(main(b),'回路','in1.p')
  await version(b,2)
  release()
  await checkMobile(b)
  await version(b,2)
  // Commit on the server but drop its reply. A retry must re-read, never resubmit.
  await b.route('**/api/analysis/plan',async route=>{
    assert.ok((await route.fetch()).ok())
    await route.abort('failed')
  },{times:1})
  await click(b,'调整计划')
  await click(b,'保存草案')
  await dialog(b).getByText(/保存结果未确认/).waitFor()
  assert.equal(await button(b,'保存草案').count(),0)
  await click(b,'放弃修改并重载')
  await version(b,3)
  await a.goto(response)
  await b.goto(response)
  await version(b,0)
  await click(a,'选择迁入')
  await click(a,'确认迁入')
  await version(a,1)
  await button(a,'A班本机快照').waitFor()
  assert.equal(await button(a,'选择迁入').count(),0)
  await saveResponse(b,'并发快照')
  await dialog(b).getByText(/已更新或锁定/).waitFor()
  await click(b,'重新载入')
  await version(b,1)
  await saveResponse(b,'二次复盘')
  await version(b,2)
  await click(b,'查看记录')
  await button(b,'A班本机快照').waitFor()
  await button(b,'二次复盘').waitFor()
  await checkMobile(b)
  await a.route('**/api/analysis/responses?*',unavailable)
  await a.reload()
  await main(a).getByText(/项目记录读取失败/).waitFor()
  assert.equal(await main(a).getByText(/暂无方案/).count(),0)
  await a.unroute('**/api/analysis/responses?*')
  await click(a,'重新载入')
  await button(a,'二次复盘').waitFor()
  await chooseField(main(a),'回路','out1.p')
  await version(a,0)
  assert.equal(await button(a,'二次复盘').count(),0)
  assert.deepEqual(await legacyRecords(a),originals)
  assert.deepEqual(await legacyRecords(b),[])
  assert.deepEqual(posts.map(post=>post.revision),[0,0,1,1,2,0,0,1])
  // Enterprise SSO can review existing results without a save/import action.
  await a.route('**/api/session',async route=>{
    const res = await route.fetch()
    const json = await res.json()
    json.user.sso = true
    await route.fulfill({response:res,json})
  })
  await a.reload()
  await a.goto(plan)
  await version(a,3)
  assert.equal(await button(a,'调整计划').count(),0)
  await a.goto(response)
  await version(a,2)
  assert.equal(await button(a,'保存方案').count(),0)
  assert.equal(await button(a,'选择迁入').count(),0)
  assert.deepEqual(errors,[])
  console.log('Authenticated plans and response records passed across sessions, conflicts, migrations, failures, mobile and SSO.')
} finally {
  await browser?.close()
  await station.close()
}
