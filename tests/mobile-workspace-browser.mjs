// Isolated mobile and industrial preview regression. No access to customer instances.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright-core'

const dir = await mkdtemp(join(tmpdir(), 'hn-workspace-'))
const shots = process.env.HUINENG_TEST_SCREENSHOTS
if (shots) await mkdir(shots, { recursive:true })
const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
  ? { executablePath:process.env.HUINENG_TEST_BROWSER } : { channel:'msedge' })
const service = spawn('python', ['-B', '-c', [
  'from server import HuinengServer',
  'import sys',
  'with HuinengServer(0, sys.argv[1], dist=sys.argv[2]) as server:',
  '    print(server.server_port, flush=True)',
  '    server.serve_forever()',
].join('\n'), join(dir, 'demo.sqlite'), process.env.HUINENG_TEST_DIST || 'projects/enterprise-demo/build'],
{ windowsHide:true, stdio:['ignore','pipe','inherit'] })

async function check(url, width) {
  const mobile = width < 760
  const page = await browser.newPage({ viewport:{width,height:mobile ? 844 : 800},isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce' })
  const errors = []
  page.on('pageerror', error=>errors.push(error.message))
  page.setDefaultTimeout(9000)
  await page.route('**/*', route => route.request().url().startsWith(url) ? route.continue() : route.abort())
  const mode = width === 390 ? 'light' : 'dark'
  const saved = JSON.stringify({ mode, shape:'glass-v3', accent:'amber' })
  await page.addInitScript(value => {
    if (localStorage.getItem('huineng.appearance.v1') === null) localStorage.setItem('huineng.appearance.v1',value)
  },saved)
  const root = page.locator('html')
  const button = name => page.getByRole('button',{name,exact:true})
  async function capture(name) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth &&
      document.querySelector('.topbar').scrollWidth <= innerWidth + 1), width+' '+name)
    if (shots) await page.screenshot({path:join(shots,name+'-'+width+'.png')})
  }
  async function visit(route, selector) {
    await page.evaluate(route=>{ location.hash = '/'+route }, route)
    await page.locator(selector).first().waitFor()
    assert.equal(new URL(page.url()).search, '?ui=industrial')
  }
  try {
    await page.goto(url+'?ui=industrial#/points')
    await page.locator('.point-table tbody tr').first().waitFor()
    assert.equal(await root.getAttribute('data-ui'),'industrial')
    assert.equal(await root.getAttribute('data-shape'),'square')
    assert.equal(await root.getAttribute('data-theme'),mode)
    await capture('industrial-points')
    if (mobile) {
      await button('展开导航').tap()
      await page.locator('.navigation-drawer').waitFor()
      await capture('industrial-menu')
      await page.locator('.navigation-drawer a[href="#/overview"]').tap()
      await page.locator('.navigation-drawer').waitFor({state:'hidden'})
    }
    await visit('overview','.run-load .run-tabs button')
    if (mobile) assert.ok((await button('24 小时').first().boundingBox()).height >= 36)
    await capture('industrial-overview')
    await visit('data-query','.query-views')
    assert.ok(await page.locator('.query-views').evaluate(el=>el.scrollWidth <= el.clientWidth + 1))
    await capture('industrial-query')
    await visit('solar-analysis','.solar-glance')
    if (mobile) assert.equal(await page.locator('.solar-glance').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),2)
    await capture('industrial-solar')
    await visit('live','.diagram [data-item-id]')
    if (mobile) {
      const diagram = page.locator('svg.diagram')
      const view = () => diagram.evaluate(el=>el.viewBox.baseVal.width)
      const normal = await view()
      await button('放大').tap()
      assert.ok(await view() < normal)
      await button('恢复适配视图').tap()
      assert.equal(await view(),normal)
      const session = await page.context().newCDPSession(page)
      const touch = (type, xs) => session.send('Input.dispatchTouchEvent',{type,touchPoints:xs.map((x,id)=>({x,y:460,id}))})
      const mid = width/2
      await touch('touchStart',[mid-25,mid+25])
      await touch('touchMove',[mid-95,mid+95])
      await touch('touchEnd',[])
      await page.waitForFunction(w=>document.querySelector('svg.diagram').viewBox.baseVal.width < w/2,normal)
      const x = () => diagram.evaluate(el=>el.viewBox.baseVal.x)
      const previous = await x()
      await touch('touchStart',[mid])
      // Pan, then hold before release. Releasing immediately simulates a
      // fling, which Chromium cancels with the next tap.
      await page.waitForTimeout(100)
      await touch('touchMove',[mid+36])
      await page.waitForTimeout(100)
      await touch('touchMove',[mid+72])
      await page.waitForTimeout(220)
      await touch('touchEnd',[])
      assert.ok(await x() < previous)
      await capture('industrial-pinch')
      await button('适配画布').tap()
      await page.waitForFunction(w=>document.querySelector('svg.diagram').viewBox.baseVal.width === w,normal)
      await visit('example','.readonly-tools')
      assert.ok(await page.locator('.readonly-tools span').evaluate(el=>el.offsetHeight<32))
      await visit('editor','.design-actions')
      assert.ok((await page.locator('.toolbar').boundingBox()).height<92)
    } else {
      assert.equal(await button('放大').count(),0)
    }
    // Exercise gateway-only data in the standalone simulator, including a
    // missing phase, a gap in the trend and a point outside the current device.
    let incomplete = false
    await page.route(url+'api/telemetry', async route => {
      const data = await (await route.fetch()).json()
      data.delivery = { connected:true, sentAt:Date.now(), gatewayId:'test', mode:'simulation', staleMs:30000 }
      for (const [index,key] of ['ia','ib','ic'].entries()) {
        const point = data.points.find(p=>p.id === 'in1.'+key)
        const stale = incomplete && index === 1
        Object.assign(point,{ time:data.timestamp, value:stale ? null : 90 + index*10, quality:stale ? 'stale' : 'good' })
      }
      await route.fulfill({json:data})
    })
    await page.route(url+'api/point-window', route=>{
      const end = Date.now()
      const stats = { min:89,max:91,mean:90,count:4,lastAt:end,last:90,changes:0,bins:[89,90,null,91,90] }
      return route.fulfill({json:{ end, start:end-300000,stepMs:10000,points:{
        'in1.ia':stats,
        'in1.s':{...stats,min:0,max:1,mean:0.75,last:1,changes:1,bins:[0,1,null,1,1]},
        'out1.i':{...stats,mean:9999},
      }}})
    })
    await page.goto(url+'?ui=industrial#/device?device=in1')
    await page.reload()
    await page.locator('.point-range svg').first().waitFor()
    assert.match(await page.locator('.phase-summary').innerText(),/均值 100 A · 最大相差 20 A/)
    assert.match(await page.locator('.phase-values').innerText(),/-10.0%/)
    const table = page.locator('.detail-table')
    assert.equal(await table.locator('[data-device-point="in1.ia"] svg path').count(),2)
    assert.match(await table.innerText(),/变位 1 次/)
    assert.doesNotMatch(await table.innerText(),/9,999/)
    assert.ok(await table.evaluate(el=>el.scrollWidth <= el.clientWidth+1))
    await page.locator('.phase-values button').nth(1).click()
    assert.ok(page.url().includes('point=in1.ib'))
    await page.locator('.detail-plot .trace').first().waitFor()
    await capture('industrial-device')
    await table.scrollIntoViewIfNeeded()
    await capture('industrial-device-table')
    incomplete = true
    await page.reload()
    await page.getByText('三相有效采样不齐').waitFor()
    assert.doesNotMatch(await page.locator('.phase-values').innerText(),/%/)
    await visit('settings','.industrial-preview')
    await page.evaluate(()=>window.huinengAppearance.write({mode:'light',shape:'round'}))
    assert.equal(await page.evaluate(()=>localStorage.getItem('huineng.appearance.v1')),saved)
    await page.reload()
    await button('退出预览').waitFor()
    assert.equal(await root.getAttribute('data-theme'),mode)
    await button('退出预览').click()
    await page.waitForURL(url+'#/settings')
    await page.locator('.appearance-shapes').waitFor()
    assert.equal(await root.getAttribute('data-ui'),null)
    assert.equal(await root.getAttribute('data-shape'),'glass-v3')
    assert.equal(await root.getAttribute('data-accent'),'amber')
    assert.equal(await page.evaluate(()=>localStorage.getItem('huineng.appearance.v1')),saved)
    assert.deepEqual(errors,[])
    console.log(width, 'workspace, navigation, charts and preview isolation passed')
  } finally { await page.close() }
}

try {
  const port = Number(String(service.stdout.read() ?? (await once(service.stdout,'data'))[0]).trim())
  assert.ok(port>0)
  for (const width of [320,390,430,1366]) await check('http://127.0.0.1:'+port+'/',width)
} finally {
  service.kill()
  await browser.close()
}
