// Uses two independent sessions on a temporary, gateway-fed project.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { planningStation } from './planning-browser-fixture.mjs'

const fixture = await planningStation()
const {url} = fixture
const credentials = {username:'ess-admin', password:randomUUID()+'Qt!'}
const settings = url+'#/settings?tab=storage'
const button = (p,name)=>p.getByRole('button',{name,exact:true})
const capacity = p => p.getByLabel('额定容量',{exact:true})
const version = (p,n) => p.locator('.ss-version').getByText('项目库 · V'+n).waitFor()
const errors = []
let browser
async function login(setup) {
  const p = await browser.newPage({viewport:{width:1366,height:850},reducedMotion:'reduce'})
  p.setDefaultTimeout(9000)
  p.on('pageerror',e=>errors.push(e.message))
  const response = await p.request.post(url+'api/session/'+(setup?'setup':'login'),{
    headers:{Origin:new URL(url).origin},data:setup ? {...credentials,name:'储能值班员'} : credentials,
  })
  assert.ok(response.ok())
  if (setup) {
    const account = await response.json()
    const tariff = await p.request.post(url+'api/analysis/tariffs',{
      headers:{Origin:new URL(url).origin,'X-CSRF-Token':account.csrfToken},
      data:{siteId:'@current-station',revision:0,value:{
        plan:{rates:{峰:1.56,平:0.65,谷:0.21},bands:[{kind:'平',start:'00:00',end:'24:00'}]},book:null}},
    })
    assert.ok(tariff.ok())
  }
  await p.goto(settings)
  await version(p,0)
  return p
}
async function save(p) {
  await button(p,'保存储能参数').click()
  await button(p,'确认保存').click()
}
async function shot(p,name) {
  if(!process.env.HN_ESS_SHOTS)return
  await mkdir(process.env.HN_ESS_SHOTS,{recursive:true})
  await p.screenshot({path:process.env.HN_ESS_SHOTS+'/'+name+'.png',animations:'disabled'})
}
let first, second
try {
  browser=await chromium.launch({channel:'msedge'})
  first=await login(true)
  second=await login(false)
  assert.equal(await first.locator('.ss-prices output').first().innerText(),'1.56')
  await capacity(first).fill('720')
  await first.getByLabel('SOC 下限',{exact:true}).fill('35')
  await save(first)
  await version(first,1)
  await shot(first,'storage')
  await capacity(second).fill('660')
  await save(second)
  await second.getByText(/其他终端已更新/).first().waitFor()
  assert.ok(await button(second,'保存储能参数').isDisabled())
  await button(second,'重新读取').click()
  await version(second,1)
  assert.equal(await capacity(second).inputValue(),'720')
  await second.setViewportSize({width:390,height:844})
  await second.locator('.storage-settings input[type=checkbox]').check()
  await second.getByLabel('峰段单价',{exact:true}).fill('1.88')
  await save(second)
  await version(second,2)
  await shot(second,'storage-mobile')
  assert.ok(await second.locator('.storage-settings').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await first.goto(url+'#/storage-analysis?tab=returns')
  await first.locator('.ess-prices').getByText(/1.88/).waitFor()
  await first.goto(url+'#/storage-analysis?tab=cycles')
  assert.equal(await first.getByLabel('额定容量 (kWh)').inputValue(),'720')
  await first.goto(settings)
  await version(first,2)
  const endpoint='**/api/analysis/storage-options*'
  await first.route(endpoint,r=>r.abort())
  await button(first,'重新读取').click()
  await first.getByText('未读取到最新设置').first().waitFor()
  assert.equal(await capacity(first).inputValue(),'720')
  assert.ok(await button(first,'恢复默认').isDisabled())
  await first.unroute(endpoint)
  await button(first,'重新读取').click()
  await version(first,2)
  await button(first,'恢复默认').click()
  await button(first,'确认恢复').click()
  await version(first,3)
  assert.equal(await capacity(first).inputValue(),'480')
  assert.equal(await first.locator('.ss-prices output').first().innerText(),'1.56')
  await first.route(endpoint, route => route.fulfill({status:403,json:{error:'登录账号已变更'}}))
  await button(first,'重新读取').click()
  await first.getByText('登录账号已变更').first().waitFor()
  assert.ok(await button(first,'保存储能参数').isDisabled())
  assert.deepEqual(errors,[])
  console.log('Storage: personal tariff, two sessions, conflict, retry, 390px, analysis, offline evidence and reset passed.')
} catch (e) {
  for(const p of [first,second]) if(p)console.error(p.url(),(await p.locator('main').first().textContent({timeout:500}).catch(()=>''))?.slice(0,165))
  console.error(errors)
  throw e
} finally {
  await browser?.close()
  await fixture.close()
}
