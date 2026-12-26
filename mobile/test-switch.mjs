// Isolated WebView callbacks only. No requests leave the test browser.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const root = new URL('www/',import.meta.url)
const base = 'https://appassets.androidplatform.net/www/'
const fixture = JSON.parse(await readFile(new URL('example.json',root),'utf8')).telemetry
const pointId = 'out1.s'
const device = fixture.points.find(p => p.id === pointId).device
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const errors = []
const local = 'http://127.0.0.1:18791'
const password = randomUUID()

async function check(mode,width = 390) {
  const page = await browser.newPage({viewport:{width,height:width === 320 ? 568 : 844}, isMobile:true,hasTouch:true})
  page.setDefaultTimeout(5000)
  page.on('pageerror',error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    // The GPU renderer has its own integration test. Exercise graceful fallback here.
    if (url === base + 'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    const asset = url.slice(base.length)
    if (url.startsWith(base) && /^[a-z0-9-]+\.(?:html|css|js|json|webp|svg)$/.test(asset)) {
      return route.fulfill({path:fileURLToPath(new URL(asset,root))})
    }
    errors.push('Unexpected network request')
    return route.abort()
  })
  const sms = mode === 'sms'
  let proof, submission, snapshots = 0, posts = 0, changed = false
  const address = mode === 'external' || mode === 'release' ? 'https://example.com' : local
  await page.exposeFunction('mockApi',({path,method,body}) => {
    const now = Date.now()
    const value = changed ? 1 : 0
    if (path === '/api/session') {
      if (mode === 'demo') return [200,{mode:'demo'}]
      const permissions = mode === 'noView' ? [] : ['devices.view']
      if (mode !== 'viewer') permissions.push('devices.control')
      return [200,{mode:'authenticated',user:{username:'operator',permissions}}]
    }
    if (path === '/api/telemetry') {
      const frame = structuredClone(fixture)
      frame.timestamp = frame.delivery.sentAt = now
      if (mode === 'field') frame.source = frame.delivery.mode = 'ingest'
      if (mode === 'multiple') frame.delivery.channels = [{gatewayId:'channel'}]
      frame.points.forEach(p => { p.time = now })
      frame.points.find(p => p.id === pointId).value = value
      return [200,frame]
    }
    if (path === '/api/alarms') return [200,{events:[]}]
    if (path.startsWith('/api/history?') && method === 'GET') return [403,{}]
    if (path === '/api/station-control' && method === 'GET') {
      snapshots++
      const records = []
      if (submission && mode !== 'reject') {
        const record = { ...submission, readAt:now+1, readValue:1, status:'verified', detail:'回读确认' }
        if (mode === 'mismatch') record.readValue = 0
        if (mode === 'lost') record.requestId = '0'.repeat(32)
        records.push(record)
      }
      return [200,{
        canControl:mode !== 'denied',
        points:[{pointId,device,value,sampleTime:mode === 'stale' ? now-12000 : now,
          blocked:mode === 'blocked' ? '已有操作' : null}],
        security:{method:sms ? 'sms' : 'password',smsReady:sms,passwordSet:mode !== 'unconfigured',phone:sms ? '***' : ''},
        records,
      }]
    }
    if (path === '/api/operation-security' && method === 'POST') {
      proof = body
      return [200,{challengeId:'challenge',expiresIn:120}]
    }
    if (path === '/api/station-control' && method === 'POST') {
      posts++
      const { verification, ...command } = body
      const expected = sms ? {method:'sms',challengeId:'challenge',code:'123456'} : {method:'password',password}
      assert.deepEqual(verification,expected)
      assert.match(command.requestId,/^[a-f0-9]{32}$/)
      assert.deepEqual({ ...command,requestId:null,sampleTime:null },
        {pointId,expected:0,target:1,reason:'现场核对',requestId:null,sampleTime:null})
      if (sms) {
        const { sampleTime, ...intent } = command
        assert.deepEqual(proof,{...intent,action:'controlSend'})
      }
      submission = { ...command,device,requestedAt:now,acceptedAt:now,deadline:now+12000,status:'awaiting',actor:'operator' }
      if (mode === 'reject') return [403,{error:'验证未通过'}]
      if (mode === 'lost') return [0,{}]
      return [200,{record:submission}]
    }
    errors.push('Unexpected route '+path)
    return [404,{}]
  })
  await page.addInitScript(({address,mode}) => {
    window.HuinengNative = {
      savedStation:()=>JSON.stringify({origin:address,name:'配电房'}),
      saveStation:()=>true,
      isDebugBuild:()=>mode !== 'release',
      request:(raw)=>{
        const q = JSON.parse(raw)
        window.mockApi(q).then(([status,data])=>window.onHuinengResponse(q.id,status,data))
      },
    }
  },{address,mode})
  await page.goto(base+'index.html')
  const id = name => page.locator('#switch'+name)
  await page.locator('nav [data-tab="devices"]').click()
  await page.locator('[data-device="'+device+'"]').click()
  assert.equal(snapshots,0)
  if (['noView','field','multiple','external','release'].includes(mode)) {
    assert.equal(await id('Open').count(),0,mode)
  } else {
    await id('Open').click()
    if (['viewer','denied','unconfigured','blocked'].includes(mode)) {
      await page.locator('#switchIssue').filter({hasText:/仅可查看|设置操作密码|已有操作/}).waitFor()
      assert.equal(await id('Reason').isVisible(),false)
    } else {
      await id('Reason').fill('  ')
      assert.equal(await id('Review').isDisabled(),true)
      await id('Reason').fill('现场核对')
      await id('Review').click()
      const input = id(sms ? 'Code' : 'Password')
      await input.waitFor()
      assert.equal(await id('Submit').isDisabled(),true)
      assert.equal(await page.evaluate(()=>document.getElementById('sheet').scrollWidth <= innerWidth),true)
      await page.evaluate(()=>render())
      if (sms) {
        await id('SendCode').click()
        await id('SendCode').filter({hasText:/秒/}).waitFor()
        await input.fill('123')
        await page.evaluate(()=>{
          Object.defineProperty(document,'hidden',{value:true,configurable:true})
          document.dispatchEvent(new Event('visibilitychange'))
          delete document.hidden
          document.dispatchEvent(new Event('visibilitychange'))
        })
        assert.equal(await input.inputValue(),'')
      }
      await input.fill(sms ? '123456' : password)
      if (mode === 'changed') changed = true
      await id('Submit').evaluate(b=>{ b.click(); b.click() })
      if (['stale','changed','reject'].includes(mode)) {
        await id('Issue').waitFor()
        assert.equal(posts,mode === 'reject' ? 1 : 0)
        assert.equal(await input.inputValue(),'')
      } else {
        if (mode === 'lost' || mode === 'mismatch') {
          await id('Result').filter({hasText:/结果未确认|等待网关回读/}).waitFor()
          await page.locator('#detailBack').click()
          await id('Open').click()
          await id('Result').waitFor()
          await page.locator('.sw-heading button').click()
          assert.doesNotMatch(await id('Result').innerText(),/回读一致/)
          assert.equal(await id('Reason').isVisible(),false)
        } else {
          await id('Result').filter({hasText:'回读一致'}).waitFor()
          assert.equal(await input.inputValue(),'')
        }
        assert.ok(snapshots >= 4)
        assert.equal(posts,1)
      }
    }
  }
  await page.close()
}
try {
  for (const mode of ['demo','sms','field','multiple','external','release','noView','viewer','denied',
    'unconfigured','blocked','stale','changed','reject','lost','mismatch']) {
    await check(mode,mode === 'sms' ? 320 : 390)
  }
  assert.deepEqual(errors,[])
  console.log('Android switch sheet passed · local model, access, verification, invalidation and response matching')
} finally {
  await browser.close()
}
