// Run with node mobile/test-ui.mjs [--live]. The optional connection only reads the local demo.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { readFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const web = new URL('www/', import.meta.url)
const fixture = JSON.parse(await readFile(new URL('example.json', web), 'utf8'))
const output = new URL('../.qa/android-ui/', import.meta.url)
const base = 'https://appassets.androidplatform.net/www/'
const local = 'http://127.0.0.1:18741'
const hasLive = process.argv.includes('--live')
const browser = await chromium.launch({ channel: process.env.MOBILE_TEST_BROWSER || 'msedge' })
const errors = []
await mkdir(output, { recursive: true })

async function exercise(width, height, debug) {
  const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(4500)
  const reduced = width === 320
  if (reduced) await page.emulateMedia({reducedMotion:'reduce'})
  const requests = []
  let state = 'login'
  const id = selector => page.locator('#' + selector)
  const tab = name => page.locator('nav [data-tab="' + name + '"]').click()
  async function check(name) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name)
    await page.evaluate(async () => {
      const finite = document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity)
      await Promise.all(finite.map(a=>a.finished.catch(()=>{})))
    })
    await page.screenshot({ path: fileURLToPath(new URL(width + '-' + name + '.png', output)) })
  }
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    // The GPU renderer has its own integration test. Exercise graceful fallback here.
    if (url === base + 'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    const filename = url.slice(base.length)
    if (url.startsWith(base) && /^[a-z0-9-]+\.(?:html|css|js|json|webp|svg)$/.test(filename)) {
      return route.fulfill({ path: fileURLToPath(new URL(filename, web)) })
    }
    errors.push('Unexpected network request ' + url)
    return route.abort()
  })
  await page.exposeFunction('dispatchStation', async ({origin, method, path, body}) => {
    requests.push([origin, method, path])
    const history = /^\/api\/history\?point=([a-zA-Z0-9_.-]{1,64})&hours=(1|6|24)$/.exec(path)
    if (hasLive && [local, 'http://127.0.0.1:18751', 'http://127.0.0.1:18761'].includes(origin)
        && method === 'GET' && (history || ['/api/session','/api/telemetry','/api/alarms'].includes(path))) {
      const response = await fetch(origin + path, {redirect: 'error', signal: AbortSignal.timeout(6000)})
      return [response.status, await response.json()]
    }
    if (origin !== 'https://monitor.example.com') {
      errors.push('Unexpected origin ' + origin)
      return [0, {}]
    }
    if (state === 'down') return [0, {error:'连接中断'}]
    if (state === 'expired') return [401, {}]
    if (method === 'GET' && history) {
      const record = fixture.history[history[1]]?.[history[2]]
      return record ? [200, record] : [403,{error:'无历史权限'}]
    }
    if (method === 'GET' && path === '/api/session') return [200, {mode:'login', user:null, canSetup:state === 'unclaimed'}]
    if (method === 'POST' && path === '/api/session/logout') return [200,{mode:'login', user:null}]
    if (method === 'POST' && ['/api/session/login','/api/session/password'].includes(path)) {
      const login = path.endsWith('/login')
      assert.deepEqual(Object.keys(body).sort(),login ? ['password','username'] : ['currentPassword','newPassword'])
      return [200,{mode:'authenticated',user:{username:'operator',name:'值班员',permissions:[],mustChangePassword:login}}]
    }
    if (method === 'GET' && ['/api/telemetry','/api/alarms'].includes(path)) {
      const data = structuredClone(fixture[path.slice(5)])
      if (data.site) data.site.name = '验证站'
      return [200,data]
    }
    errors.push('Unexpected route ' + method + ' ' + path)
    return [404, {}]
  })
  await page.addInitScript(isDebug => {
    window.HuinengNative = {
      isDebugBuild: () => isDebug,
      savedStation: () => localStorage.getItem('test.station') || '',
      saveStation(origin, name) {
        localStorage.setItem('test.station', JSON.stringify({origin,name}))
        return true
      },
      forgetStation() { localStorage.removeItem('test.station') },
      scanSite() { window.onHuinengScan('https://monitor.example.com/?access=private', '') },
      scanSiteImage() {
        window.onHuinengScan(JSON.stringify({type:'huineng-station', version:1, name:'验证站', origin:'https://monitor.example.com'}),'')
      },
      clearSession: () => {},
      request(raw) {
        const args = JSON.parse(raw)
        window.dispatchStation(args).then(([status,data]) => window.onHuinengResponse(args.id,status,data))
          .catch(err => { throw new Error(err.message) })
      }
    }
  }, debug)
  await page.goto(base + 'index.html')
  await check('connect')
  await id('scan').click()
  await id('error').waitFor()
  assert.equal(await id('origin').inputValue(), '')
  await id('scanImage').click()
  await id('candidate').waitFor()
  assert.match(await id('candidate').innerText(),/monitor.example.com/)
  assert.equal(requests.length, 0)
  await check('confirm')
  await id('origin').fill(debug ? 'http://monitor.example.com' : local)
  await id('connect').click()
  await id('error').waitFor()
  assert.equal(requests.length, 0)
  if (debug) {
    await id('example').click()
    await id('overview').waitFor()
    assert.match(await id('fresh').innerText(), /离线样例/)
    assert.equal(await id('mainReading').getAttribute('data-point'),'in1.p')
    const chart = page.locator('#overviewTrend canvas[aria-valuenow]')
    await chart.waitFor()
    await check('sample')
    await page.locator('#stationArt [data-kind="power"]').waitFor()
    await id('flowToggle').click()
    await page.locator('#ranking .rank-row').first().waitFor()
    await id('flowToggle').click()
    await page.locator('#flowPanel [data-point="out2.p"]').click()
    await id('favorite').waitFor()
    await id('close').click()
    const lastIndex = Number(await chart.getAttribute('aria-valuenow'))
    assert.ok(lastIndex > 0)
    await chart.tap()
    assert.ok(Number(await chart.getAttribute('aria-valuenow')) < lastIndex)
    await check('cursor')
    const picked = Number(await chart.getAttribute('aria-valuenow'))
    const readout = page.locator('#overviewTrend .ht-inspector')
    await readout.getByRole('button',{name:'上一个读数'}).click()
    assert.equal(Number(await chart.getAttribute('aria-valuenow')),picked-1)
    await readout.getByRole('button',{name:'下一个读数'}).click()
    assert.equal(Number(await chart.getAttribute('aria-valuenow')),picked)
    await readout.getByRole('button',{name:'返回峰谷均值'}).click()
    assert.ok(!(await readout.isVisible()))
    for (const hours of [6,24,1]) {
      const range = page.locator('#overviewTrend').getByRole('button',{ name:hours + '小时', exact:true })
      await range.click()
      await chart.waitFor()
      assert.equal(await range.getAttribute('aria-pressed'),'true')
    }
    const mode = key => page.locator('#analysisModes [data-mode="'+key+'"]').click()
    const bars = page.locator('.lp-mark')
    await tab('analysis')
    await bars.first().waitFor()
    assert.equal(await bars.count(),12)
    const stats = await page.evaluate(() => {
      const samples = values=>values.map((value,i)=>({time:(i+1)*900000,value}))
      const compute = (values,point='in1.p') => window.powerProfile.calculate({point,stepMs:900000,samples:samples(values)},1)
      const gap = compute([10,10,null,10,10])
      const pushed = window.powerProfile.calculate({transport:'push',samples:[
        {time:10001,value:20},{time:20045,value:20},{time:40000,value:80},
      ]},1)
      const zero = compute([0,0,0,0,0])
      const split = compute([-20,-20,10,10,0],'ess1.p')
      const weighted = compute([0,10,20,30,40])
      return [Math.round(pushed.coverage*3600000),gap.coverage,gap.energy,zero.coverage,zero.mean,split.charge,split.discharge,split.energy,weighted.energy,weighted.mean]
    })
    assert.deepEqual(stats,[10044,.5,5,1,0,10,5,-5,20,20])
    await bars.nth(2).click()
    assert.equal(await bars.nth(2).getAttribute('aria-pressed'),'true')
    await check('load')
    await page.locator('.lp-select').selectOption('out1.p')
    await page.locator('.lp-periods button').last().click()
    await bars.first().waitFor()
    await mode('compare')
    const compare = page.locator('.hc-plot canvas[role=slider]')
    await compare.waitFor()
    await compare.tap()
    await page.locator('.hc-return').click()
    await page.locator('.hc-picker select').nth(2).selectOption('out2.p')
    await compare.waitFor()
    assert.equal(await page.locator('.hc-value').count(),3)
    await check('compare')
    await page.locator('.hc-periods button').last().click()
    await compare.waitFor()
    await mode('phase')
    await page.locator('.hp-device').selectOption('in1')
    await check('phases')
    await page.locator('.hp-device').selectOption('hv-pt')
    await page.locator('#phasePanel [data-point="hv-pt.uab"]').click()
    await id('comparePoint').click()
    assert.equal(await page.locator('.hc-picker select').first().inputValue(),'hv-pt.uab')
    await mode('power')
    await tab('devices')
    await id('deviceSearch').fill('1号进线')
    await page.locator('#deviceList .device-row').first().click()
    await page.getByRole('dialog').waitFor()
    await check('device')
    await page.locator('#detail .point-row').first().click()
    await id('detailBack').click()
    await page.locator('#detail .point-row').first().waitFor()
    await id('close').click()
    await tab('points')
    await id('search').fill('in1.u')
    await page.locator('#pointList mark').first().waitFor()
    await check('points')
    await page.locator('#pointList .point-row').first().click()
    await page.getByRole('dialog').waitFor()
    await id('favorite').click()
    const motion = await page.locator('#favorite svg').evaluate(node => getComputedStyle(node).animationName)
    assert.equal(motion,reduced ? 'none' : 'hn-star')
    assert.equal(await id('favorite').getAttribute('aria-pressed'),'true')
    await check('point')
    assert.equal(await page.evaluate(() => window.onHuinengBack()), true)
    await id('search').fill('')
    await id('onlyFavorites').click()
    assert.equal(await page.locator('#pointList .point-row').count(),1)
    await page.locator('#pointList .pinned').waitFor()
    await tab('overview')
    await check('pinned')
    await page.locator('#favoriteList [data-point="in1.u"]').click()
    await id('favorite').click()
    await id('close').click()
    assert.ok(!(await id('favoriteList').isVisible()))
    await tab('alarms')
    await id('alarmStatsToggle').click()
    await page.locator('#alarmStats [data-status="recovered"]').click()
    await page.locator('#alarmStats [data-level="3"]').click()
    await page.locator('#alarmStats [data-device]').first().click()
    assert.equal(await id('level').inputValue(),'3')
    assert.equal(await id('status').inputValue(),'recovered')
    await id('alarmStatsClearDevice').waitFor()
    await check('alarm-stats')
    await id('clearAlarmFilters').click()
    assert.equal(await id('level').inputValue(),'')
    assert.equal(await id('status').inputValue(),'')
    assert.ok(!(await id('alarmStatsClearDevice').isVisible()))
    await id('alarmStatsToggle').click()
    await id('level').selectOption('3')
    await id('status').selectOption('recovered')
    await id('alarmSearch').fill('zzz')
    assert.equal(await page.locator('#alarmList .alarm-row').count(),0)
    await id('alarmSearch').fill('通信')
    assert.equal(await page.locator('#alarmList mark').first().textContent(),'通信')
    await check('alarm-search')
    await page.locator('#alarmList .alarm-row').first().click()
    await check('alarm')
    await id('close').click()
    await tab('profile')
    await check('profile')
    await page.locator('#account .gateway-entry').first().click()
    assert.equal(await page.locator('.lm-device').count(),9)
    assert.equal(await page.locator('.lm-select').count(),0)
    await page.locator('.lm-device').first().click()
    await id('detailTitle').getByText('设备详情').waitFor()
    await id('detailBack').click()
    await id('detailTitle').getByText('连接诊断').waitFor()
    await id('close').click()
    await id('switch').click()
    assert.equal(requests.length, 0)
    if (hasLive && width === 390) {
      await id('choose').click()
      await id('emulator').waitFor()
      assert.equal(await page.locator('#stationList button').count(),4)
      await check('choose')
      await id('stationModes').getByRole('button',{name:'USB'}).click()
      await id('usb').waitFor()
      await id('usb').click()
      assert.equal(requests.length, 0)
      await id('connect').click()
      await page.locator('#site').getByText('1号配电房').waitFor()
      await page.locator('#refresh:enabled').waitFor()
      assert.match(await id('overview').innerText(), /148/)
      await chart.waitFor()
      assert.ok(requests.some(([,,path]) => path.startsWith('/api/history?point=in1.p&hours=')))
      await check('live')
      await tab('analysis')
      await bars.first().waitFor()
      await mode('compare')
      await compare.waitFor()
      await check('live-compare')
      await mode('phase')
      await page.locator('.hp-group').first().waitFor()
      await tab('profile')
      await id('switch').click()
      for (const [port, primary] of [[18751,'pv1.p'], [18761,'ess1.p']]) {
        await id('origin').fill('http://127.0.0.1:' + port)
        await id('connect').click()
        await page.locator('#mainReading[data-point="' + primary + '"]').waitFor()
        await chart.waitFor()
        assert.equal(await page.locator('#stationArt svg').getAttribute('data-kind'),port === 18751 ? 'solar' : 'storage')
        if (port === 18761) await page.locator('.battery-cells').waitFor()
        await check('site-' + port)
        if (port===18751) {
          await page.locator('#gatewayHealth .gateway-entry').first().click()
          assert.equal(await page.locator('.lm-select option').count(),3)
          const name = await page.locator('.lm-device strong').innerText()
          await page.locator('.lm-select').selectOption({index:2})
          assert.notEqual(await page.locator('.lm-device strong').innerText(),name)
          await check('second-gateway')
          await id('close').click()
        }
        await tab('analysis')
        await bars.first().waitFor()
        assert.equal(await page.locator('.lp-select').inputValue(),primary)
        await page.locator('.lp-periods button').last().click()
        await bars.first().waitFor()
        assert.match(await page.locator('#powerPanel').innerText(),port===18751 ? /发电量估算/ : /充入电量估算/)
        await check('power-' + port)
        await mode('compare')
        await compare.waitFor()
        await tab('profile')
        await id('switch').click()
      }
      await id('forget').click()
      await id('confirmForget').click()
    }
  } else {
    await id('choose').click()
    for (const name of ['example','usb','emulator']) assert.ok(!(await id(name).isVisible()))
    await id('dismiss').click()
  }
  if (width === 390 || !debug) {
    state = 'unclaimed'
    await id('origin').fill('https://monitor.example.com')
    await id('connect').click()
    await id('enroll').waitFor()
    await id('cancel').click()
    await id('origin').fill('https://monitor.example.com')
    state = 'login'
    await id('connect').click()
    await id('credentials').waitFor()
    await page.reload()
    await id('credentials').waitFor()
    assert.deepEqual(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('test.station'))).sort()), ['name','origin'])
    await check('login')
    state = 'down'
    await page.reload()
    await id('retry').waitFor()
    state = 'login'
    await id('retry').click()
    await id('username').fill('operator')
    const initial = randomUUID()
    await id('password').fill(initial)
    await id('login').click()
    await id('currentPassword').fill(initial)
    const next = randomUUID()
    await id('newPassword').fill(next)
    await id('confirmPassword').fill(next)
    await id('changePassword').click()
    await id('site').getByText('验证站').waitFor()
    await page.locator('#refresh:enabled').waitFor()
    state = 'down'
    await id('refresh').click()
    await id('fresh').getByText(/缓存/).waitFor()
    await check('disconnected')
    await tab('profile')
    await page.locator('.lm-status').click()
    await page.locator('.lm-fault').first().waitFor()
    assert.ok(await page.locator('.lm-pass').count() >= 2)
    await check('api-failure')
    state = 'login'
    await page.locator('.lm-refresh').click()
    await page.locator('#refresh:enabled').waitFor()
    assert.equal(await page.locator('.lm-log .ok').count(),2)
    await id('close').click()
    await id('fresh').getByText(/网关上报/).waitFor()
    if (debug) {
      state = 'expired'
      await id('refresh').click()
      await id('credentials').waitFor()
      assert.equal(await id('overview').textContent(), '')
    } else {
      await tab('profile')
      await id('logout').click()
      await id('credentials').waitFor()
      assert.equal(requests.at(-1)[2], '/api/session/logout')
    }
    assert.equal(await id('password').inputValue(), '')
    await id('cancel').click()
    await id('forget').click()
    await id('confirmForget').click()
    await page.reload()
    await id('connection').waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('test.station')), null)
  }
  assert.deepEqual(errors, [])
  await page.close()
  console.log('PASS', width, height, debug ? 'debug' : 'release controls')
}

try {
  for (const size of [[390,844,true],[320,568,true],[844,390,true],[412,915,false]]) await exercise(...size)
} finally {
  await browser.close()
}
