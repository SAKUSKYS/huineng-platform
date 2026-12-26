// Browser-only server responses exercise changes without writing to any project.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const origins = process.argv.slice(2)
const captures = process.env.PROJECT_CAPTURES
if (captures) await mkdir(captures, { recursive:true })
const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
  ? { executablePath:process.env.HUINENG_TEST_BROWSER } : { channel:'msedge' })
const button = (scope, name) => scope.getByRole('button', { name, exact:true })
const address = 'https://station.example.com:8443'
const endpoint = '/api/mobile-access'
const route = '/#/settings?tab=mobile'

async function inspect(origin) {
  const page = await browser.newPage({ viewport:{ width:1420, height:840 }, reducedMotion:'reduce' })
  page.setDefaultTimeout(12000)
  const nav = page.getByRole('navigation', { name:'设置分区' })
  const panel = page.getByRole('region', { name:'移动端接入' })
  const qr = panel.locator('img')
  const input = panel.getByRole('textbox', { name:'接入地址' })
  const save = button(panel,'保存设置')
  const errors = [], writes = [], headers = []
  page.on('pageerror', err => errors.push(err.message))
  let mode = 'ok', revision = 0, name = '配电房', site = '', admin = true, permissions = ['monitor.view']
  let authenticated = false
  await page.route(origin + endpoint, async req => {
    const request = req.request()
    headers.push(request.headers())
    if (mode === 'offline') return req.abort()
    if (mode === 'forbidden') return req.fulfill({status:403,json:{error:'当前账号无权配置'}})
    if (request.method() === 'POST') {
      const update = request.postDataJSON()
      writes.push(update)
      if (mode === 'conflict' || update.revision !== revision) return req.fulfill({status:409,json:{}})
      site = update.origin
      name = update.name
      revision++
    }
    const payload = {type:'huineng-station',version:1,origin:site,name}
    if (mode === 'tainted') payload.unexpected = 'extra'
    return req.fulfill({json:{
      revision, name, origin:site, canManage:admin, configured:!!site,
      qr:site ? JSON.stringify(payload) : null,
      mobile:{ apiVersion:1, configured:!!site, lastSeenAt:site ? Date.now() : null, version:site ? '0.11.1' : null },
      capabilities:{workorders:true,inspections:true,notifications:true,photos:false},
    }})
  })
  await page.route(origin + '/api/session', req => req.fulfill({json:authenticated
    ? { mode:'authenticated', csrfToken:'browser-only', user:{
      id:'test', username:'test', name:'测试', administrator:admin, permissions, mustChangePassword:false, siteScope:'all',
    } } : {mode:'demo',canSetup:false,user:null} }))
  async function layout(width, label) {
    await page.setViewportSize({width,height:width < 750 ? 740 : 880})
    const spill = await panel.evaluate(async p => {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      const main = p.closest('main')
      return Math.max(p.scrollWidth-p.clientWidth,main.scrollWidth-main.clientWidth,document.documentElement.scrollWidth-innerWidth)
    })
    assert.ok(spill<=1,'overflow at '+width+' by '+spill)
    if (captures) await page.screenshot({path:join(captures,'station-code-'+label+'-'+width+'.png')})
  }
  try {
    await page.goto(origin + route)
    await panel.getByText('暂无站点码').waitFor()
    assert.equal(headers[0]['x-role'],'operator')
    assert.equal(await nav.getByRole('link',{name:'移动端'}).getAttribute('aria-current'),'page')
    await layout(1420,'empty')
    for (const invalid of ['http://station.example.com','https://localhost','https://127.0.0.1','https://[::1]',
      'https://other.example.com/a','https://u@other.example.com','https://0xc0.0xa8.1.1','https://127.1','https://0300.0250.1.1','https://[::ffff:127.0.0.1]','https://other.example.com?q=1']) {
      await input.fill(invalid)
      assert.ok(await save.isDisabled(),invalid)
    }
    assert.equal(writes.length,0)
    const station = panel.getByRole('textbox',{name:'站点名称'})
    await input.fill(address)
    await station.fill('站点!无效')
    assert.ok(await save.isDisabled())
    await station.fill('华东园区 · 1号配电房')
    assert.equal(await qr.count(),0)
    await save.click()
    await qr.waitFor()
    assert.equal(headers.at(-1)['x-role'],'operator')
    assert.deepEqual(writes,[{revision:0,name:'华东园区 · 1号配电房',origin:address}])
    await panel.getByText('0.11.1').waitFor()
    await panel.getByText('客户端轮询').waitFor()
    assert.ok(await qr.evaluate(img=>img.naturalWidth>=800))
    const download = page.waitForEvent('download')
    await panel.getByRole('link',{name:'下载站点码'}).click()
    const png = await download
    assert.equal(png.suggestedFilename(),name+'-站点码.png')
    if (captures) await png.saveAs(join(captures,'station-code.png'))
    const old = await qr.getAttribute('src')
    await input.fill('https://new.example.com')
    assert.equal(await qr.getAttribute('src'),old)
    mode = 'conflict'
    await save.click()
    await panel.getByText(/设置已变更/).waitFor()
    assert.equal(await qr.count(),0)
    assert.equal(await save.isDisabled(),true)
    mode = 'ok'
    await button(panel,'重新读取').click()
    await qr.waitFor()
    assert.equal(await input.inputValue(),address)
    for (const width of [1420,1030,768,390,320]) await layout(width,'published')
    await page.evaluate(()=>window.huinengAppearance.write({mode:'light',shape:'glass-v3'}))
    await layout(1440,'glass')
    mode = 'offline'
    await button(panel,'刷新').click()
    await panel.getByText('待核实').waitFor()
    assert.equal(await qr.count(),0)
    mode = 'tainted'
    await button(panel,'重新读取').click()
    await panel.getByText('站点码生成失败').waitFor()
    assert.equal(await qr.count(),0)
    mode = 'ok'
    authenticated = true
    admin = false
    await page.reload()
    await qr.waitFor()
    assert.equal(await input.count(),0)
    assert.equal(await panel.getByText('安卓接入记录').count(),0)
    assert.equal(headers.at(-1)['x-role'],undefined)
    await layout(390,'viewer')
    permissions = []
    const calls = headers.length
    await page.reload()
    await page.locator('.settings-status').first().waitFor()
    assert.equal(await panel.count(),0)
    assert.equal(headers.length,calls)
    permissions = ['monitor.view']
    admin = true
    await page.reload()
    await qr.waitFor()
    await button(panel,'撤下站点码').click()
    await button(panel,'确认撤下').click()
    await panel.getByText('暂无站点码').waitFor()
    assert.equal(headers.at(-1)['x-csrf-token'],'browser-only')
    assert.deepEqual(writes.at(-1),{name,revision:1,origin:''})
    mode = 'forbidden'
    await button(panel,'刷新').click()
    await panel.getByText('当前账号无权配置').waitFor()
    assert.equal(await input.count(),0)
    assert.deepEqual(errors,[])
    console.log(origin,'mobile access checks passed')
  } catch (error) {
    console.error('Page errors:',errors)
    if (captures) await page.screenshot({path:join(captures,'station-code-failure.png')})
    throw error
  } finally { await page.close() }
}
try {
  for (const url of origins.length ? origins : ['http://127.0.0.1:18731']) await inspect(new URL(url).origin)
} finally { await browser.close() }
