// node mobile/test-alarm-log.mjs — packaged UI and native callbacks only, no live station.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const web = new URL('www/', import.meta.url)
const fixture = JSON.parse(await readFile(new URL('example.json', web), 'utf8'))
const base = 'https://appassets.androidplatform.net/www/'
const origin = 'https://monitor.example.com'
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})

async function exercise(role, width, height) {
  const page = await browser.newPage({viewport:{width,height}, isMobile:true, hasTouch:true, reducedMotion:'reduce'})
  page.setDefaultTimeout(5000)
  const errors = [], writes = [], reads = []
  const event = {...fixture.alarms.events[0], end:null, acknowledgedAt:null, workOrderId:'WO-000001'}
  const {id} = event
  const records = []
  const detail = '/api/alarm?id=' + id
  let failure = ''
  const log = page.locator('#alarmLog')
  const action = name => log.getByRole('button',{name,exact:true})
  const input = log.getByLabel('告警备注')
  const history = log.locator('.log-history')
  const feedback = log.getByRole('status')
  const save = action('保存备注')
  const poll = () => page.evaluate(() => refresh())
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    // The GPU renderer has its own integration test. Exercise graceful fallback here.
    if (url === base + 'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    const file = url.slice(base.length)
    if (url.startsWith(base) && /^[a-z0-9-]+\.(html|css|js|json|svg|webp)$/.test(file)) {
      return route.fulfill({path:fileURLToPath(new URL(file,web))})
    }
    errors.push('Unexpected network request: ' + url)
    return route.abort()
  })
  await page.exposeFunction('dispatchStation', ({origin:site,method,path,body}) => {
    if (site !== origin || role === 'sample') errors.push('Unexpected station: ' + site)
    if (method === 'GET') {
      reads.push(path)
      if (path === '/api/session') {
        const permissions = role === 'viewer' ? ['alarms.view'] : ['alarms.view','alarms.manage']
        return [200,{mode:'authenticated',user:{username:'operator',sso:role==='sso',permissions}}]
      }
      if (path === '/api/telemetry') return [200,fixture.telemetry]
      if (path.startsWith('/api/history?')) return [403,{}]
      if (path === '/api/alarms') return failure === 'offline' ? [0,{error:'连接中断'}] : [200,{events:[event]}]
      if (path === detail) {
        if (failure === 'expired') return [401,{}]
        if (failure === 'mismatch') return [200,{...event,id:'simulation-999',records:[]}]
        return [200,{...event,records}]
      }
    } else if (method === 'POST' && ['/api/alarms/acknowledge','/api/alarms/notes'].includes(path)) {
      writes.push([path,body])
      if (failure === 'denied') return [403,{error:'当前账号无权访问该功能。'}]
      const kind = path.endsWith('/notes') ? 'note' : 'acknowledge'
      const time = Date.now()
      if (kind === 'acknowledge') event.acknowledgedAt = time
      records.unshift({kind,time,actor:'值班员',message:body.message})
      // The station committed the note, but its response was lost.
      if (failure === 'timeout') return [0,{error:'连接超时'}]
      return [200,{...event,records}]
    }
    errors.push('Unexpected route: ' + method + ' ' + path)
    return [404,{}]
  })
  await page.addInitScript(({origin,sample}) => {
    window.HuinengNative = {
      isDebugBuild:()=>sample,
      savedStation:()=>sample ? '' : JSON.stringify({origin,name:'配电房'}),
      clearSession(){},
      async request(raw) {
        const request = JSON.parse(raw)
        const [status,data] = await window.dispatchStation(request)
        window.onHuinengResponse(request.id,status,data)
      }
    }
  },{origin,sample:role==='sample'})
  try {
    await page.goto(base+'index.html')
    if (role==='sample') await page.locator('#example').click()
    await page.locator('nav [data-tab="alarms"]').click()
    await page.locator('#alarmList .alarm-row').first().click()
    await page.locator('#alarmFacts').waitFor()
    if (role==='sample') {
      assert.equal(await log.locator('button,textarea').count(),0)
      assert.deepEqual(reads,[])
    } else {
      await history.getByText(event.workOrderId,{exact:false}).waitFor()
      assert.deepEqual(reads.filter(path=>path.startsWith('/api/alarm?')),[detail])
    }
    if (role!=='operator') {
      assert.ok(!await action('确认已读').isVisible() && !await action('添加备注').isVisible())
      assert.deepEqual(writes,[])
      return
    }
    await action('确认已读').click()
    await history.getByText('确认已读').waitFor()
    assert.ok(!await action('确认已读').isVisible())
    assert.deepEqual(writes,[['/api/alarms/acknowledge',{id}]])
    await action('添加备注').click()
    await input.fill('   ')
    assert.ok(await save.isDisabled())
    const note = '复核电流 <A>\n已联系值班员'
    await input.fill(' '+note+' ')
    await poll()
    assert.equal(await input.inputValue(),' '+note+' ')
    failure = 'offline'
    await poll()
    assert.ok(await save.isDisabled())
    failure = ''
    await poll()
    assert.equal(await input.inputValue(),' '+note+' ')
    await save.click()
    await history.getByText(note).waitFor()
    assert.ok(!await input.isVisible())
    assert.deepEqual(writes[1],['/api/alarms/notes',{id,message:note}])
    await action('添加备注').click()
    const delayed = '等待回访'
    await input.fill(delayed)
    failure = 'timeout'
    await save.click()
    await feedback.filter({hasText:'刷新记录'}).waitFor()
    assert.ok(await save.isDisabled())
    assert.equal(await input.inputValue(),delayed)
    assert.deepEqual(writes[2],['/api/alarms/notes',{id,message:delayed}])
    failure = 'mismatch'
    await action('刷新记录').click()
    await feedback.filter({hasText:'刷新记录'}).waitFor()
    assert.ok(await save.isDisabled())
    failure = ''
    await poll()
    await action('刷新记录').click()
    await history.getByText(delayed).waitFor()
    assert.equal(await history.getByText(delayed).count(),1)
    assert.equal(writes.length,3,'The uncertain write must never be resubmitted by a refresh')
    await action('取消').click()
    await action('添加备注').click()
    await input.fill('权限已变更')
    failure = 'denied'
    await save.click()
    await feedback.filter({hasText:'无权'}).waitFor()
    assert.equal(await history.innerText(),'')
    assert.ok(!await action('添加备注').isVisible() && !await input.isVisible())
    failure = 'expired'
    await action('刷新记录').click()
    await page.locator('#credentials').waitFor()
    assert.equal(await page.locator('#alarmLog').count(),0)
    assert.equal(writes.length,4)
  } finally {
    await page.close()
    assert.deepEqual(errors,[])
  }
}

try {
  await exercise('operator',390,844)
  await exercise('operator',1280,800)
  await exercise('viewer',800,1280)
  await exercise('sso',390,844)
  await exercise('sample',320,568)
  console.log('Alarm detail, notes, acknowledgment, uncertain writes and access checks passed')
} finally {
  await browser.close()
}
