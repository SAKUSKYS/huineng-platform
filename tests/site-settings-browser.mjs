// Exercises each running demo without submitting any service-side mutations.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const browser = await chromium.launch({channel:'msedge'})
const errors = []
const site = port => 'http://127.0.0.1:' + port + '/#/'
const button = (root,name) => root.getByRole('button',{name,exact:true})
const navTab = (page,name) => page.locator('.settings-sections').getByRole('link',{name,exact:true})
const main = site(18731)
const layouts = [
  [18731,['企业巡视','实时测点','配电监测','光伏测算','储能测算']],
  [18741,['实时测点','配电监测']],
  [18751,['实时测点','光伏测算']],
  [18761,['实时测点','储能测算']],
]
async function inspect([port, items]) {
  const page = await browser.newPage({viewport:{width:1366,height:768},colorScheme:'light',reducedMotion:'reduce'})
  page.setDefaultTimeout(8500)
  page.on('pageerror',e=>errors.push([port,e.message]))
  page.on('request',r=>{ if(r.method()!=='GET' && new URL(r.url()).pathname.startsWith('/api/'))errors.push([port,r.method(),r.url()]) })
  const url = site(port)
  await page.goto(url+'settings')
  await page.locator('.settings-appearance').waitFor()
  await Promise.all(items.map(label=>navTab(page,label).waitFor()))
  assert.deepEqual(await page.evaluate(()=>{const d=document.documentElement.dataset;return [d.theme,d.accent,d.shape]}),['dark','blue','electric-v1'])
  const directory = page.locator('.settings-sections')
  const body = page.locator('.settings-body')
  const box = await directory.boundingBox()
  assert.ok(box.x+box.width <= (await body.boundingBox()).x+1)
  for (const label of layouts[0][1]) assert.equal(await navTab(page,label).count(),Number(items.includes(label)),port+' '+label)
  await page.locator('.settings-appearance label.shape-glass-v3').click()
  await page.reload()
  await page.locator('html[data-shape="glass-v3"] .settings-appearance').waitFor()
  await button(page,'恢复默认外观').click()
  assert.equal(await page.locator('html').getAttribute('data-shape'),'electric-v1')
  const search = page.getByRole('searchbox',{name:'搜索设置'})
  await search.fill('置顶')
  assert.deepEqual(await directory.locator('a').allTextContents(),['实时测点'])
  await search.press('Enter')
  await body.locator('.observing').waitFor()
  await chooseField(body,'设备目录','hidden')
  const id = await body.locator('.point-choices button').nth(3).getAttribute('aria-label')
  await button(body,id).click()
  await button(body,'保存设置').click()
  await body.getByText(/已保存，下次进入/).waitFor()
  await page.goto(url+'points')
  await page.locator('[data-runtime-point]').first().waitFor()
  assert.equal(await page.locator('[data-runtime-point]').first().getAttribute('data-runtime-point'),id.split(' ')[1])
  assert.equal(await page.locator('#point-device-tree').count(),0)
  await page.goto(url+'settings?tab=monitoring')
  await button(body,'恢复默认').click()
  await button(body,'保存设置').click()
  await body.getByText(/已保存，下次进入/).waitFor()
  if(items.includes('配电监测')) {
    await navTab(page,'配电监测').click()
    await chooseField(body,'负荷曲线','6')
    await chooseField(body,'进出线运行表','open')
    await chooseField(body,'首选设备组','high')
    await chooseField(body,'默认功率测点','out1.p')
    await button(body,'保存设置').click()
    await page.goto(url+'overview')
    await page.locator('[aria-label="负荷曲线时间范围"] button[aria-pressed=true]').filter({hasText:'6 小时'}).waitFor()
    await page.locator('[aria-label="回路类型"] button[aria-pressed=true]').filter({hasText:'高压设备'}).waitFor()
    for(const [path,power] of [['load-analysis','out1.p'],['energy','out1.p'],['tariffs','out1.p'],['load-analysis?point=out2.p','out2.p']]) {
      await page.goto(url+path)
      await page.waitForFunction(id=>[...document.querySelectorAll('main select')].some(n=>n.value===id),power)
    }
  }
  if(port===18731){
    await page.goto(main+'settings?tab=patrol')
    await chooseField(body,'首个项目','storage')
    await chooseField(body,'默认明细','alarms')
    await chooseField(body,'功率趋势','6')
    await button(body,'保存设置').click()
    await page.goto(main+'project-hub')
    await page.locator('.enterprise-scene button[aria-pressed=true]').filter({hasText:'储能'}).waitFor()
    await page.locator('.enterprise-tabs button[aria-pressed=true]').filter({hasText:'异常跟踪'}).waitFor()
    await page.locator('.enterprise-trends button[aria-pressed=true]').filter({hasText:'6 小时'}).waitFor()
  }
  await page.setViewportSize({width:390,height:844})
  await page.goto(url+'settings?tab=reports')
  await body.getByText('PDF 版式',{exact:true}).waitFor()
  const current = await directory.locator('a[aria-current]').boundingBox()
  assert.ok(current.x>=0 && current.x+current.width<=390,JSON.stringify(current))
  for (const tab of ['外观','实时测点', ...items.slice(1),'站点档案','接入调试','配置检查','报表管理']) {
    await navTab(page,tab).click()
    await page.waitForTimeout(200)
    assert.equal(await body.evaluate(el=>el.scrollWidth > el.clientWidth+2),false,port+' mobile '+tab)
  }
  console.log(port,items.join(' / '),'passed')
  await page.close()
}
try {
  await Promise.all(layouts.map(inspect))
  assert.deepEqual(errors,[])
} finally { await browser.close() }
