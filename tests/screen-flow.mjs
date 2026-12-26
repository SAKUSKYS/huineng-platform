// Isolated screen smoke tests. Run with node tests/screen-flow.mjs.
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const cacheDir = await mkdtemp(join(tmpdir(), 'huineng-flow-'))
const server = await createServer({ cacheDir, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } })
const captures = process.env.SCREEN_CAPTURES
let browser
try {
  if (captures) await mkdir(captures, { recursive:true })
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless:true })
  const page = await browser.newPage({ viewport:{ width:1366, height:768 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(9000)
  const timestamp = Date.now()
  const points = []
  function point(id, device, value, unit = '') {
    const row = { id, name:id, device, unit, value, quality:'good', time:timestamp }
    points.push(row)
    return row
  }
  const names = ['1号进线','动力回路','照明回路','空调回路','低压备用出线']
  for (const [i,name] of names.entries()) {
    const prefix = i ? 'out' + i : 'in1'
    point(prefix + '.s',name,i === 4 ? 0 : 1)
    point(prefix + '.p',name,[117.5,65.3,12.9,39.3,0][i],'kW')
  }
  for (const [code, value] of Object.entries({u:396.7, i:195.5, ia:201.4, ib:190.8, ic:194.3, ua:232.1, ub:230.1, uc:229.5, pf:.894, q:50.6, f:50.01})) {
    point('in1.'+code,names[0],value,code.startsWith('i')?'A':code.startsWith('u')?'V':({q:'kvar',pf:'',f:'Hz'})[code])
  }
  const delivery = { gatewayId:'gateway', mode:'simulation', connected:true, sentAt:timestamp, staleMs:180000 }
  const events = Array.from({length:10}, (_, i) => ({
    id:String(i), level:i===0 ? 2 : 1, device:names[i%4], pointId:(i%4 ? 'out' + i%4 : 'in1')+'.i',
    message:names[i%4]+'电流越限', start:timestamp-480000*(i+1), end:i===0?null:timestamp-480000*i,
  }))
  let session = { mode:'demo', canSetup:false, user:null }
  const history = { point:'in1.p', unit:'kW', source:'simulation', samples:Array.from({length:241}, (_, i) => ({
    time: timestamp - (240-i)*360000, value: 95 + Math.sin(i/28)*20 + Math.sin(i/5)*3 + Math.cos(i/1.5)*2,
  })) }
  history.recent = history.samples.map((sample,i)=>({...sample,time:timestamp-(240-i)*1250}))
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    const json = {
      '/api/session':session, '/api/telemetry':{timestamp,scenario:'normal',points,delivery},
      '/api/history':history, '/api/alarms':{source:'simulation',events},
    }[path]
    if (path === '/api/history') {
      const id = new URL(route.request().url()).searchParams.get('point')
      const value = points.find(point => point.id === id)?.value
      const samples = id === 'in1.p' ? history.samples : history.samples.map(sample => ({ ...sample, value }))
      return route.fulfill({json:{...history, point:id, samples, recent:id === 'in1.p' ? history.recent : samples.slice(-1)}})
    }
    return json ? route.fulfill({ json }) : route.fulfill({status:503,json:{}})
  })
  await page.goto(origin+'#/screen?hours=24')
  await page.locator('[data-line="out1.p"] .pulse').waitFor()
  const screen = page.locator('.overview-screen')
  const fans = page.locator('.power-map [data-load="cooler"] .rotor')
  const expectMotion = async moving => {
    const running = await fans.evaluateAll(nodes => nodes.map(n => getComputedStyle(n).animationName !== 'none'))
    assert.deepEqual(running, [moving,moving,moving])
  }
  const direction = id => page.locator('[data-line="'+id+'"] .direction').getAttribute('transform')
  await expectMotion(true)
  assert.match(await direction('out1.p'), /rotate\(90\)$/)
  assert.match(await direction('out3.p'), /rotate\(-90\)$/)
  await page.locator('.power-map').evaluate(async scene => {
    const urls = [...scene.querySelectorAll('image,img')].map(el => el.getAttribute('href') || el.src)
    await Promise.all(urls.map(url => { const image = new Image(); image.src = url; return image.decode() }))
  })
  const refresh = async () => {
    await Promise.all([page.waitForResponse('**/api/telemetry'),page.getByRole('button',{name:'立即刷新'}).click()])
    await page.waitForFunction(() => !document.querySelector('[aria-label="立即刷新"][aria-busy=true]'))
  }
  async function snapshot(tag,width,height,theme='dark',shape='square') {
    await page.setViewportSize({width,height})
    await page.evaluate(([mode,shape])=>window.huinengAppearance.write({mode,shape}),[theme,shape])
    await page.waitForTimeout(260)
    const layout = await screen.evaluate(el => [el.clientWidth,el.scrollWidth,el.clientHeight,el.scrollHeight])
    console.log(tag,layout)
    if (captures) await page.screenshot({path:join(captures,tag+'.png')})
    assert.ok(layout[1] <= layout[0]+1,tag + ' horizontal overflow')
    if (layout[0] > 940 && layout[2] >= 690) assert.ok(layout[3] <= layout[2]+1,tag + ' vertical overflow')
    assert.equal(await page.evaluate(() => document.fullscreenElement),null)
  }
  await page.waitForTimeout(750)
  const notice = page.locator('[data-notice-close]').first()
  if (await notice.isVisible()) await notice.click()
  await snapshot('screen',1366,768)
  const choose = async (id) => {
    const [response] = await Promise.all([
      page.waitForResponse(res => new URL(res.url()).searchParams.get('point') === id),
      page.locator('[data-feeder="'+id+'"]').press('Enter'),
    ])
    assert.equal(response.ok(),true)
  }
  await choose('out1.p')
  assert.equal(await page.locator('[data-feeder="out1.p"]').getAttribute('aria-pressed'),'true')
  assert.match(await page.locator('.metrics-panel').innerText(),/动力回路/)
  assert.match(await page.locator('.phase-panel').innerText(),/动力回路/)
  assert.match(await page.locator('.chart-summary').innerText(),/65.3/)
  await snapshot('selected',1366,768)
  await page.locator('.substation').click()
  await snapshot('mobile',390,844)
  await snapshot('narrow',320,720)
  await snapshot('tablet',768,940)
  await snapshot('light',1536,864,'light','glass-v3')
  await page.getByRole('link',{name:'进入值守'}).click()
  await page.getByRole('link',{name:'退出值守'}).waitFor()
  await snapshot('display',1920,1080)
  await snapshot('compact',1024,768)
  await page.getByRole('button',{name:'5 分钟'}).click()
  await choose('out3.p')
  await page.locator('.incoming').click()
  assert.match(await page.locator('.metrics-panel').innerText(),/1号进线/)
  assert.equal(await page.locator('.wires .pulse').count(),3)
  assert.match(await page.locator('[data-feeder="out4.p"]').innerText(),/分闸/)
  // A regrouped or removed feeder must not leave stale data selected.
  point('out5.p','测试出线',22,'kW')
  point('out5.s','测试出线',1)
  await refresh()
  await choose('out1.p')
  await page.getByRole('button',{name:'下一组'}).click()
  assert.equal(await page.locator('.incoming').getAttribute('aria-pressed'),'true')
  await choose('out5.p')
  points.splice(-2,2)
  await refresh()
  await page.locator('[data-feeder="out1.p"]').waitFor()
  assert.equal(await page.locator('.incoming').getAttribute('aria-pressed'),'true')
  const get = id => points.find(row=>row.id === id)
  for (const [pointId, value] of [['out3.s',0], ['out3.p',0], ['out3.p',-12], ['in1.s',0]]) {
    const point = get(pointId), restore = point.value
    point.value = value
    await refresh()
    await expectMotion(false)
    point.value = restore
  }
  const flow = point('out3.flow',names[3],0,'m³/h')
  await refresh()
  await expectMotion(false)
  flow.value = 34
  await refresh()
  await expectMotion(true)
  await page.emulateMedia({reducedMotion:'reduce'})
  await expectMotion(false)
  await page.emulateMedia({reducedMotion:'no-preference'})
  get('out1.p').value = -22
  get('out2.p').quality = 'stale'
  get('out3.s').value = null
  await refresh()
  await page.locator('[data-line="out1.p"].reverse').waitFor()
  assert.match(await direction('out1.p'), /rotate\(-90\)$/)
  await expectMotion(false)
  assert.equal(await page.locator('.wires .pulse').count(),1)
  assert.match(await page.locator('[data-feeder="out2.p"]').innerText(),/缺测/)
  assert.match(await page.locator('[data-feeder="out3.p"]').innerText(),/开关未知/)
  await page.emulateMedia({reducedMotion:'reduce'})
  assert.equal(await page.locator('.wires .pulse').evaluate(el=>getComputedStyle(el).animationName),'none')
  await page.emulateMedia({reducedMotion:'no-preference'})
  get('out3.s').value = 1
  delivery.connected = false
  await refresh()
  await screen.getByText('网关断联',{exact:true}).waitFor()
  assert.equal(await page.locator('.wires .pulse').count(),0)
  await expectMotion(false)
  assert.match(await page.locator('.incoming').innerText(),/—/)
  session = { mode:'authenticated', user:{ id:'viewer', name:'viewer', administrator:false, permissions:['monitor.view'], siteScope:'all' } }
  await page.reload()
  await page.locator('.power-map').waitFor()
  assert.equal(await page.locator('.alarms-panel,.distribution-panel,.rank-panel').count(),0)
  // Distribution projects have switchgear labels and omit the optional water flow meter.
  session = { mode:'demo', canSetup:false, user:null }
  delivery.connected = true
  get('out1.p').value = 65.3
  get('out2.p').quality = 'good'
  points.splice(points.indexOf(flow),1)
  for (const p of points) p.device = p.device.replace('回路','出线柜')
  await page.route(origin, async route => {
    const response = await route.fetch()
    const profile = { home:'overview', profile:'distribution', name:'1号配电房', modules:['overview','screen','history','alarms'] }
    const body = (await response.text()).replace(/<script id="project-modules"[^>]*>[\s\S]*?<\/script>/,
      '<script id="project-modules" type="application/json">'+JSON.stringify(profile)+'</script>')
    await route.fulfill({ response, body })
  })
  await page.goto(origin+'#/screen')
  await page.reload()
  await page.locator('.room-screen [data-load="cooler"].running').waitFor()
  await expectMotion(true)
  await snapshot('room',1366,768)
  assert.deepEqual(errors,[])
  console.log('Power flow, telemetry, permissions and responsive layouts passed')
} finally {
  await browser?.close()
  await server.close()
  await rm(cacheDir,{recursive:true,force:true})
}
