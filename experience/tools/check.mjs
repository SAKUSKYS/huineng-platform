// With HN_EXPERIENCE_PASSWORD set, run node experience/tools/check.mjs [--all].
// HN_EXPERIENCE_PORT selects another local static server, never an external host.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const password = process.env.HN_EXPERIENCE_PASSWORD
delete process.env.HN_EXPERIENCE_PASSWORD
if (!password) throw Error('需要在环境中设置 HN_EXPERIENCE_PASSWORD')
const port = Number(process.env.HN_EXPERIENCE_PORT || 18768)
assert.ok(Number.isInteger(port) && port>0 && port<=65535,'本地端口无效')
const base = new URL('http://127.0.0.1:'+port).origin
const all = process.argv.includes('--all')
const stations = ['enterprise','power','solar','storage']
const management = ['manage','control','status','manage/help','manage/customer','manage/tickets']
const problems = new Set()
const redact = value=>String(value).replaceAll(password,'[已隐藏]')
let current = '登录'
const problem = text=>problems.add(redact(current+' · '+text))
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge',
  args:['--disable-background-networking','--disable-component-update','--enable-unsafe-swiftshader']})

// Keep image bursts below the default connection backlog of Python's static server.
let active = 0
const waiting = []
async function fetchAsset(route) {
  if (active<4) active++
  else await new Promise(resolve=>waiting.push(resolve))
  try {
    for (let attempt=0;;attempt++) {
      try { return await route.fetch({maxRedirects:0,timeout:15000}) }
      catch (error) {
        if (attempt>=2 || !/ECONNREFUSED|ECONNRESET/.test(error.message)) throw error
        await delay(300)
      }
    }
  } finally {
    if (waiting.length) waiting.shift()()
    else active--
  }
}

try {
  const context = await browser.newContext({viewport:{width:1640,height:928},serviceWorkers:'block'})
  // Do not follow redirects, even if the initial destination is local.
  await context.route('**/*',async route=>{
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin!==base || /\/api(?:\/|$)/.test(url.pathname) || !['GET','HEAD'].includes(request.method())) {
      problem('拦截实际请求 '+request.method()+' '+url.origin+url.pathname)
      return route.abort()
    }
    let response
    try {
      response = await fetchAsset(route)
      if (!response.ok()) {
        problem('静态资源 '+response.status()+' '+url.pathname)
        return route.abort()
      }
      await route.fulfill({response})
    } catch (error) {
      problem('读取失败 '+url.pathname+' '+error.message.split('\n')[0])
      await route.abort().catch(()=>{})
    } finally { await response?.dispose().catch(()=>{}) }
  })
  await context.routeWebSocket('**/*',socket=>{
    problem('拦截 WebSocket')
    socket.close()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  page.on('pageerror',error=>problem(error.message))
  page.on('console',msg=>{ if (msg.type()==='error') problem(msg.text().slice(0,180)) })
  await page.exposeFunction('reportDemoIssue',problem)
  // Station API responses are created inside the tab, so network events alone miss them.
  await page.addInitScript(()=>{
    let active = window.fetch
    Object.defineProperty(window,'fetch',{configurable:true,get:()=>active,set:handler=>{
      active = async (input,init)=>{
        const url = new URL(input instanceof Request ? input.url : input,location.href)
        const response = await handler(input,init)
        if (response.status>=400) {
          const method = init?.method || input?.method || 'GET'
          await window.reportDemoIssue(response.status+' '+method+' '+url.pathname)
        }
        return response
      }
    }})
  })

  async function center() {
    await page.goto(base+'/')
    await page.locator('#center #load small').waitFor()
    assert.equal(page.url(),base+'/')
  }
  async function visit(path) {
    current = path
    await center()
    await page.locator('#center a[href="/'+path+'/"]').click()
    await page.waitForURL(url=>url.pathname==='/'+path+'/')
  }
  async function stationPage(site,module) {
    const url = new URL(page.url())
    if (url.pathname!=='/'+site+'/' || (module && url.hash.split('?')[0]!=='#/'+module))
      problem('未打开指定站点或模块')
    const visible = await page.evaluate(()=>{
      const area = document.querySelector('.platform-content') || document.querySelector('main')
      return area && area.getBoundingClientRect().height>0 && !area.querySelector('.route-missing') &&
        !!(area.innerText.trim() || area.querySelector('canvas,svg'))
    })
    if (!visible) problem('页面空白或没有访问权限')
  }

  await page.goto(base+'/solar/index.html#/points',{waitUntil:'commit'})
  await page.locator('#login').waitFor()
  assert.equal(page.url(),base+'/')
  const passwordInput = page.locator('#password')
  await passwordInput.fill(randomUUID())
  await page.locator('#login [type=submit]').click()
  await page.locator('#error').filter({hasText:'不正确'}).waitFor()
  assert.ok(!await passwordInput.inputValue() && !await page.evaluate(()=>window.HNExperience.loggedIn()))
  await passwordInput.fill(password)
  await page.locator('#login [type=submit]').click()
  await page.waitForURL(base+'/solar/#/points')
  await page.locator('.points-layout').waitFor()
  await page.reload()
  await page.locator('.points-layout').waitFor()
  assert.equal(page.url(),base+'/solar/#/points')
  const sites = await page.evaluate(async()=>await (await fetch('/data/sites.json')).json())
  console.log('通过错误口令、直链登录和无 .html 刷新检查')

  let count = 0
  for (const site of stations) {
    await visit(site)
    await page.locator('.platform-content > :not(.route-missing)').first().waitFor()
    await stationPage(site)
    if (all) {
      const modules = sites[site].modules
      assert.ok(modules.length && modules.includes(sites[site].home))
      for (const name of modules) {
        current = site+'/'+name
        await page.evaluate(name=>{location.hash='#/'+name},name)
        await page.waitForTimeout(525)
        await stationPage(site,name)
        count++
      }
      console.log(site+' 已遍历 '+modules.length+' 个模块')
    }
  }
  for (const path of management) {
    current = path
    if (path.includes('/')) await page.goto(base+'/'+path+'/')
    else await visit(path)
    assert.equal(new URL(page.url()).pathname,'/'+path+'/')
    await page.locator('[data-demo-nav] a[href="/"]').waitFor()
    await page.waitForFunction(()=>document.querySelector('main')?.innerText.trim().length>20)
  }

  current = '手机首页与退出'
  await page.setViewportSize({width:390,height:844})
  await center()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await page.locator('#logout').click()
  await page.locator('#login').waitFor()
  assert.ok(await page.evaluate(()=>!window.HNExperience.loggedIn() &&
    Object.keys(sessionStorage).every(key=>!key.startsWith('hn.demo.'))))
  assert.ok(!await passwordInput.inputValue())
  if (!problems.size)
    console.log('通过 4 站入口、6 个管理目录、390px 首页及退出清理检查'+(all?'，共 '+count+' 个模块':''))
} catch (error) {
  problem(error.message)
} finally {
  await browser.close()
}
if (problems.size) {
  for (const issue of problems) console.error(issue)
  process.exitCode = 1
}
