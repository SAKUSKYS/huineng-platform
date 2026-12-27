// Standalone Vite with no API proxy. All account data and writes stay in this test.
import assert from 'node:assert/strict'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const vite = await createServer({
  configFile:false, root:'projects/enterprise-demo', publicDir:'../../public', plugins:[vue()],
  cacheDir:'../../node_modules/.vite-session-devices', optimizeDeps:{ entries:['index.html'] },
  server:{ host:'127.0.0.1', port:19648, strictPort:true, hmr:false, watch:null, fs:{allow:[process.cwd()]} },
})
let browser
try {
  await vite.listen()
  const origin = new URL(vite.resolvedUrls.local[0]).origin
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
    ? { executablePath:process.env.HUINENG_TEST_BROWSER } : { channel:'msedge' })
  const page = await browser.newPage({ reducedMotion:'reduce', viewport:{width:1440,height:900} })
  page.setDefaultTimeout(15000)
  const errors = [], writes = [], calls = []
  const serverTime = Date.parse('2026-12-01T01:10:00Z')
  const current = { id:'a'.repeat(32), current:true, client:'web', version:null, createdAt:serverTime-3600000,
    lastSeenAt:serverTime, expiresAt:serverTime+3600000 }
  const app = { ...current, id:'b'.repeat(32), current:false, client:'android', version:'1.2.3' }
  const old = { ...app, id:'c'.repeat(32), client:'unknown', version:null, createdAt:null, lastSeenAt:null }
  const user = { id:'test', username:'test', name:'测试', mustChangePassword:false, administrator:false,
    siteScope:[], permissions:[] }
  let mode = 'authenticated', status = 200, csrfToken = 'browser-only', sessions = [app,current,old]
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/api/session') return route.fulfill({json:{mode,canSetup:false,csrfToken,
      user:mode === 'authenticated' ? user : null}})
    if (url.pathname === '/api/session/password') {
      csrfToken = 'rotated'
      sessions = [current]
      return route.fulfill({json:{mode,csrfToken,user}})
    }
    if (url.pathname === '/api/audit') return route.fulfill({json:{events:[],nextCursor:null}})
    if (url.pathname !== '/api/session/devices') return route.fulfill({status:404,json:{}})
    calls.push(request.method())
    if (!status) return route.abort()
    if (status !== 200) return route.fulfill({status,json:{}})
    if (request.method() === 'POST') {
      const body = request.postDataJSON()
      writes.push([body,request.headers()['x-csrf-token']])
      const before = sessions.length
      sessions = sessions.filter(row => row.current || (!body.others && body.id !== row.id))
      return route.fulfill({json:{serverTime,sessions,revoked:before-sessions.length}})
    }
    return route.fulfill({json:{serverTime,sessions}})
  })
  const panel = page.getByRole('region',{name:'登录会话'})
  const button = name => panel.getByRole('button',{name,exact:true})
  const item = panel.getByRole('listitem')
  const refresh = button('刷新')
  const currentLabel = panel.getByText('当前会话',{exact:true})
  await page.goto(origin + '/#/settings?tab=security')
  await currentLabel.waitFor()
  assert.equal(await item.count(),3)
  assert.equal(await item.first().getByRole('button').count(),0)
  assert.equal(await panel.getByText('暂无记录').count(),2)
  assert.equal(await panel.getByText('2026/12/01 09:10').count(),2)
  assert.doesNotMatch(await panel.innerText(),/在线|[a-f0-9]{32}/)
  for (const width of [1440,1152,960,768,390,320]) {
    await page.setViewportSize({width,height:820})
    const overflow = await panel.evaluate(async element => {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      return Math.max(...[element,element.closest('main'),document.documentElement].map(e => e.scrollWidth-e.clientWidth))
    })
    assert.ok(overflow <= 1, 'overflow ' + overflow + ' at width ' + width)
  }
  const single = panel.getByRole('button',{name:/^注销 安卓 App 1.2.3/})
  await single.click()
  await button('取消').click()
  assert.deepEqual(calls,['GET'])
  await single.click()
  await button('确认注销').click()
  await panel.getByText('已注销 1 个会话。').waitFor()
  assert.deepEqual(writes,[[{id:app.id},csrfToken]])
  assert.equal(await item.count(),2)
  await button('注销其他会话').click()
  await panel.getByText('注销所有其他会话？').waitFor()
  await button('确认注销').click()
  await button('注销其他会话').waitFor({state:'detached'})
  assert.deepEqual(writes[1],[{others:true},csrfToken])
  assert.equal(await item.count(),1)
  await currentLabel.waitFor()
  sessions = [current,app]
  for (const [code,message] of [[404,/会话已失效/],[0,/无法确认注销结果/]]) {
    status = 200
    await refresh.click()
    await single.click()
    status = code
    await button('确认注销').click()
    await panel.getByText(message).waitFor()
    assert.equal(await item.count(),0)
  }
  for (const [code,message] of [[404,/本站版本/],[403,/控制中心/],[0,/无法读取/]]) {
    status = code
    await refresh.click()
    await panel.getByText(message).waitFor()
    assert.equal(await item.count(),0)
  }
  status = 200
  sessions = [current,{...app,id:current.id}]
  const invalidResponse = page.waitForResponse(r => r.url() === origin + '/api/session/devices')
  await refresh.click()
  await invalidResponse
  await panel.getByRole('alert').waitFor()
  assert.equal(await item.count(),0)
  sessions = [current,app]
  await refresh.click()
  await single.waitFor()
  for (const label of ['当前密码','新密码','确认密码']) {
    await page.getByLabel(label,{exact:true}).fill('BrowserOnly-123')
  }
  await page.getByRole('button',{name:'保存新密码'}).click()
  await single.waitFor({state:'detached'})
  await currentLabel.waitFor()
  assert.equal(await item.count(),1)
  const count = calls.length
  user.sso = true
  await page.reload()
  await page.getByText('统一登录账号请在控制中心管理。').waitFor()
  assert.equal(await page.getByLabel('当前密码').count(),0)
  user.sso = false
  user.mustChangePassword = true
  await page.reload()
  await page.getByText('请更新初始密码后继续使用。').waitFor()
  mode = 'demo'
  await page.reload()
  await page.getByText('登录后可管理账号与密码。').waitFor()
  assert.equal(calls.length,count)
  mode = 'authenticated'
  user.mustChangePassword = false
  user.administrator = true
  await page.goto(origin + '/#/audit-records?type=operation')
  await page.reload()
  await page.getByRole('heading',{name:'审计日志'}).waitFor()
  assert.match(await page.locator('option[value="session.revoke"]').innerText(),/注销登录会话/)
  assert.match(await page.locator('option[value="session.revoke-others"]').innerText(),/注销其他会话/)
  assert.deepEqual(errors,[])
  console.log('Session management, permissions, audit labels and responsive layouts passed.')
} finally {
  await browser?.close()
  await vite.close()
}
